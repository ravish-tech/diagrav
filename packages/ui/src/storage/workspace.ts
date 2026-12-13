import {
  CURRENT_SCHEMA_VERSION,
  generateId,
  migrateDocument,
  type DiagramDocument,
} from '@diagrav/core';

export const WORKSPACE_STORAGE_KEY = 'diagrav.workspace.v1';
export const WORKSPACE_BACKUP_KEY = 'diagrav.workspace.backup.v1';
export const WORKSPACE_CORRUPT_KEY = 'diagrav.workspace.corrupt.v1';
export const CURRENT_ENVELOPE_VERSION = 1 as const;

export interface SavedUserDiagram {
  id: string;
  updatedAt: string;
  document: DiagramDocument;
}

export interface WorkspaceEnvelope {
  envelopeVersion: typeof CURRENT_ENVELOPE_VERSION;
  activeDocId: string;
  userDiagrams: SavedUserDiagram[];
}

export interface LoadedWorkspaceResult {
  envelope: WorkspaceEnvelope;
  recoveredFromBackup: boolean;
  /** True when localStorage holds data from a newer Diagrav release — writes are locked to prevent data loss. */
  lockedForNewerVersion: boolean;
  warningMessage?: string;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function makeSampleDocId(sampleId: string): string {
  return `sample:${sampleId}`;
}

export function parseSampleDocId(docId: string): string | null {
  return docId.startsWith('sample:') ? docId.slice('sample:'.length) : null;
}

export function createNewSavedDiagramEntry(doc: DiagramDocument): SavedUserDiagram {
  return {
    id: generateId('doc'),
    updatedAt: new Date().toISOString(),
    document: doc,
  };
}

function parseEnvelope(rawText: string): {
  envelope?: WorkspaceEnvelope;
  newerVersion?: boolean;
  warning?: string;
} {
  const parsed: unknown = JSON.parse(rawText);
  if (!isPlainObj(parsed)) {
    throw new Error('Invalid workspace payload');
  }
  const envVer = parsed.envelopeVersion === undefined ? 1 : Number(parsed.envelopeVersion);
  if (!Number.isInteger(envVer) || envVer < 1) {
    throw new Error(`Invalid workspace envelopeVersion: ${String(parsed.envelopeVersion)}`);
  }
  if (envVer > CURRENT_ENVELOPE_VERSION) {
    return {
      newerVersion: true,
      warning: `Saved workspace uses format v${envVer} (this app supports v${CURRENT_ENVELOPE_VERSION}). Local storage is protected read-only until you refresh to the latest Diagrav.`,
    };
  }

  const rawList = Array.isArray(parsed.userDiagrams) ? parsed.userDiagrams : [];
  const userDiagrams: SavedUserDiagram[] = [];

  for (const entry of rawList) {
    if (!isPlainObj(entry) || !isPlainObj(entry.document)) continue;
    const docVer = Number((entry.document as { schemaVersion?: unknown }).schemaVersion ?? 0);
    if (Number.isInteger(docVer) && docVer > CURRENT_SCHEMA_VERSION) {
      return {
        newerVersion: true,
        warning: `Saved diagram uses schema v${docVer} (this app supports v${CURRENT_SCHEMA_VERSION}). Local storage is protected read-only so newer data is never overwritten.`,
      };
    }
    const migrated = migrateDocument(entry.document);
    userDiagrams.push({
      id: typeof entry.id === 'string' && entry.id ? entry.id : generateId('doc'),
      updatedAt:
        typeof entry.updatedAt === 'string' && entry.updatedAt
          ? entry.updatedAt
          : migrated.meta.updatedAt ?? new Date().toISOString(),
      document: migrated,
    });
  }

  const activeDocId =
    typeof parsed.activeDocId === 'string' && parsed.activeDocId
      ? parsed.activeDocId
      : userDiagrams[0]?.id ?? '';

  return {
    envelope: {
      envelopeVersion: CURRENT_ENVELOPE_VERSION,
      activeDocId,
      userDiagrams,
    },
  };
}

/**
 * Loads user workspace safely:
 * 1. Migrates all stored diagrams to `CURRENT_SCHEMA_VERSION`.
 * 2. Locks writes if data belongs to a *newer* release (zero forward-clobbering).
 * 3. Quarantines corrupt JSON without deleting raw bytes and automatically falls back to rolling backup.
 */
export function loadWorkspaceState(defaultSampleId: string): LoadedWorkspaceResult {
  const defaultEnvelope: WorkspaceEnvelope = {
    envelopeVersion: CURRENT_ENVELOPE_VERSION,
    activeDocId: makeSampleDocId(defaultSampleId),
    userDiagrams: [],
  };

  let rawPrimary: string | null = null;
  try {
    rawPrimary = localStorage.getItem(WORKSPACE_STORAGE_KEY);
  } catch {
    return {
      envelope: defaultEnvelope,
      recoveredFromBackup: false,
      lockedForNewerVersion: false,
    };
  }

  if (rawPrimary) {
    try {
      const res = parseEnvelope(rawPrimary);
      if (res.newerVersion) {
        return {
          envelope: defaultEnvelope,
          recoveredFromBackup: false,
          lockedForNewerVersion: true,
          warningMessage: res.warning,
        };
      }
      if (res.envelope) {
        return {
          envelope: res.envelope,
          recoveredFromBackup: false,
          lockedForNewerVersion: false,
        };
      }
    } catch {
      // Quarantine unparseable primary payload so user's raw bytes are never lost
      try {
        localStorage.setItem(WORKSPACE_CORRUPT_KEY, rawPrimary);
      } catch {
        // ignore quota errors
      }
    }
  }

  // Attempt automatic recovery from rolling backup if primary was missing or corrupted
  try {
    const rawBackup = localStorage.getItem(WORKSPACE_BACKUP_KEY);
    if (rawBackup) {
      const res = parseEnvelope(rawBackup);
      if (res.newerVersion) {
        return {
          envelope: defaultEnvelope,
          recoveredFromBackup: false,
          lockedForNewerVersion: true,
          warningMessage: res.warning,
        };
      }
      if (res.envelope) {
        return {
          envelope: res.envelope,
          recoveredFromBackup: Boolean(rawPrimary),
          lockedForNewerVersion: false,
          warningMessage: rawPrimary
            ? 'Recovered your saved diagrams from rolling backup.'
            : undefined,
        };
      }
    }
  } catch {
    // ignore corrupt backup
  }

  return {
    envelope: defaultEnvelope,
    recoveredFromBackup: false,
    lockedForNewerVersion: false,
  };
}

/** Snapshots the current primary workspace into `diagrav.workspace.backup.v1` before destructive actions. */
export function snapshotWorkspaceBackup(): void {
  try {
    const current = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (current) {
      localStorage.setItem(WORKSPACE_BACKUP_KEY, current);
    }
  } catch {
    // ignore storage errors
  }
}

/** Persists the user workspace atomically unless locked due to newer-schema protection. */
export function saveWorkspaceState(
  envelope: WorkspaceEnvelope,
  options?: { locked?: boolean; alsoSnapshotBackup?: boolean },
): boolean {
  if (options?.locked) return false;
  try {
    if (options?.alsoSnapshotBackup) {
      snapshotWorkspaceBackup();
    }
    const serialized = JSON.stringify(envelope);
    localStorage.setItem(WORKSPACE_STORAGE_KEY, serialized);
    // Keep backup initialized when none exists yet
    if (!localStorage.getItem(WORKSPACE_BACKUP_KEY)) {
      localStorage.setItem(WORKSPACE_BACKUP_KEY, serialized);
    }
    return true;
  } catch {
    return false;
  }
}
