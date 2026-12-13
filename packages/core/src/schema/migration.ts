import {
  CURRENT_SCHEMA_VERSION,
  createDefaultEdgeLabel,
  createDefaultNodeLabel,
  generateId,
  validateDocument,
  type ArrowType,
  type BorderStyle,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramLabel,
  type DiagramNode,
  type EdgeLabelPlacement,
  type EdgeRouting,
  type EdgeStyle,
  type FillStyle,
  type LabelStyle,
  type NodeLabelPlacement,
  type NodeLabelPosition,
  type Point,
} from './types.js';

export type SchemaMigrator = (raw: Record<string, unknown>) => Record<string, unknown>;

const VALID_ARROWS = new Set<ArrowType>(['none', 'standard', 'triangle', 'open', 'diamond', 'circle']);
const VALID_ROUTINGS = new Set<EdgeRouting>(['straight', 'polyline', 'orthogonal', 'bezier']);
const VALID_NODE_LABEL_POSITIONS = new Set<NodeLabelPosition>([
  'center',
  'top',
  'bottom',
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function healLabelStyle(raw: unknown, fallback: LabelStyle): LabelStyle {
  if (!isPlainObj(raw)) return { ...fallback };
  return {
    fontFamily: typeof raw.fontFamily === 'string' ? raw.fontFamily : fallback.fontFamily,
    fontSize: isFiniteNum(raw.fontSize) && raw.fontSize > 0 ? raw.fontSize : fallback.fontSize,
    fontWeight:
      typeof raw.fontWeight === 'string' || isFiniteNum(raw.fontWeight)
        ? raw.fontWeight
        : fallback.fontWeight,
    color: typeof raw.color === 'string' && raw.color ? raw.color : fallback.color,
    background: typeof raw.background === 'string' ? raw.background : fallback.background,
    padding: isFiniteNum(raw.padding) && raw.padding >= 0 ? raw.padding : fallback.padding,
    align:
      raw.align === 'left' || raw.align === 'center' || raw.align === 'right'
        ? raw.align
        : fallback.align,
  };
}

function healNodeLabel(raw: unknown, idx: number): DiagramLabel<NodeLabelPlacement> | null {
  if (typeof raw === 'string') {
    return createDefaultNodeLabel(raw);
  }
  if (!isPlainObj(raw)) return null;
  const fallback = createDefaultNodeLabel(typeof raw.text === 'string' ? raw.text : '');
  const p = isPlainObj(raw.placement) ? raw.placement : {};
  const model =
    p.model === 'internal' || p.model === 'external' || p.model === 'free'
      ? p.model
      : 'internal';
  const position = VALID_NODE_LABEL_POSITIONS.has(p.position as NodeLabelPosition)
    ? (p.position as NodeLabelPosition)
    : 'center';
  const offset =
    isPlainObj(p.offset) && isFiniteNum(p.offset.x) && isFiniteNum(p.offset.y)
      ? { x: p.offset.x, y: p.offset.y }
      : undefined;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `lbl_m_${idx}_${generateId('l')}`,
    text: typeof raw.text === 'string' ? raw.text : '',
    placement: offset ? { model, position, offset } : { model, position },
    style: healLabelStyle(raw.style, fallback.style),
  };
}

function healEdgeLabel(raw: unknown, idx: number): DiagramLabel<EdgeLabelPlacement> | null {
  if (typeof raw === 'string') {
    return createDefaultEdgeLabel(raw);
  }
  if (!isPlainObj(raw)) return null;
  const fallback = createDefaultEdgeLabel(typeof raw.text === 'string' ? raw.text : '');
  const p = isPlainObj(raw.placement) ? raw.placement : {};
  const model =
    p.model === 'center' ||
    p.model === 'source' ||
    p.model === 'target' ||
    p.model === 'ratio' ||
    p.model === 'free'
      ? p.model
      : 'center';
  const ratio = isFiniteNum(p.ratio) ? Math.max(0, Math.min(1, p.ratio)) : undefined;
  const distance = isFiniteNum(p.distance) ? p.distance : fallback.placement.distance;
  const offset =
    isPlainObj(p.offset) && isFiniteNum(p.offset.x) && isFiniteNum(p.offset.y)
      ? { x: p.offset.x, y: p.offset.y }
      : undefined;

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `elbl_m_${idx}_${generateId('l')}`,
    text: typeof raw.text === 'string' ? raw.text : '',
    placement: {
      model,
      ...(ratio !== undefined ? { ratio } : {}),
      ...(distance !== undefined ? { distance } : {}),
      ...(offset ? { offset } : {}),
    },
    style: healLabelStyle(raw.style, fallback.style),
  };
}

function healFill(raw: unknown): FillStyle {
  if (!isPlainObj(raw)) {
    return {
      type: 'linear-gradient',
      angle: 180,
      stops: [
        { color: '#ffffff', offset: 0 },
        { color: '#e2e8f0', offset: 1 },
      ],
    };
  }
  if (raw.type === 'none') return { type: 'none' };
  if (raw.type === 'solid') {
    return {
      type: 'solid',
      color: typeof raw.color === 'string' && raw.color ? raw.color : '#f8fafc',
      opacity: isFiniteNum(raw.opacity) ? raw.opacity : 1,
    };
  }
  if (raw.type === 'linear-gradient' || raw.type === 'radial-gradient') {
    const rawStops = Array.isArray(raw.stops) ? raw.stops : [];
    const stops = rawStops
      .filter(isPlainObj)
      .map((s, i) => ({
        color: typeof s.color === 'string' && s.color ? s.color : i === 0 ? '#ffffff' : '#e2e8f0',
        offset: isFiniteNum(s.offset) ? Math.max(0, Math.min(1, s.offset)) : i === 0 ? 0 : 1,
        ...(isFiniteNum(s.opacity) ? { opacity: s.opacity } : {}),
      }));
    const validStops =
      stops.length >= 2
        ? stops
        : [
            { color: '#ffffff', offset: 0 },
            { color: '#e2e8f0', offset: 1 },
          ];
    if (raw.type === 'linear-gradient') {
      return {
        type: 'linear-gradient',
        angle: isFiniteNum(raw.angle) ? raw.angle : 180,
        stops: validStops,
      };
    }
    return {
      type: 'radial-gradient',
      cx: isFiniteNum(raw.cx) ? raw.cx : 0.5,
      cy: isFiniteNum(raw.cy) ? raw.cy : 0.5,
      r: isFiniteNum(raw.r) ? raw.r : 0.5,
      stops: validStops,
    };
  }
  return { type: 'solid', color: '#f8fafc', opacity: 1 };
}

function healBorder(raw: unknown, type: string): BorderStyle {
  const b = isPlainObj(raw) ? raw : {};
  return {
    color: typeof b.color === 'string' && b.color ? b.color : '#475569',
    width: isFiniteNum(b.width) && b.width >= 0 ? b.width : 1.5,
    dash: Array.isArray(b.dash) ? b.dash.filter(isFiniteNum) : [],
    radius: isFiniteNum(b.radius) && b.radius >= 0 ? b.radius : type === 'rounded-rect' ? 8 : 0,
    opacity: isFiniteNum(b.opacity) ? b.opacity : 1,
  };
}

function healEdgeStyle(raw: unknown): EdgeStyle {
  const s = isPlainObj(raw) ? raw : {};
  return {
    stroke: typeof s.stroke === 'string' && s.stroke ? s.stroke : '#475569',
    width: isFiniteNum(s.width) && s.width >= 0 ? s.width : 1.75,
    dash: Array.isArray(s.dash) ? s.dash.filter(isFiniteNum) : [],
    opacity: isFiniteNum(s.opacity) ? s.opacity : 1,
    sourceArrow: VALID_ARROWS.has(s.sourceArrow as ArrowType)
      ? (s.sourceArrow as ArrowType)
      : 'none',
    targetArrow: VALID_ARROWS.has(s.targetArrow as ArrowType)
      ? (s.targetArrow as ArrowType)
      : 'standard',
  };
}

/**
 * Sequential versioned schema migrations (`fromVersion -> fromVersion + 1`).
 * Add future migrations (`1: migrateV1ToV2`, etc.) here so user data upgrades safely forever.
 */
export const SCHEMA_MIGRATIONS: Record<number, SchemaMigrator> = {
  0: (raw) => ({
    ...raw,
    schemaVersion: 1,
    meta: isPlainObj(raw.meta)
      ? raw.meta
      : { title: typeof raw.title === 'string' ? raw.title : 'Untitled Diagram' },
  }),
};

export interface MigrationReport {
  document: DiagramDocument;
  migratedFromVersion: number;
  droppedEdges: number;
  healedNodes: number;
}

/**
 * Safely migrates and self-heals any persisted or imported diagram payload up to `CURRENT_SCHEMA_VERSION`.
 * - Upgrades unversioned (`v0`) and older versions sequentially.
 * - Rejects documents from *newer* schema versions with an actionable message rather than corrupting unknown data.
 * - Repairs missing styles, labels, duplicate IDs, and dangling edges while preserving `extensions` and `data`.
 */
export function migrateDocumentWithReport(input: unknown): MigrationReport {
  if (!isPlainObj(input)) {
    throw new Error('Invalid diagram document: expected JSON object');
  }

  let current: Record<string, unknown> = structuredClone(input);
  const rawVer = current.schemaVersion;
  const startVersion = rawVer === undefined || rawVer === null ? 0 : Number(rawVer);

  if (!Number.isInteger(startVersion) || startVersion < 0) {
    throw new Error(`Unsupported schemaVersion: ${String(rawVer)}`);
  }
  if (startVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported schemaVersion: ${startVersion} (this version of Diagrav supports up to v${CURRENT_SCHEMA_VERSION}; please update Diagrav so your saved data is not lost)`,
    );
  }

  let ver = startVersion;
  while (ver < CURRENT_SCHEMA_VERSION) {
    const migrator = SCHEMA_MIGRATIONS[ver];
    if (!migrator) {
      throw new Error(`Missing migration step from schema v${ver} to v${ver + 1}`);
    }
    current = migrator(current);
    ver += 1;
  }

  const rawNodes = Array.isArray(current.nodes) ? current.nodes : [];
  const rawEdges = Array.isArray(current.edges) ? current.edges : [];

  const seenNodeIds = new Set<string>();
  const nodes: DiagramNode[] = [];
  let healedNodes = 0;

  rawNodes.forEach((item, idx) => {
    if (!isPlainObj(item)) {
      healedNodes += 1;
      return;
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `node_${idx + 1}`;
    if (seenNodeIds.has(id)) {
      id = `${id}_${idx + 1}`;
      healedNodes += 1;
    }
    seenNodeIds.add(id);

    const type = typeof item.type === 'string' && item.type.trim() ? item.type.trim() : 'rounded-rect';
    const g = isPlainObj(item.geometry) ? item.geometry : item;
    const x = isFiniteNum(g.x) ? g.x : 80 + (idx % 5) * 180;
    const y = isFiniteNum(g.y) ? g.y : 80 + Math.floor(idx / 5) * 110;
    const width = isFiniteNum(g.width) && g.width > 0 ? g.width : 140;
    const height = isFiniteNum(g.height) && g.height > 0 ? g.height : 64;
    const rotation = isFiniteNum(g.rotation) ? g.rotation : 0;

    if (!isPlainObj(item.geometry) || !isPlainObj(item.style)) {
      healedNodes += 1;
    }
    const styleObj = isPlainObj(item.style) ? item.style : {};
    const rawLabels = Array.isArray(item.labels)
      ? item.labels
      : typeof item.label === 'string'
        ? [item.label]
        : [];
    const labels = rawLabels
      .map((l, lIdx) => healNodeLabel(l, lIdx))
      .filter((l): l is DiagramLabel<NodeLabelPlacement> => l !== null);

    nodes.push({
      id,
      type,
      geometry: { x, y, width, height, rotation },
      style: {
        fill: healFill(styleObj.fill),
        border: healBorder(styleObj.border, type),
        shadow: typeof styleObj.shadow === 'boolean' ? styleObj.shadow : false,
      },
      labels,
      ...(isPlainObj(item.data) ? { data: structuredClone(item.data) } : {}),
    });
  });

  const seenEdgeIds = new Set<string>();
  const edges: DiagramEdge[] = [];
  let droppedEdges = 0;

  rawEdges.forEach((item, idx) => {
    if (!isPlainObj(item)) {
      droppedEdges += 1;
      return;
    }
    const sourceNodeId = isPlainObj(item.source)
      ? typeof item.source.nodeId === 'string'
        ? item.source.nodeId
        : undefined
      : typeof item.source === 'string'
        ? item.source
        : undefined;
    const targetNodeId = isPlainObj(item.target)
      ? typeof item.target.nodeId === 'string'
        ? item.target.nodeId
        : undefined
      : typeof item.target === 'string'
        ? item.target
        : undefined;

    if (!sourceNodeId || !targetNodeId || !seenNodeIds.has(sourceNodeId) || !seenNodeIds.has(targetNodeId)) {
      droppedEdges += 1;
      return;
    }

    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `edge_${idx + 1}`;
    if (seenEdgeIds.has(id)) {
      id = `${id}_${idx + 1}`;
    }
    seenEdgeIds.add(id);

    const sourcePort =
      isPlainObj(item.source) && typeof item.source.port === 'string' ? item.source.port : 'auto';
    const targetPort =
      isPlainObj(item.target) && typeof item.target.port === 'string' ? item.target.port : 'auto';
    const routing = VALID_ROUTINGS.has(item.routing as EdgeRouting)
      ? (item.routing as EdgeRouting)
      : 'polyline';
    const bends = Array.isArray(item.bends)
      ? item.bends.filter(
          (b): b is Point => isPlainObj(b) && isFiniteNum(b.x) && isFiniteNum(b.y),
        )
      : [];
    const rawLabels = Array.isArray(item.labels)
      ? item.labels
      : typeof item.label === 'string'
        ? [item.label]
        : [];
    const labels = rawLabels
      .map((l, lIdx) => healEdgeLabel(l, lIdx))
      .filter((l): l is DiagramLabel<EdgeLabelPlacement> => l !== null);

    edges.push({
      id,
      source: { nodeId: sourceNodeId, port: sourcePort },
      target: { nodeId: targetNodeId, port: targetPort },
      routing,
      bends,
      style: healEdgeStyle(item.style),
      labels,
      ...(isPlainObj(item.data) ? { data: structuredClone(item.data) } : {}),
    });
  });

  const vp = isPlainObj(current.viewport) ? current.viewport : {};
  const metaObj = isPlainObj(current.meta) ? current.meta : {};

  // Preserve any unknown top-level custom keys inside `extensions` so user metadata is never lost
  const knownTopKeys = new Set([
    'schemaVersion',
    'meta',
    'viewport',
    'nodes',
    'edges',
    'extensions',
    'title',
  ]);
  const extraTopKeys: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(current)) {
    if (!knownTopKeys.has(k) && v !== undefined) {
      extraTopKeys[k] = structuredClone(v);
    }
  }
  const mergedExtensions =
    isPlainObj(current.extensions) || Object.keys(extraTopKeys).length > 0
      ? {
          ...extraTopKeys,
          ...(isPlainObj(current.extensions) ? structuredClone(current.extensions) : {}),
        }
      : undefined;

  const doc = validateDocument({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    meta: {
      title:
        typeof metaObj.title === 'string' && metaObj.title.trim()
          ? metaObj.title
          : 'Untitled Diagram',
      createdAt: typeof metaObj.createdAt === 'string' ? metaObj.createdAt : undefined,
      updatedAt: typeof metaObj.updatedAt === 'string' ? metaObj.updatedAt : undefined,
    },
    viewport: {
      x: isFiniteNum(vp.x) ? vp.x : 0,
      y: isFiniteNum(vp.y) ? vp.y : 0,
      zoom: isFiniteNum(vp.zoom) && vp.zoom > 0 ? Math.max(0.1, Math.min(8, vp.zoom)) : 1,
    },
    nodes,
    edges,
    extensions: mergedExtensions,
  });

  return {
    document: doc,
    migratedFromVersion: startVersion,
    droppedEdges,
    healedNodes,
  };
}

export function migrateDocument(input: unknown): DiagramDocument {
  return migrateDocumentWithReport(input).document;
}
