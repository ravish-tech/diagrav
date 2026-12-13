import {
  Diagrav,
  createDefaultNode,
  createDefaultNodeLabel,
  createEmptyDocument,
  exportDocumentToGraphMl,
  getDefaultFillForShape,
  importGraphMlToDocument,
  importSvgToDocument,
  migrateDocumentWithReport,
  type AutoLayoutAlgorithm,
  type ContextMenuEvent,
  type DiagramCommand,
  type DiagramDocument,
  type EdgePatch,
  type EditorTool,
  type NodePatch,
  type SelectionState,
  type ShapeDefinition,
  type Viewport,
} from '@diagrav/core';
import {
  AlertDialog,
  ContextMenu,
  DropdownItem,
  DropdownSeparator,
  Icon,
  StatusBar,
  StatusBarItem,
  StatusBarSeparator,
  Toaster,
  toast,
  type ContextMenuHandle,
} from 'jenni-react';
import { useEffect, useRef, useState } from 'react';
import { DockWorkspace, type DockPanelConfig, type PanelState } from './components/DockWorkspace';
import { EmbedDemo } from './components/EmbedDemo';
import { JsonViewerModal } from './components/JsonViewerModal';
import { NotesDock } from './components/NotesDock';
import { OverviewPanel } from './components/OverviewPanel';
import { PalettePanel } from './components/PalettePanel';
import { PropertiesPanel } from './components/PropertiesPanel';
import { StructurePanel } from './components/StructurePanel';
import { Toolbar, type AppTheme, type AppViewMode } from './components/Toolbar';
import { useAiBridge } from './hooks/useAiBridge';
import { SAMPLES } from './samples';
import {
  CURRENT_ENVELOPE_VERSION,
  createNewSavedDiagramEntry,
  loadWorkspaceState,
  makeSampleDocId,
  parseSampleDocId,
  saveWorkspaceState,
  snapshotWorkspaceBackup,
  type LoadedWorkspaceResult,
  type SavedUserDiagram,
} from './storage/workspace';

const PANEL_LAYOUT_KEY = 'diagrav.panelLayout.v2';
const THEME_STORAGE_KEY = 'diagrav.theme.v1';

function loadInitialTheme(): AppTheme {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function createDefaultPanelStates(): Record<string, PanelState> {
  return {
    properties: {
      id: 'properties',
      open: true,
      mode: 'docked',
      side: 'left',
      order: 0,
      collapsed: false,
      x: 24,
      y: 24,
      width: 272,
      height: 500,
      zIndex: 10,
    },
    palette: {
      id: 'palette',
      open: true,
      mode: 'docked',
      side: 'right',
      order: 0,
      collapsed: false,
      x: 860,
      y: 24,
      width: 256,
      height: 340,
      zIndex: 11,
    },
    notes: {
      id: 'notes',
      open: false,
      mode: 'docked',
      side: 'right',
      order: 1,
      collapsed: false,
      x: 620,
      y: 360,
      width: 300,
      height: 240,
      zIndex: 12,
    },
    overview: {
      id: 'overview',
      open: false,
      mode: 'docked',
      side: 'left',
      order: 1,
      collapsed: false,
      x: 24,
      y: 420,
      width: 240,
      height: 180,
      zIndex: 13,
    },
    structure: {
      id: 'structure',
      open: false,
      mode: 'docked',
      side: 'left',
      order: 2,
      collapsed: false,
      x: 24,
      y: 280,
      width: 264,
      height: 300,
      zIndex: 14,
    },
  };
}

function loadInitialPanelStates(): Record<string, PanelState> {
  const defaults = createDefaultPanelStates();
  try {
    const raw = localStorage.getItem(PANEL_LAYOUT_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, Partial<PanelState>>;
    const merged: Record<string, PanelState> = { ...defaults };
    for (const id of Object.keys(defaults)) {
      if (parsed[id] && typeof parsed[id] === 'object') {
        merged[id] = { ...defaults[id], ...parsed[id], id };
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

function resolveInitialDocument(loaded: LoadedWorkspaceResult): {
  activeDocId: string;
  initialDoc: DiagramDocument;
} {
  const { activeDocId, userDiagrams } = loaded.envelope;
  const savedMatch = userDiagrams.find((d) => d.id === activeDocId);
  if (savedMatch) {
    return { activeDocId: savedMatch.id, initialDoc: savedMatch.document };
  }
  const sampleId = parseSampleDocId(activeDocId);
  const sampleMatch = sampleId ? SAMPLES.find((s) => s.id === sampleId) : null;
  if (sampleMatch) {
    return { activeDocId: makeSampleDocId(sampleMatch.id), initialDoc: sampleMatch.document };
  }
  if (userDiagrams.length > 0) {
    return { activeDocId: userDiagrams[0].id, initialDoc: userDiagrams[0].document };
  }
  return { activeDocId: makeSampleDocId(SAMPLES[0].id), initialDoc: SAMPLES[0].document };
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function safeSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'diagram';
}

export function App() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const diagravRef = useRef<Diagrav | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contextMenuRef = useRef<ContextMenuHandle | null>(null);
  const viewModeRef = useRef<AppViewMode>('editor');
  const clickCascadeRef = useRef(0);
  const suppressAutoForkRef = useRef(false);

  const [initialWorkspace] = useState<LoadedWorkspaceResult>(() =>
    loadWorkspaceState(SAMPLES[0].id),
  );
  const [resolvedInit] = useState(() => resolveInitialDocument(initialWorkspace));

  const [theme, setTheme] = useState<AppTheme>(loadInitialTheme);
  const [userDiagrams, setUserDiagrams] = useState<SavedUserDiagram[]>(
    initialWorkspace.envelope.userDiagrams,
  );
  const [activeDocId, setActiveDocId] = useState<string>(resolvedInit.activeDocId);
  const [doc, setDoc] = useState<DiagramDocument>(resolvedInit.initialDoc);
  const [viewport, setViewport] = useState<Viewport>(resolvedInit.initialDoc.viewport);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const activeDocIdRef = useRef(activeDocId);
  activeDocIdRef.current = activeDocId;

  const [selection, setSelection] = useState<SelectionState>({ nodeIds: [], edgeIds: [] });
  const [viewMode, setViewMode] = useState<AppViewMode>('editor');
  const [tool, setTool] = useState<EditorTool>('select');
  const [showGrid, setShowGrid] = useState(true);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [panelStates, setPanelStates] = useState<Record<string, PanelState>>(loadInitialPanelStates);
  const [hasNotes, setHasNotes] = useState(() => {
    try {
      return Boolean(localStorage.getItem('diagrav.reviewNotes')?.trim());
    } catch {
      return false;
    }
  });
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });
  const [shapes, setShapes] = useState<ShapeDefinition[]>([]);
  const [contextMenu, setContextMenu] = useState<ContextMenuEvent | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 900, height: 640 });
  const aiBridge = useAiBridge(diagravRef, doc);

  viewModeRef.current = viewMode;

  // Surface any startup recovery or newer-schema protection warning once
  useEffect(() => {
    if (initialWorkspace.lockedForNewerVersion && initialWorkspace.warningMessage) {
      toast.error(initialWorkspace.warningMessage);
    } else if (initialWorkspace.recoveredFromBackup && initialWorkspace.warningMessage) {
      toast.info(initialWorkspace.warningMessage);
    }
  }, [initialWorkspace]);

  // Debounced auto-save of user workspace whenever saved diagrams or active selection change
  useEffect(() => {
    if (initialWorkspace.lockedForNewerVersion) return;
    const timer = window.setTimeout(() => {
      saveWorkspaceState(
        {
          envelopeVersion: CURRENT_ENVELOPE_VERSION,
          activeDocId,
          userDiagrams,
        },
        { locked: initialWorkspace.lockedForNewerVersion },
      );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeDocId, userDiagrams, initialWorkspace.lockedForNewerVersion]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) {
        setCanvasSize({ width: Math.round(r.width), height: Math.round(r.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PANEL_LAYOUT_KEY, JSON.stringify(panelStates));
    } catch {
      // ignore storage errors
    }
  }, [panelStates]);

  useEffect(() => {
    if (!hostRef.current) return;
    const instance = new Diagrav({
      container: hostRef.current,
      document: doc,
      mode: viewMode === 'editor' ? 'editor' : 'readonly',
    });
    diagravRef.current = instance;
    setShapes(instance.shapes.list());
    let prevStructural = instance.getDocument();
    setDoc(prevStructural);
    setViewport(prevStructural.viewport);

    let vpRaf = 0;
    let pendingVp: Viewport | null = null;

    const unsubDoc = instance.onChange((next) => {
      const viewportOnly =
        next.nodes === prevStructural.nodes &&
        next.edges === prevStructural.edges &&
        next.meta === prevStructural.meta;

      if (viewportOnly) {
        // Throttle viewport-only React updates to 1x per animation frame; avoid re-rendering panels
        pendingVp = next.viewport;
        if (!vpRaf) {
          vpRaf = requestAnimationFrame(() => {
            vpRaf = 0;
            if (pendingVp) setViewport(pendingVp);
          });
        }
        return;
      }

      prevStructural = next;
      setDoc(next);
      setViewport(next.viewport);

      if (suppressAutoForkRef.current) return;

      const curId = activeDocIdRef.current;
      const sampleId = parseSampleDocId(curId);
      if (sampleId) {
        // User edited a built-in sample -> fork automatically into a saved User Diagram so zero work is ever lost!
        const baseTitle = next.meta.title.endsWith(' (Copy)')
          ? next.meta.title
          : `${next.meta.title} (Copy)`;
        const forkedDoc: DiagramDocument = {
          ...next,
          meta: { ...next.meta, title: baseTitle },
        };
        const entry = createNewSavedDiagramEntry(forkedDoc);
        activeDocIdRef.current = entry.id;
        setActiveDocId(entry.id);
        setUserDiagrams((prev) => [entry, ...prev]);
        toast.info(`Saved edits as "${baseTitle}"`);
      } else {
        setUserDiagrams((prev) =>
          prev.map((d) =>
            d.id === curId ? { ...d, updatedAt: new Date().toISOString(), document: next } : d,
          ),
        );
      }
    });

    const unsubSel = instance.onSelectionChange((sel) => setSelection(sel));
    const unsubHist = instance.onHistoryChange((h) => setHistory(h));
    const unsubCtx = instance.onContextMenu((ev) => {
      if (viewModeRef.current !== 'editor') return;
      setContextMenu(ev);
      requestAnimationFrame(() => {
        contextMenuRef.current?.openAt(ev.clientX, ev.clientY);
      });
    });

    const fitRaf = requestAnimationFrame(() => instance.fitToView(48));

    return () => {
      cancelAnimationFrame(fitRaf);
      if (vpRaf) cancelAnimationFrame(vpRaf);
      unsubDoc();
      unsubSel();
      unsubHist();
      unsubCtx();
      instance.destroy();
      diagravRef.current = null;
    };
    // Mount once; updates flow through the Diagrav instance API
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadIntoCanvas = (targetDoc: DiagramDocument, nextActiveId: string, fit = true) => {
    suppressAutoForkRef.current = true;
    try {
      activeDocIdRef.current = nextActiveId;
      setActiveDocId(nextActiveId);
      clickCascadeRef.current = 0;
      diagravRef.current?.loadDocument(targetDoc);
      if (fit) {
        requestAnimationFrame(() => diagravRef.current?.fitToView(48));
      }
    } finally {
      suppressAutoForkRef.current = false;
    }
  };

  const handleViewModeChange = (next: AppViewMode) => {
    setViewMode(next);
    diagravRef.current?.setMode(next === 'editor' ? 'editor' : 'readonly');
  };

  const handleSelectDocument = (nextDocId: string) => {
    const sampleId = parseSampleDocId(nextDocId);
    if (sampleId) {
      const sample = SAMPLES.find((s) => s.id === sampleId);
      if (!sample) return;
      loadIntoCanvas(sample.document, makeSampleDocId(sample.id), true);
      return;
    }
    const saved = userDiagrams.find((d) => d.id === nextDocId);
    if (!saved) return;
    loadIntoCanvas(saved.document, saved.id, true);
  };

  const handleNewDiagram = () => {
    const count = userDiagrams.length + 1;
    const fresh = createEmptyDocument(count === 1 ? 'Untitled Diagram' : `Untitled Diagram ${count}`);
    const entry = createNewSavedDiagramEntry(fresh);
    setUserDiagrams((prev) => [entry, ...prev]);
    loadIntoCanvas(fresh, entry.id, false);
    toast.success(`Created "${fresh.meta.title}"`);
  };

  const handleUpdateTitle = (title: string) => {
    if (viewMode !== 'editor') return;
    diagravRef.current?.execute({ type: 'document.updateMeta', meta: { title } });
  };

  const handleConfirmDeleteUserDiagram = () => {
    const curId = activeDocId;
    if (parseSampleDocId(curId)) return;
    snapshotWorkspaceBackup();
    const remaining = userDiagrams.filter((d) => d.id !== curId);
    setUserDiagrams(remaining);
    setDeleteDialogOpen(false);
    if (remaining.length > 0) {
      loadIntoCanvas(remaining[0].document, remaining[0].id, true);
    } else {
      loadIntoCanvas(SAMPLES[0].document, makeSampleDocId(SAMPLES[0].id), true);
    }
    toast.success('Deleted saved diagram (backup retained)');
  };

  const handleToolChange = (next: EditorTool) => {
    setTool(next);
    diagravRef.current?.setTool(next);
  };

  const handleToggleGrid = () => {
    const next = !showGrid;
    setShowGrid(next);
    diagravRef.current?.setShowGrid(next);
  };

  const handleTogglePanel = (panelId: string) => {
    setPanelStates((prev) => {
      const cur = prev[panelId];
      if (!cur) return prev;
      const maxZ = Math.max(10, ...Object.values(prev).map((p) => p.zIndex));
      return {
        ...prev,
        [panelId]: {
          ...cur,
          open: !cur.open,
          collapsed: false,
          zIndex: !cur.open ? maxZ + 1 : cur.zIndex,
        },
      };
    });
  };

  const handleResetLayout = () => {
    setPanelStates(createDefaultPanelStates());
    toast.success('Panel layout reset');
  };

  const handleAddShape = (shape: ShapeDefinition, worldPos?: { x: number; y: number }) => {
    const engine = diagravRef.current;
    if (!engine || viewMode !== 'editor') return;

    let pos = worldPos;
    if (!pos) {
      const center = engine.getViewportCenterWorld();
      const offset = (clickCascadeRef.current % 5) * 24;
      clickCascadeRef.current += 1;
      pos = { x: center.x + offset, y: center.y + offset };
    }

    const defaultLabel = createDefaultNodeLabel(shape.label);
    if (shape.defaultLabelPlacement) {
      defaultLabel.placement = { ...shape.defaultLabelPlacement };
    }

    const node = createDefaultNode({
      type: shape.type,
      labels: [defaultLabel],
      geometry: {
        x: Math.round(pos.x - shape.defaultSize.width / 2),
        y: Math.round(pos.y - shape.defaultSize.height / 2),
        width: shape.defaultSize.width,
        height: shape.defaultSize.height,
      },
      style: {
        fill: getDefaultFillForShape(shape),
        border: {
          color: shape.defaultBorderColor ?? '#475569',
          width: 1.5,
          dash: shape.defaultBorderDash ?? [],
          radius: shape.defaultBorderRadius ?? 0,
          opacity: 1,
        },
        shadow: !shape.isContainer,
      },
    });
    engine.execute({ type: 'node.create', node });
    engine.interaction.selectNodes([node.id]);
  };

  const handleUpdateNode = (id: string, patch: NodePatch, mergeKey?: string) => {
    if (viewMode !== 'editor') return;
    diagravRef.current?.execute({ type: 'node.update', id, patch }, mergeKey ? { mergeKey } : undefined);
  };

  const handleBatchUpdateNodes = (ids: string[], patch: NodePatch, mergeKey?: string) => {
    if (viewMode !== 'editor' || ids.length === 0) return;
    const commands: DiagramCommand[] = ids.map((id) => ({ type: 'node.update', id, patch }));
    diagravRef.current?.execute(
      { type: 'batch', commands, label: 'Batch update nodes' },
      mergeKey ? { mergeKey } : undefined,
    );
  };

  const handleUpdateEdge = (id: string, patch: EdgePatch, mergeKey?: string) => {
    if (viewMode !== 'editor') return;
    diagravRef.current?.execute({ type: 'edge.update', id, patch }, mergeKey ? { mergeKey } : undefined);
  };

  const handleDeleteSelection = () => {
    const engine = diagravRef.current;
    if (!engine || viewMode !== 'editor') return;
    const commands: DiagramCommand[] = [];
    for (const id of selection.edgeIds) commands.push({ type: 'edge.delete', id });
    for (const id of selection.nodeIds) commands.push({ type: 'node.delete', id });
    if (commands.length === 0) return;
    engine.execute({ type: 'batch', commands, label: 'Delete selection' });
    engine.interaction.clearSelection();
  };

  const handleExportJson = () => {
    const current = diagravRef.current?.getDocument();
    if (!current) return;
    const filename = `${safeSlug(current.meta.title)}.diagrav.json`;
    downloadText(filename, JSON.stringify(current, null, 2), 'application/json');
    toast.success(`Saved ${filename}`);
  };

  const handleExportSvg = () => {
    const current = diagravRef.current?.getDocument();
    const svg = diagravRef.current?.exportSvg();
    if (!svg || !current) return;
    const filename = `${safeSlug(current.meta.title)}.svg`;
    downloadText(filename, svg, 'image/svg+xml');
    toast.success(`Exported ${filename}`);
  };

  const handleExportGraphMl = () => {
    const current = diagravRef.current?.getDocument();
    if (!current) return;
    const filename = `${safeSlug(current.meta.title)}.graphml`;
    downloadText(filename, exportDocumentToGraphMl(current), 'application/xml');
    toast.success(`Exported ${filename} (yEd compatible)`);
  };

  const handleAutoLayout = (algorithm: AutoLayoutAlgorithm) => {
    if (viewMode !== 'editor') return;
    if (diagravRef.current?.autoLayout(algorithm)) {
      requestAnimationFrame(() => diagravRef.current?.fitToView(48));
      toast.success(`Applied ${algorithm} layout`);
    }
  };

  const handleImportFile = async (file: File) => {
    if (viewMode !== 'editor') return;
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      const trimmed = text.trimStart();
      let parsed: DiagramDocument;

      if (lower.endsWith('.svg') || trimmed.startsWith('<svg')) {
        parsed = importSvgToDocument(text);
      } else if (lower.endsWith('.graphml') || (lower.endsWith('.xml') && trimmed.startsWith('<'))) {
        parsed = importGraphMlToDocument(text, file.name.replace(/\.(graphml|xml)$/i, ''));
      } else {
        const report = migrateDocumentWithReport(JSON.parse(text));
        parsed = report.document;
        if (report.migratedFromVersion < parsed.schemaVersion) {
          toast.info(`Migrated diagram from schema v${report.migratedFromVersion} to v${parsed.schemaVersion}`);
        }
      }

      if (!parsed.meta.title || parsed.meta.title === 'Untitled Diagram') {
        parsed = {
          ...parsed,
          meta: {
            ...parsed.meta,
            title: file.name.replace(/\.(diagrav\.json|json|graphml|xml|svg)$/i, '') || 'Imported Diagram',
          },
        };
      }

      snapshotWorkspaceBackup();
      const entry = createNewSavedDiagramEntry(parsed);
      setUserDiagrams((prev) => [entry, ...prev]);
      loadIntoCanvas(parsed, entry.id, true);
      toast.success(`Loaded "${parsed.meta.title}"`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid diagram file';
      toast.error(`Failed to open file: ${msg}`);
    }
  };

  const selectedNode =
    selection.nodeIds.length === 1 && selection.edgeIds.length === 0
      ? doc.nodes.find((n) => n.id === selection.nodeIds[0]) ?? null
      : null;
  const selectedEdge =
    selection.edgeIds.length === 1 && selection.nodeIds.length === 0
      ? doc.edges.find((e) => e.id === selection.edgeIds[0]) ?? null
      : null;

  const isEmbed = viewMode === 'embed';
  const isUserDiagram = !parseSampleDocId(activeDocId);

  const dockPanels: DockPanelConfig[] = isEmbed
    ? []
    : [
        {
          id: 'properties',
          title: 'Properties',
          render: () => (
            <PropertiesPanel
              doc={doc}
              selection={selection}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              shapes={shapes}
              readOnly={viewMode === 'readonly'}
              isUserDiagram={isUserDiagram}
              onUpdateTitle={handleUpdateTitle}
              onDeleteUserDiagram={() => setDeleteDialogOpen(true)}
              onUpdateNode={handleUpdateNode}
              onBatchUpdateNodes={handleBatchUpdateNodes}
              onUpdateEdge={handleUpdateEdge}
              onAlignNodes={(a) => diagravRef.current?.alignSelected(a)}
              onDistributeNodes={(m) => diagravRef.current?.distributeSelected(m)}
              onMatchSizeNodes={(m) => diagravRef.current?.matchSizeSelected(m)}
              onDeleteSelection={handleDeleteSelection}
            />
          ),
        },
        {
          id: 'palette',
          title: 'Palette',
          render: () => (
            <PalettePanel
              shapes={shapes}
              disabled={viewMode === 'readonly'}
              onAddShape={(s) => handleAddShape(s)}
            />
          ),
        },
        {
          id: 'notes',
          title: 'Review Notes',
          render: () => <NotesDock onHasContentChange={setHasNotes} />,
        },
        {
          id: 'overview',
          title: 'Overview',
          render: () => (
            <OverviewPanel
              doc={doc}
              viewport={viewport}
              canvasSize={canvasSize}
              onCenterOnWorld={(pt) => diagravRef.current?.centerOnPoint(pt)}
            />
          ),
        },
        {
          id: 'structure',
          title: 'Structure',
          render: () => (
            <StructurePanel
              doc={doc}
              shapes={shapes}
              selection={selection}
              onSelectNode={(id) => {
                diagravRef.current?.interaction.selectNodes([id]);
                const n = diagravRef.current?.engine.getNode(id);
                if (n) {
                  diagravRef.current?.centerOnPoint({
                    x: n.geometry.x + n.geometry.width / 2,
                    y: n.geometry.y + n.geometry.height / 2,
                  });
                }
              }}
              onSelectEdge={(id) => {
                diagravRef.current?.interaction.selectEdges([id]);
              }}
            />
          ),
        },
      ];

  return (
    <div className="diagrav-studio-root">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.diagrav.json,.svg,.graphml,.xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportFile(f);
          e.target.value = '';
        }}
      />

      <Toolbar
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        samples={SAMPLES}
        userDiagrams={userDiagrams}
        activeDocId={activeDocId}
        onSelectDocument={handleSelectDocument}
        onNewDiagram={handleNewDiagram}
        tool={tool}
        onToolChange={handleToolChange}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        onUndo={() => diagravRef.current?.undo()}
        onRedo={() => diagravRef.current?.redo()}
        showGrid={showGrid}
        onToggleGrid={handleToggleGrid}
        onFitView={() => diagravRef.current?.fitToView(48)}
        onViewJson={() => setJsonOpen(true)}
        onExportSvg={handleExportSvg}
        onExportGraphMl={handleExportGraphMl}
        onImportJson={() => fileInputRef.current?.click()}
        onAutoLayout={handleAutoLayout}
        panelStates={panelStates}
        hasNotes={hasNotes}
        onTogglePanel={handleTogglePanel}
        onResetLayout={handleResetLayout}
      />

      <DockWorkspace
        panels={dockPanels}
        states={isEmbed ? {} : panelStates}
        onChangeStates={setPanelStates}
      >
        <div
          ref={hostRef}
          className="diagrav-canvas-host"
          style={{ display: isEmbed ? 'none' : 'block' }}
          onDragOver={(e) => {
            if (viewMode === 'editor') {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDrop={(e) => {
            if (viewMode !== 'editor') return;
            e.preventDefault();
            const type = e.dataTransfer.getData('application/diagrav-shape');
            const shape = shapes.find((s) => s.type === type);
            if (!shape || !diagravRef.current) return;
            const world = diagravRef.current.screenToWorld(e.clientX, e.clientY);
            handleAddShape(shape, world);
          }}
        />
        {isEmbed && <EmbedDemo />}
      </DockWorkspace>

      {!isEmbed && (
        <StatusBar
          size="sm"
          textSize="xs"
          mono
          variant="subtle"
          border="top"
          start={
            <>
              <StatusBarItem>
                Mode: <strong>{viewMode}</strong>
              </StatusBarItem>
              <StatusBarSeparator />
              <StatusBarItem>
                Tool: <strong>{tool}</strong>
              </StatusBarItem>
              <StatusBarSeparator />
              <StatusBarItem tone={isUserDiagram ? 'success' : 'neutral'} dot={isUserDiagram}>
                {isUserDiagram ? 'Saved locally' : 'Sample (edits auto-fork)'}
              </StatusBarItem>
            </>
          }
          end={
            <>
              <StatusBarItem
                as="button"
                interactive
                dot
                tone={
                  aiBridge.status === 'connected'
                    ? 'success'
                    : aiBridge.status === 'connecting'
                      ? 'warning'
                      : 'neutral'
                }
                onClick={aiBridge.toggle}
                title="Connect to local @diagrav/mcp WebSocket bridge (ws://127.0.0.1:4175)"
              >
                {aiBridge.status === 'connected'
                  ? 'AI Bridge: Live'
                  : aiBridge.status === 'connecting'
                    ? 'AI Bridge: Connecting…'
                    : 'AI Bridge: Off'}
              </StatusBarItem>
              <StatusBarSeparator />
              <StatusBarItem
                as="button"
                interactive
                onClick={() => diagravRef.current?.zoomBy(1 / 1.2)}
                title="Zoom Out (Cmd+-)"
              >
                <Icon name="minus" />
              </StatusBarItem>
              <StatusBarItem
                as="button"
                interactive
                onClick={() => diagravRef.current?.setZoom(1)}
                title="Reset Zoom to 100% (Cmd+0)"
              >
                <strong>{Math.round(viewport.zoom * 100)}%</strong>
              </StatusBarItem>
              <StatusBarItem
                as="button"
                interactive
                onClick={() => diagravRef.current?.zoomBy(1.2)}
                title="Zoom In (Cmd+=)"
              >
                <Icon name="plus" />
              </StatusBarItem>
              <StatusBarSeparator />
              <StatusBarItem>
                Nodes: {doc.nodes.length} · Edges: {doc.edges.length}
              </StatusBarItem>
            </>
          }
        />
      )}

      <ContextMenu ref={contextMenuRef} disabled={viewMode !== 'editor'}>
        {contextMenu?.targetKind === 'node' && contextMenu.targetId && (
          <>
            <DropdownItem
              icon="pencil"
              shortcut="F2"
              onClick={() =>
                diagravRef.current?.interaction.openInlineLabelEditor('node', contextMenu.targetId!)
              }
            >
              Edit Label
            </DropdownItem>
            <DropdownItem
              icon="layers"
              shortcut="⌘D"
              onClick={() => diagravRef.current?.duplicateSelection()}
            >
              Duplicate
            </DropdownItem>
            <DropdownItem
              icon="copy"
              shortcut="⌘C"
              onClick={() => diagravRef.current?.copySelection()}
            >
              Copy
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem
              icon="arrow-up"
              onClick={() => diagravRef.current?.bringToFront(contextMenu.targetId!)}
            >
              Bring to Front
            </DropdownItem>
            <DropdownItem
              icon="arrow-down"
              onClick={() => diagravRef.current?.sendToBack(contextMenu.targetId!)}
            >
              Send to Back
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem
              icon="trash"
              shortcut="Del"
              tone="danger"
              onClick={handleDeleteSelection}
            >
              Delete
            </DropdownItem>
          </>
        )}

        {contextMenu?.targetKind === 'edge' && contextMenu.targetId && (
          <>
            <DropdownItem
              icon="pencil"
              shortcut="F2"
              onClick={() =>
                diagravRef.current?.interaction.openInlineLabelEditor('edge', contextMenu.targetId!)
              }
            >
              Edit Label
            </DropdownItem>
            <DropdownItem
              icon="refresh"
              onClick={() => {
                const edge = diagravRef.current?.engine.getEdge(contextMenu.targetId!);
                if (edge) {
                  handleUpdateEdge(edge.id, {
                    source: edge.target,
                    target: edge.source,
                    bends: [...edge.bends].reverse(),
                  });
                }
              }}
            >
              Reverse Direction
            </DropdownItem>
            <DropdownItem
              icon="x"
              onClick={() => handleUpdateEdge(contextMenu.targetId!, { bends: [] })}
            >
              Clear Bends
            </DropdownItem>
            <DropdownSeparator />
            <DropdownItem
              icon="trash"
              shortcut="Del"
              tone="danger"
              onClick={handleDeleteSelection}
            >
              Delete
            </DropdownItem>
          </>
        )}

        {contextMenu?.targetKind === 'canvas' && (
          <>
            <DropdownItem
              icon="clipboard"
              shortcut="⌘V"
              disabled={!diagravRef.current?.interaction.hasClipboard()}
              onClick={() => diagravRef.current?.pasteClipboard()}
            >
              Paste
            </DropdownItem>
            <DropdownItem icon="maximize" onClick={() => diagravRef.current?.fitToView(48)}>
              Fit to View
            </DropdownItem>
            <DropdownItem
              icon="refresh"
              shortcut="⌘0"
              onClick={() => diagravRef.current?.setZoom(1)}
            >
              Reset Zoom (100%)
            </DropdownItem>
          </>
        )}
      </ContextMenu>

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        tone="danger"
        title="Delete saved diagram?"
        description={`"${doc.meta.title}" will be removed from your saved diagrams. A rolling backup snapshot is kept automatically.`}
        confirmLabel="Delete Diagram"
        cancelLabel="Cancel"
        onConfirm={handleConfirmDeleteUserDiagram}
      />

      <JsonViewerModal
        open={jsonOpen}
        onOpenChange={setJsonOpen}
        doc={jsonOpen ? (diagravRef.current?.getDocument() ?? doc) : doc}
        onDownload={handleExportJson}
      />
      <Toaster position="bottom-end" />
    </div>
  );
}
