import type { CommandEngine } from '../commands/engine.js';
import type { DiagramCommand } from '../commands/types.js';
import { computeSmartSnap, type RectBox } from '../layout/alignment.js';
import { pointAlongPolyline, type EdgeRouterRegistry } from '../registries/edges.js';
import {
  computeEdgeLabelPosition,
  computeNodeLabelPosition,
  resolveEdgeLabelDrop,
  resolveNodeLabelDrop,
} from '../registries/labels.js';
import type { ShapeRegistry } from '../registries/shapes.js';
import {
  createDefaultEdge,
  createDefaultEdgeLabel,
  createDefaultNodeLabel,
  generateId,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramMode,
  type DiagramNode,
  type EdgeLabelPlacement,
  type EditorTool,
  type NodeGeometry,
  type NodeLabelPlacement,
  type Point,
} from '../schema/types.js';
import type { RenderState, SvgRenderer } from './svg-renderer.js';

export interface SelectionState {
  nodeIds: string[];
  edgeIds: string[];
}

export type SelectionListener = (selection: SelectionState) => void;

export interface ContextMenuEvent {
  clientX: number;
  clientY: number;
  worldPoint: Point;
  targetKind: 'canvas' | 'node' | 'edge';
  targetId?: string;
}

export type ContextMenuListener = (event: ContextMenuEvent) => void;

type DragSession =
  | { kind: 'pan'; startX: number; startY: number; origVpX: number; origVpY: number }
  | { kind: 'marquee'; startWorld: Point; additive: boolean }
  | {
      kind: 'move-nodes';
      startWorld: Point;
      origins: Map<string, { x: number; y: number }>;
      previewPositions: Map<string, { x: number; y: number }>;
      clickedNodeId?: string;
      collapseOnClick?: boolean;
      moved: boolean;
    }
  | {
      kind: 'resize-node';
      nodeId: string;
      dir: string;
      startWorld: Point;
      orig: { x: number; y: number; width: number; height: number };
      previewGeo: NodeGeometry;
      moved: boolean;
    }
  | {
      kind: 'create-edge';
      fromNodeId: string;
    }
  | {
      kind: 'pending-bend';
      edgeId: string;
      startClientX: number;
      startClientY: number;
      insertIndex: number;
      origBends: Point[];
      origRouting: DiagramEdge['routing'];
    }
  | {
      kind: 'move-bend';
      edgeId: string;
      bendIndex: number;
      origBends: Point[];
      origRouting: DiagramEdge['routing'];
      previewBends: Point[];
      previewRouting: DiagramEdge['routing'];
      isNewBend: boolean;
      moved: boolean;
    }
  | {
      kind: 'move-label';
      targetKind: 'node' | 'edge';
      targetId: string;
      labelId: string;
      startClientX: number;
      startClientY: number;
      origPlacement: NodeLabelPlacement | EdgeLabelPlacement;
      previewPlacement: NodeLabelPlacement | EdgeLabelPlacement;
      moved: boolean;
    };

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointsEqual(a: Point[], b: Point[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

export class InteractionController {
  private mode: DiagramMode;
  private readonlySelectable: boolean;
  private tool: EditorTool = 'select';
  private snapToGrid = true;
  private gridSize = 10;
  private showGrid = true;
  private selectedNodeIds = new Set<string>();
  private selectedEdgeIds = new Set<string>();
  private hoveredNodeId: string | null = null;
  private draftEdge: RenderState['draftEdge'] = null;
  private snapLines: RenderState['snapLines'] = [];
  private spacingGuides: RenderState['spacingGuides'] = [];
  private marqueeRect: RectBox | null = null;
  private draggingLabel: RenderState['draggingLabel'] = null;
  private drag: DragSession | null = null;
  private spacePressed = false;
  private clipboard: { nodes: DiagramNode[]; edges: DiagramEdge[]; pasteCount: number } | null = null;
  private selectionListeners = new Set<SelectionListener>();
  private contextMenuListeners = new Set<ContextMenuListener>();
  private activeInlineInput: HTMLTextAreaElement | null = null;

  constructor(
    private engine: CommandEngine,
    private renderer: SvgRenderer,
    private shapes: ShapeRegistry,
    private routers: EdgeRouterRegistry,
    initialMode: DiagramMode = 'editor',
    readonlySelectable = true,
  ) {
    this.mode = initialMode;
    this.readonlySelectable = readonlySelectable;
    this.bindEvents();
  }

  getRenderState(): RenderState {
    return {
      mode: this.mode,
      selectedNodeIds: this.selectedNodeIds,
      selectedEdgeIds: this.selectedEdgeIds,
      hoveredNodeId: this.hoveredNodeId,
      showGrid: this.showGrid,
      gridSize: this.gridSize,
      draftEdge: this.draftEdge,
      snapLines: this.snapLines,
      spacingGuides: this.spacingGuides,
      marqueeRect: this.marqueeRect,
      draggingLabel: this.draggingLabel,
    };
  }

  getMode(): DiagramMode {
    return this.mode;
  }

  setMode(mode: DiagramMode): void {
    this.mode = mode;
    if (mode === 'readonly') {
      this.abortDrag();
      this.draftEdge = null;
      this.snapLines = [];
      this.spacingGuides = [];
      this.marqueeRect = null;
      this.draggingLabel = null;
      this.hoveredNodeId = null;
      this.closeInlineEditor(false);
    }
    this.redraw();
  }

  getTool(): EditorTool {
    return this.tool;
  }

  setTool(tool: EditorTool): void {
    this.tool = tool;
    this.renderer.svg.style.cursor = tool === 'edge' ? 'crosshair' : 'default';
  }

  setSnapToGrid(enabled: boolean): void {
    this.snapToGrid = enabled;
  }

  setShowGrid(enabled: boolean): void {
    this.showGrid = enabled;
    this.redraw();
  }

  getSelection(): SelectionState {
    return {
      nodeIds: Array.from(this.selectedNodeIds),
      edgeIds: Array.from(this.selectedEdgeIds),
    };
  }

  selectNodes(ids: string[]): void {
    this.selectedNodeIds = new Set(ids);
    this.selectedEdgeIds.clear();
    this.emitSelection();
    this.redraw();
  }

  selectEdges(ids: string[]): void {
    this.selectedNodeIds.clear();
    this.selectedEdgeIds = new Set(ids);
    this.emitSelection();
    this.redraw();
  }

  clearSelection(): void {
    if (this.selectedNodeIds.size === 0 && this.selectedEdgeIds.size === 0) return;
    this.selectedNodeIds.clear();
    this.selectedEdgeIds.clear();
    this.emitSelection();
    this.redraw();
  }

  onSelectionChange(listener: SelectionListener): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  onContextMenu(listener: ContextMenuListener): () => void {
    this.contextMenuListeners.add(listener);
    return () => this.contextMenuListeners.delete(listener);
  }

  hasClipboard(): boolean {
    return Boolean(this.clipboard && this.clipboard.nodes.length > 0);
  }

  copySelection(): boolean {
    if (this.selectedNodeIds.size === 0) return false;
    const doc = this.engine.getDocument();
    const nodes = doc.nodes.filter((n) => this.selectedNodeIds.has(n.id)).map((n) => structuredClone(n));
    const edges = doc.edges
      .filter((e) => this.selectedNodeIds.has(e.source.nodeId) && this.selectedNodeIds.has(e.target.nodeId))
      .map((e) => structuredClone(e));
    this.clipboard = { nodes, edges, pasteCount: 0 };
    return true;
  }

  pasteClipboard(): boolean {
    if (this.mode !== 'editor' || !this.clipboard || this.clipboard.nodes.length === 0) return false;
    this.clipboard.pasteCount += 1;
    const offset = this.clipboard.pasteCount * 24;
    return this.insertClonedSubgraph(this.clipboard.nodes, this.clipboard.edges, offset, offset, 'Paste');
  }

  duplicateSelection(): boolean {
    if (this.mode !== 'editor' || this.selectedNodeIds.size === 0) return false;
    const doc = this.engine.getDocument();
    const nodes = doc.nodes.filter((n) => this.selectedNodeIds.has(n.id));
    const edges = doc.edges.filter(
      (e) => this.selectedNodeIds.has(e.source.nodeId) && this.selectedNodeIds.has(e.target.nodeId),
    );
    return this.insertClonedSubgraph(nodes, edges, 24, 24, 'Duplicate selection');
  }

  private insertClonedSubgraph(
    nodes: DiagramNode[],
    edges: DiagramEdge[],
    dx: number,
    dy: number,
    label: string,
  ): boolean {
    const idMap = new Map<string, string>();
    const commands: DiagramCommand[] = [];
    const newNodeIds: string[] = [];

    for (const orig of nodes) {
      const copy = structuredClone(orig);
      const newId = generateId('node');
      idMap.set(orig.id, newId);
      copy.id = newId;
      copy.geometry.x += dx;
      copy.geometry.y += dy;
      copy.labels = copy.labels.map((l) => ({ ...l, id: generateId('lbl') }));
      commands.push({ type: 'node.create', node: copy });
      newNodeIds.push(newId);
    }

    for (const origEdge of edges) {
      const newSrc = idMap.get(origEdge.source.nodeId);
      const newTgt = idMap.get(origEdge.target.nodeId);
      if (!newSrc || !newTgt) continue;
      const copyEdge = structuredClone(origEdge);
      copyEdge.id = generateId('edge');
      copyEdge.source = { ...copyEdge.source, nodeId: newSrc };
      copyEdge.target = { ...copyEdge.target, nodeId: newTgt };
      copyEdge.bends = copyEdge.bends.map((b) => ({ x: b.x + dx, y: b.y + dy }));
      copyEdge.labels = copyEdge.labels.map((l) => ({ ...l, id: generateId('lbl') }));
      commands.push({ type: 'edge.create', edge: copyEdge });
    }

    if (commands.length === 0) return false;
    this.engine.execute({ type: 'batch', commands, label });
    this.selectNodes(newNodeIds);
    return true;
  }

  zoomBy(factor: number): void {
    const doc = this.engine.getDocument();
    const rect = this.renderer.svg.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.15, Math.min(4, doc.viewport.zoom * factor));
    const scaleRatio = nextZoom / doc.viewport.zoom;
    this.engine.execute({
      type: 'viewport.set',
      viewport: {
        x: cx - (cx - doc.viewport.x) * scaleRatio,
        y: cy - (cy - doc.viewport.y) * scaleRatio,
        zoom: nextZoom,
      },
      recordHistory: false,
    });
  }

  setZoom(zoom: number): void {
    const doc = this.engine.getDocument();
    const rect = this.renderer.svg.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.15, Math.min(4, zoom));
    const scaleRatio = nextZoom / doc.viewport.zoom;
    this.engine.execute({
      type: 'viewport.set',
      viewport: {
        x: cx - (cx - doc.viewport.x) * scaleRatio,
        y: cy - (cy - doc.viewport.y) * scaleRatio,
        zoom: nextZoom,
      },
      recordHistory: false,
    });
  }

  destroy(): void {
    this.abortDrag();
    this.closeInlineEditor(false);
    const svg = this.renderer.svg;
    svg.removeEventListener('pointerdown', this.onPointerDown);
    svg.removeEventListener('selectstart', this.onSelectStart);
    svg.removeEventListener('contextmenu', this.onContextMenuDom);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('blur', this.onWindowBlur);
    svg.removeEventListener('wheel', this.onWheel);
    svg.removeEventListener('dblclick', this.onDoubleClick);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
  }

  private bindEvents(): void {
    const svg = this.renderer.svg;
    svg.addEventListener('pointerdown', this.onPointerDown);
    svg.addEventListener('selectstart', this.onSelectStart);
    svg.addEventListener('contextmenu', this.onContextMenuDom);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('blur', this.onWindowBlur);
    svg.addEventListener('wheel', this.onWheel, { passive: false });
    svg.addEventListener('dblclick', this.onDoubleClick);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  private onContextMenuDom = (e: MouseEvent): void => {
    if (this.contextMenuListeners.size === 0) return;
    e.preventDefault();
    const doc = this.engine.getDocument();
    const worldPoint = this.renderer.screenToWorld(e.clientX, e.clientY, doc);
    const target = e.target as Element | null;
    const nodeId = target?.closest('[data-node-id]')?.getAttribute('data-node-id');
    const edgeId =
      target?.closest('[data-edge-hit-id]')?.getAttribute('data-edge-hit-id') ??
      target?.closest('[data-edge-id]')?.getAttribute('data-edge-id');

    let targetKind: 'canvas' | 'node' | 'edge' = 'canvas';
    let targetId: string | undefined;
    if (nodeId) {
      targetKind = 'node';
      targetId = nodeId;
      if (!this.selectedNodeIds.has(nodeId)) {
        this.selectNodes([nodeId]);
      }
    } else if (edgeId) {
      targetKind = 'edge';
      targetId = edgeId;
      if (!this.selectedEdgeIds.has(edgeId)) {
        this.selectEdges([edgeId]);
      }
    }

    const payload: ContextMenuEvent = {
      clientX: e.clientX,
      clientY: e.clientY,
      worldPoint,
      targetKind,
      targetId,
    };
    for (const l of this.contextMenuListeners) l(payload);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === ' ' && this.spacePressed) {
      this.spacePressed = false;
      this.renderer.svg.style.cursor = this.tool === 'edge' ? 'crosshair' : 'default';
    }
  };

  private onSelectStart = (e: Event): void => {
    e.preventDefault();
  };

  /**
   * Projects any active drag session onto a transient shallow view of `doc` without ever mutating
   * `CommandEngine`'s committed state in-place. Returns `doc` in O(1) when idle.
   */
  getPreviewDocument(doc: DiagramDocument = this.engine.getDocument()): DiagramDocument {
    const s = this.drag;
    if (!s) return doc;

    if (s.kind === 'move-nodes' && s.moved && s.previewPositions.size > 0) {
      return {
        ...doc,
        nodes: doc.nodes.map((n) => {
          const pos = s.previewPositions.get(n.id);
          return pos ? { ...n, geometry: { ...n.geometry, x: pos.x, y: pos.y } } : n;
        }),
      };
    }

    if (s.kind === 'resize-node' && s.moved) {
      return {
        ...doc,
        nodes: doc.nodes.map((n) => (n.id === s.nodeId ? { ...n, geometry: { ...s.previewGeo } } : n)),
      };
    }

    if (s.kind === 'move-bend') {
      return {
        ...doc,
        edges: doc.edges.map((e) =>
          e.id === s.edgeId ? { ...e, bends: s.previewBends, routing: s.previewRouting } : e,
        ),
      };
    }

    if (s.kind === 'move-label' && s.moved) {
      if (s.targetKind === 'node') {
        const placement = s.previewPlacement as NodeLabelPlacement;
        return {
          ...doc,
          nodes: doc.nodes.map((n) =>
            n.id === s.targetId
              ? {
                  ...n,
                  labels: n.labels.map((l) => (l.id === s.labelId ? { ...l, placement } : l)),
                }
              : n,
          ),
        };
      }
      const placement = s.previewPlacement as EdgeLabelPlacement;
      return {
        ...doc,
        edges: doc.edges.map((e) =>
          e.id === s.targetId
            ? {
                ...e,
                labels: e.labels.map((l) => (l.id === s.labelId ? { ...l, placement } : l)),
              }
            : e,
        ),
      };
    }

    return doc;
  }

  private redraw(): void {
    this.renderer.render(this.getPreviewDocument(), this.getRenderState());
  }

  private emitSelection(): void {
    const sel = this.getSelection();
    for (const l of this.selectionListeners) l(sel);
  }

  private isSvgVisible(): boolean {
    const svg = this.renderer.svg;
    if (!svg.isConnected) return false;
    const rect = svg.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  private findNodeAt(world: Point, margin = 0): DiagramNode | null {
    const nodes = this.engine.getDocument().nodes;
    let containerHit: DiagramNode | null = null;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (
        world.x >= n.geometry.x - margin &&
        world.x <= n.geometry.x + n.geometry.width + margin &&
        world.y >= n.geometry.y - margin &&
        world.y <= n.geometry.y + n.geometry.height + margin
      ) {
        if (!this.shapes.get(n.type).isContainer) {
          return n;
        }
        if (!containerHit) containerHit = n;
      }
    }
    return containerHit;
  }

  private snap(val: number, bypass: boolean): number {
    if (!this.snapToGrid || bypass) return val;
    return Math.round(val / this.gridSize) * this.gridSize;
  }

  private computeBendInsertIndex(edge: DiagramEdge, src: DiagramNode, tgt: DiagramNode, world: Point): number {
    // Compare against the logical chain [srcCenter, ...edge.bends, tgtCenter]
    // so orthogonal synthetic corners don't skew the insertion index.
    const chain: Point[] = [
      { x: src.geometry.x + src.geometry.width / 2, y: src.geometry.y + src.geometry.height / 2 },
      ...edge.bends,
      { x: tgt.geometry.x + tgt.geometry.width / 2, y: tgt.geometry.y + tgt.geometry.height / 2 },
    ];
    let bestSeg = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chain.length - 1; i++) {
      const d = distToSegment(world, chain[i], chain[i + 1]);
      if (d < bestDist) {
        bestDist = d;
        bestSeg = i;
      }
    }
    return Math.min(bestSeg, edge.bends.length);
  }

  private abortDrag(): void {
    const session = this.drag;
    if (!session) return;
    this.drag = null;
    this.snapLines = [];
    this.spacingGuides = [];
    this.marqueeRect = null;
    this.draggingLabel = null;
    this.draftEdge = null;
    this.redraw();
  }

  private onPointerCancel = (): void => {
    this.abortDrag();
  };

  private onWindowBlur = (): void => {
    if (this.spacePressed) {
      this.spacePressed = false;
      this.renderer.svg.style.cursor = this.tool === 'edge' ? 'crosshair' : 'default';
    }
    this.abortDrag();
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.button !== 1) return;
    // Prevent native browser text selection when clicking, dragging, or double-clicking shapes
    e.preventDefault();
    this.closeInlineEditor(true);
    this.renderer.svg.focus({ preventScroll: true });

    const target = e.target as Element | null;
    const doc = this.engine.getDocument();
    const world = this.renderer.screenToWorld(e.clientX, e.clientY, doc);

    // Middle mouse OR Space+drag => pan
    if (e.button === 1 || this.spacePressed) {
      this.renderer.svg.style.cursor = 'grabbing';
      this.drag = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origVpX: doc.viewport.x,
        origVpY: doc.viewport.y,
      };
      return;
    }

    // 1. Resize handle
    const resizeEl = target?.closest('[data-resize-node-id]') as Element | null;
    const resizeNodeId = resizeEl?.getAttribute('data-resize-node-id');
    const resizeDir = resizeEl?.getAttribute('data-resize-dir');
    if (this.mode === 'editor' && resizeNodeId && resizeDir) {
      const node = this.engine.getNode(resizeNodeId);
      if (node) {
        this.drag = {
          kind: 'resize-node',
          nodeId: node.id,
          dir: resizeDir,
          startWorld: world,
          orig: {
            x: node.geometry.x,
            y: node.geometry.y,
            width: node.geometry.width,
            height: node.geometry.height,
          },
          previewGeo: { ...node.geometry },
          moved: false,
        };
      }
      return;
    }

    // 2. Port handle => start edge creation (checked BEFORE node hit!)
    const portEl = target?.closest('[data-port-node-id]') as Element | null;
    const portNodeId = portEl?.getAttribute('data-port-node-id');
    if (this.mode === 'editor' && portNodeId) {
      this.drag = { kind: 'create-edge', fromNodeId: portNodeId };
      this.draftEdge = { fromNodeId: portNodeId, toPoint: world, targetNodeId: null };
      this.redraw();
      return;
    }

    // 3. Bend handle => move existing bend
    const bendEl = target?.closest('[data-bend-edge-id]') as Element | null;
    const bendEdgeId = bendEl?.getAttribute('data-bend-edge-id');
    const bendIdxAttr = bendEl?.getAttribute('data-bend-index');
    if (this.mode === 'editor' && bendEdgeId && bendIdxAttr !== null && bendIdxAttr !== undefined) {
      const edge = this.engine.getEdge(bendEdgeId);
      if (edge) {
        const origBends = structuredClone(edge.bends);
        this.drag = {
          kind: 'move-bend',
          edgeId: edge.id,
          bendIndex: Number(bendIdxAttr),
          origBends,
          origRouting: edge.routing,
          previewBends: structuredClone(origBends),
          previewRouting: edge.routing,
          isNewBend: false,
          moved: false,
        };
      }
      return;
    }

    // 3b. Label handle => auto-select owner & drag-to-place label directly on canvas in 1 motion
    const labelEl = target?.closest('[data-label-id]') as Element | null;
    const labelId = labelEl?.getAttribute('data-label-id');
    const labelTargetId = labelEl?.getAttribute('data-label-target-id');
    const labelKind = labelEl?.getAttribute('data-label-kind') as 'node' | 'edge' | null;
    if (this.mode === 'editor' && labelId && labelTargetId && labelKind) {
      if (labelKind === 'node') {
        const node = this.engine.getNode(labelTargetId);
        const lbl = node?.labels.find((l) => l.id === labelId);
        if (lbl) {
          if (!this.selectedNodeIds.has(labelTargetId)) {
            this.selectedNodeIds = new Set([labelTargetId]);
            this.selectedEdgeIds.clear();
            this.emitSelection();
            this.redraw();
          }
          const origPlacement = structuredClone(lbl.placement);
          this.drag = {
            kind: 'move-label',
            targetKind: 'node',
            targetId: labelTargetId,
            labelId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            origPlacement,
            previewPlacement: structuredClone(origPlacement),
            moved: false,
          };
          return;
        }
      } else {
        const edge = this.engine.getEdge(labelTargetId);
        const lbl = edge?.labels.find((l) => l.id === labelId);
        if (lbl) {
          if (!this.selectedEdgeIds.has(labelTargetId)) {
            this.selectedNodeIds.clear();
            this.selectedEdgeIds = new Set([labelTargetId]);
            this.emitSelection();
            this.redraw();
          }
          const origPlacement = structuredClone(lbl.placement);
          this.drag = {
            kind: 'move-label',
            targetKind: 'edge',
            targetId: labelTargetId,
            labelId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            origPlacement,
            previewPlacement: structuredClone(origPlacement),
            moved: false,
          };
          return;
        }
      }
    }

    // 4. Node hit
    const nodeGroup = target?.closest('[data-node-id]') as Element | null;
    const nodeId = nodeGroup?.getAttribute('data-node-id');
    if (nodeId) {
      if (this.mode === 'editor' && this.tool === 'edge') {
        this.drag = { kind: 'create-edge', fromNodeId: nodeId };
        this.draftEdge = { fromNodeId: nodeId, toPoint: world, targetNodeId: null };
        this.redraw();
        return;
      }

      if (this.mode === 'readonly' && !this.readonlySelectable) {
        this.drag = {
          kind: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          origVpX: doc.viewport.x,
          origVpY: doc.viewport.y,
        };
        return;
      }

      const wasAlreadyInMulti =
        !e.shiftKey && this.selectedNodeIds.size > 1 && this.selectedNodeIds.has(nodeId);

      if (e.shiftKey) {
        if (this.selectedNodeIds.has(nodeId)) this.selectedNodeIds.delete(nodeId);
        else this.selectedNodeIds.add(nodeId);
      } else if (!this.selectedNodeIds.has(nodeId)) {
        this.selectedNodeIds = new Set([nodeId]);
        this.selectedEdgeIds.clear();
      }
      this.emitSelection();

      if (this.mode === 'editor') {
        // Alt+drag on a node detaches/moves its primary label directly
        if (e.altKey) {
          const node = this.engine.getNode(nodeId);
          const lbl = node?.labels[0];
          if (node && lbl) {
            const origPlacement = structuredClone(lbl.placement);
            this.drag = {
              kind: 'move-label',
              targetKind: 'node',
              targetId: nodeId,
              labelId: lbl.id,
              startClientX: e.clientX,
              startClientY: e.clientY,
              origPlacement,
              previewPlacement: structuredClone(origPlacement),
              moved: false,
            };
            this.redraw();
            return;
          }
        }

        const origins = new Map<string, { x: number; y: number }>();
        for (const id of this.selectedNodeIds) {
          const n = this.engine.getNode(id);
          if (n) origins.set(id, { x: n.geometry.x, y: n.geometry.y });
        }

        // Moving a container automatically carries all nodes whose centers lie inside it
        if (!e.altKey) {
          for (const id of this.selectedNodeIds) {
            const container = this.engine.getNode(id);
            if (!container || !this.shapes.get(container.type).isContainer) continue;
            const cx1 = container.geometry.x;
            const cy1 = container.geometry.y;
            const cx2 = cx1 + container.geometry.width;
            const cy2 = cy1 + container.geometry.height;
            for (const other of doc.nodes) {
              if (origins.has(other.id)) continue;
              const ox = other.geometry.x + other.geometry.width / 2;
              const oy = other.geometry.y + other.geometry.height / 2;
              if (ox >= cx1 && ox <= cx2 && oy >= cy1 && oy <= cy2) {
                origins.set(other.id, { x: other.geometry.x, y: other.geometry.y });
              }
            }
          }
        }

        this.drag = {
          kind: 'move-nodes',
          startWorld: world,
          origins,
          previewPositions: new Map(origins),
          clickedNodeId: nodeId,
          collapseOnClick: wasAlreadyInMulti,
          moved: false,
        };
      }
      this.redraw();
      return;
    }

    // 5. Edge hit (select AND allow 1-motion drag >4px to insert bend)
    const edgeHitEl = target?.closest('[data-edge-hit-id]') as Element | null;
    const edgeHitId = edgeHitEl?.getAttribute('data-edge-hit-id');
    if (edgeHitId) {
      if (this.mode === 'readonly' && !this.readonlySelectable) {
        this.drag = {
          kind: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          origVpX: doc.viewport.x,
          origVpY: doc.viewport.y,
        };
        return;
      }

      const wasSelected = this.selectedEdgeIds.has(edgeHitId);
      if (!wasSelected) {
        this.selectedNodeIds.clear();
        this.selectedEdgeIds = new Set([edgeHitId]);
        this.emitSelection();
        this.redraw();
      }

      if (this.mode === 'editor') {
        const edge = this.engine.getEdge(edgeHitId);
        if (edge) {
          const src = this.engine.getNode(edge.source.nodeId);
          const tgt = this.engine.getNode(edge.target.nodeId);
          if (src && tgt) {
            const insertIndex = this.computeBendInsertIndex(edge, src, tgt, world);
            this.drag = {
              kind: 'pending-bend',
              edgeId: edge.id,
              startClientX: e.clientX,
              startClientY: e.clientY,
              insertIndex,
              origBends: structuredClone(edge.bends),
              origRouting: edge.routing,
            };
          }
        }
      }
      return;
    }

    // 6. Empty canvas => Editor: marquee box-select (Space+drag / middle-click pans); Readonly: pan
    if (this.mode === 'editor') {
      if (!e.shiftKey) this.clearSelection();
      this.drag = { kind: 'marquee', startWorld: world, additive: e.shiftKey };
      this.marqueeRect = { x: world.x, y: world.y, width: 0, height: 0 };
      this.redraw();
      return;
    }
    this.clearSelection();
    this.drag = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origVpX: doc.viewport.x,
      origVpY: doc.viewport.y,
    };
  };

  private onPointerMove = (e: PointerEvent): void => {
    const doc = this.engine.getDocument();
    const world = this.renderer.screenToWorld(e.clientX, e.clientY, doc);

    if (!this.drag) {
      if (this.mode === 'editor' && this.isSvgVisible()) {
        const target = e.target as Element | null;
        const portNodeId = target?.closest?.('[data-port-node-id]')?.getAttribute('data-port-node-id');
        // Include outward port-offset margin (18px) so hovering onto outward ports never clears hoveredNodeId
        const hoverMargin = 18 / Math.max(0.15, doc.viewport.zoom);
        const hovered = portNodeId ?? this.findNodeAt(world, hoverMargin)?.id ?? null;
        if (hovered !== this.hoveredNodeId) {
          this.hoveredNodeId = hovered;
          this.redraw();
        }
      }
      return;
    }

    const bypassSnap = e.ctrlKey || e.metaKey;

    switch (this.drag.kind) {
      case 'pan': {
        const dx = e.clientX - this.drag.startX;
        const dy = e.clientY - this.drag.startY;
        this.engine.execute({
          type: 'viewport.set',
          viewport: {
            x: this.drag.origVpX + dx,
            y: this.drag.origVpY + dy,
            zoom: doc.viewport.zoom,
          },
          recordHistory: false,
        });
        break;
      }

      case 'marquee': {
        const x = Math.min(this.drag.startWorld.x, world.x);
        const y = Math.min(this.drag.startWorld.y, world.y);
        const width = Math.abs(world.x - this.drag.startWorld.x);
        const height = Math.abs(world.y - this.drag.startWorld.y);
        this.marqueeRect = { x, y, width, height };
        this.redraw();
        break;
      }

      case 'move-nodes': {
        const dx = world.x - this.drag.startWorld.x;
        const dy = world.y - this.drag.startWorld.y;
        if (!this.drag.moved && Math.hypot(dx, dy) < 1) break;
        this.drag.moved = true;
        this.snapLines = [];
        this.spacingGuides = [];

        // Compute bounding box of moving selection at raw dragged position
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [id, orig] of this.drag.origins.entries()) {
          const n = this.engine.getNode(id);
          if (!n) continue;
          const rx = orig.x + dx;
          const ry = orig.y + dy;
          minX = Math.min(minX, rx);
          minY = Math.min(minY, ry);
          maxX = Math.max(maxX, rx + n.geometry.width);
          maxY = Math.max(maxY, ry + n.geometry.height);
        }

        let snapOffsetX = 0;
        let snapOffsetY = 0;
        let usedSmartSnapX = false;
        let usedSmartSnapY = false;

        if (!bypassSnap && Number.isFinite(minX)) {
          // Exclude moving nodes AND background containers from smart-snap targets so nodes inside a Group Box don't jitter
          const others = doc.nodes.filter(
            (n) =>
              (!this.drag || (this.drag.kind === 'move-nodes' && !this.drag.origins.has(n.id))) &&
              !this.shapes.get(n.type).isContainer,
          );
          const threshold = 6 / Math.max(0.25, Math.min(1.5, doc.viewport.zoom));
          const smart = computeSmartSnap(
            { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
            others,
            threshold,
          );
          this.snapLines = smart.alignLines;
          this.spacingGuides = smart.spacingGuides;
          if (smart.alignLines.some((l) => l.orientation === 'vertical') || smart.spacingGuides.some((s) => s.orientation === 'horizontal')) {
            snapOffsetX = smart.dx;
            usedSmartSnapX = true;
          }
          if (smart.alignLines.some((l) => l.orientation === 'horizontal') || smart.spacingGuides.some((s) => s.orientation === 'vertical')) {
            snapOffsetY = smart.dy;
            usedSmartSnapY = true;
          }
        }

        // Store preview positions without mutating CommandEngine's committed document.
        const nextPreview = new Map<string, { x: number; y: number }>();
        for (const [id, orig] of this.drag.origins.entries()) {
          const nextX = usedSmartSnapX ? orig.x + dx + snapOffsetX : this.snap(orig.x + dx, bypassSnap);
          const nextY = usedSmartSnapY ? orig.y + dy + snapOffsetY : this.snap(orig.y + dy, bypassSnap);
          nextPreview.set(id, { x: nextX, y: nextY });
        }
        this.drag.previewPositions = nextPreview;
        this.redraw();
        break;
      }

      case 'resize-node': {
        const node = this.engine.getNode(this.drag.nodeId);
        if (!node) return;
        const dx = world.x - this.drag.startWorld.x;
        const dy = world.y - this.drag.startWorld.y;
        const o = this.drag.orig;
        let { x, y, width, height } = o;
        const minW = 36;
        const minH = 28;

        if (this.drag.dir.includes('e')) width = Math.max(minW, this.snap(o.width + dx, bypassSnap));
        if (this.drag.dir.includes('s')) height = Math.max(minH, this.snap(o.height + dy, bypassSnap));
        if (this.drag.dir.includes('w')) {
          const newX = this.snap(o.x + dx, bypassSnap);
          const newW = o.x + o.width - newX;
          if (newW >= minW) {
            x = newX;
            width = newW;
          }
        }
        if (this.drag.dir.includes('n')) {
          const newY = this.snap(o.y + dy, bypassSnap);
          const newH = o.y + o.height - newY;
          if (newH >= minH) {
            y = newY;
            height = newH;
          }
        }

        if (x !== o.x || y !== o.y || width !== o.width || height !== o.height) {
          this.drag.moved = true;
        }
        this.drag.previewGeo = { ...node.geometry, x, y, width, height };
        this.redraw();
        break;
      }

      case 'create-edge': {
        const hit = this.findNodeAt(world);
        const targetNodeId = hit && hit.id !== this.drag.fromNodeId ? hit.id : null;
        this.draftEdge = { fromNodeId: this.drag.fromNodeId, toPoint: world, targetNodeId };
        this.redraw();
        break;
      }

      case 'pending-bend': {
        // Require > 4px drag threshold before inserting a new bend point
        const dist = Math.hypot(e.clientX - this.drag.startClientX, e.clientY - this.drag.startClientY);
        if (dist < 4) break;
        const edge = this.engine.getEdge(this.drag.edgeId);
        if (!edge) break;

        const pt: Point = {
          x: this.snap(world.x, bypassSnap),
          y: this.snap(world.y, bypassSnap),
        };
        const nextBends = [...this.drag.origBends];
        nextBends.splice(this.drag.insertIndex, 0, pt);
        const previewRouting = edge.routing === 'straight' ? 'polyline' : edge.routing;
        this.drag = {
          kind: 'move-bend',
          edgeId: edge.id,
          bendIndex: this.drag.insertIndex,
          origBends: this.drag.origBends,
          origRouting: this.drag.origRouting,
          previewBends: nextBends,
          previewRouting,
          isNewBend: true,
          moved: true,
        };
        this.redraw();
        break;
      }

      case 'move-bend': {
        if (!this.drag.previewBends[this.drag.bendIndex]) return;
        const nextPt = {
          x: this.snap(world.x, bypassSnap),
          y: this.snap(world.y, bypassSnap),
        };
        const cur = this.drag.previewBends[this.drag.bendIndex];
        if (cur.x !== nextPt.x || cur.y !== nextPt.y) {
          this.drag.moved = true;
          const updated = [...this.drag.previewBends];
          updated[this.drag.bendIndex] = nextPt;
          this.drag.previewBends = updated;
          this.redraw();
        }
        break;
      }

      case 'move-label': {
        if (!this.drag.moved) {
          const dist = Math.hypot(e.clientX - this.drag.startClientX, e.clientY - this.drag.startClientY);
          if (dist < 3) break;
          this.drag.moved = true;
        }
        const { labelId } = this.drag;
        if (this.drag.targetKind === 'node') {
          const node = this.engine.getNode(this.drag.targetId);
          const lbl = node?.labels.find((l) => l.id === labelId);
          if (node && lbl) {
            const snapThresh = bypassSnap ? 0 : 10 / Math.max(0.25, doc.viewport.zoom);
            const nextPlacement = resolveNodeLabelDrop(node, lbl, world, snapThresh);
            this.drag.previewPlacement = nextPlacement;
            const pos = computeNodeLabelPosition(node, { ...lbl, placement: nextPlacement });
            this.draggingLabel = {
              kind: 'node',
              targetId: node.id,
              labelId: lbl.id,
              from: { x: node.geometry.x + node.geometry.width / 2, y: node.geometry.y + node.geometry.height / 2 },
              to: { x: pos.x, y: pos.y },
            };
            this.redraw();
          }
        } else {
          const edge = this.engine.getEdge(this.drag.targetId);
          const lbl = edge?.labels.find((l) => l.id === labelId);
          if (edge && lbl) {
            const src = this.engine.getNode(edge.source.nodeId);
            const tgt = this.engine.getNode(edge.target.nodeId);
            if (src && tgt) {
              const routed = this.routers.get(edge.routing).route(src, tgt, edge, this.shapes);
              const nextPlacement = resolveEdgeLabelDrop(routed.points, world);
              this.drag.previewPlacement = nextPlacement;
              const pos = computeEdgeLabelPosition(routed.points, { ...lbl, placement: nextPlacement });
              const anchor = pointAlongPolyline(
                routed.points,
                nextPlacement.model === 'ratio' ? (nextPlacement.ratio ?? 0.5) : 0.5,
              ).point;
              this.draggingLabel = {
                kind: 'edge',
                targetId: edge.id,
                labelId: lbl.id,
                from: anchor,
                to: { x: pos.x, y: pos.y },
              };
              this.redraw();
            }
          }
        }
        break;
      }
    }
  };

  private onPointerUp = (): void => {
    if (!this.drag) return;
    const session = this.drag;
    this.drag = null;
    this.snapLines = [];
    this.spacingGuides = [];
    this.draggingLabel = null;
    const finishedMarquee = this.marqueeRect;
    this.marqueeRect = null;

    switch (session.kind) {
      case 'pan': {
        this.renderer.svg.style.cursor = this.spacePressed
          ? 'grab'
          : this.tool === 'edge'
            ? 'crosshair'
            : 'default';
        break;
      }

      case 'marquee': {
        if (finishedMarquee && (finishedMarquee.width > 4 || finishedMarquee.height > 4)) {
          const doc = this.engine.getDocument();
          const hitIds = doc.nodes
            .filter((n) => {
              const nx1 = n.geometry.x;
              const ny1 = n.geometry.y;
              const nx2 = nx1 + n.geometry.width;
              const ny2 = ny1 + n.geometry.height;
              const mx1 = finishedMarquee.x;
              const my1 = finishedMarquee.y;
              const mx2 = mx1 + finishedMarquee.width;
              const my2 = my1 + finishedMarquee.height;
              // Require FULL enclosure for containers so box-selecting children inside a Group Box doesn't select the Group Box
              if (this.shapes.get(n.type).isContainer) {
                return nx1 >= mx1 && nx2 <= mx2 && ny1 >= my1 && ny2 <= my2;
              }
              return nx1 <= mx2 && nx2 >= mx1 && ny1 <= my2 && ny2 >= my1;
            })
            .map((n) => n.id);
          if (session.additive) {
            for (const id of hitIds) this.selectedNodeIds.add(id);
            this.selectedEdgeIds.clear();
            this.emitSelection();
          } else {
            this.selectNodes(hitIds);
            break;
          }
        }
        this.redraw();
        break;
      }

      case 'move-nodes': {
        if (!session.moved) {
          if (session.collapseOnClick && session.clickedNodeId) {
            this.selectNodes([session.clickedNodeId]);
          }
          break;
        }
        const commands: DiagramCommand[] = [];
        for (const [id, orig] of session.origins.entries()) {
          const pt = session.previewPositions.get(id);
          if (pt && (pt.x !== orig.x || pt.y !== orig.y)) {
            commands.push({ type: 'node.update', id, patch: { geometry: { x: pt.x, y: pt.y } } });
          }
        }
        if (commands.length > 0) {
          this.engine.execute({ type: 'batch', commands, label: 'Move nodes' });
        } else {
          this.redraw();
        }
        break;
      }

      case 'resize-node': {
        if (!session.moved) break;
        const finalGeo = session.previewGeo;
        if (
          finalGeo.x !== session.orig.x ||
          finalGeo.y !== session.orig.y ||
          finalGeo.width !== session.orig.width ||
          finalGeo.height !== session.orig.height
        ) {
          this.engine.execute({
            type: 'node.update',
            id: session.nodeId,
            patch: { geometry: finalGeo },
          });
        } else {
          this.redraw();
        }
        break;
      }

      case 'create-edge': {
        const targetId = this.draftEdge?.targetNodeId;
        this.draftEdge = null;
        if (targetId && targetId !== session.fromNodeId) {
          const edge = createDefaultEdge(session.fromNodeId, targetId);
          this.engine.execute({ type: 'edge.create', edge });
          this.selectEdges([edge.id]);
        } else {
          this.redraw();
        }
        break;
      }

      case 'pending-bend': {
        // Click without dragging (>4px): do nothing so double-click label editing works cleanly
        break;
      }

      case 'move-bend': {
        if (!session.moved && !session.isNewBend) break;
        const finalBends = structuredClone(session.previewBends);
        const finalRouting = session.previewRouting;
        if (!pointsEqual(finalBends, session.origBends) || finalRouting !== session.origRouting) {
          this.engine.execute({
            type: 'edge.update',
            id: session.edgeId,
            patch: {
              routing: finalRouting,
              bends: finalBends,
            },
          });
        } else {
          this.redraw();
        }
        break;
      }

      case 'move-label': {
        if (!session.moved) break;
        if (session.targetKind === 'node') {
          const node = this.engine.getNode(session.targetId);
          const lbl = node?.labels.find((l) => l.id === session.labelId);
          if (node && lbl) {
            this.engine.execute({
              type: 'label.upsert',
              targetKind: 'node',
              targetId: node.id,
              label: {
                ...structuredClone(lbl),
                placement: structuredClone(session.previewPlacement) as NodeLabelPlacement,
              },
            });
          }
        } else {
          const edge = this.engine.getEdge(session.targetId);
          const lbl = edge?.labels.find((l) => l.id === session.labelId);
          if (edge && lbl) {
            this.engine.execute({
              type: 'label.upsert',
              targetKind: 'edge',
              targetId: edge.id,
              label: {
                ...structuredClone(lbl),
                placement: structuredClone(session.previewPlacement) as EdgeLabelPlacement,
              },
            });
          }
        }
        break;
      }
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.closeInlineEditor(true);
    const doc = this.engine.getDocument();
    const rect = this.renderer.svg.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    // Smooth exponential zoom for both mouse wheels and macOS trackpads
    const clampedDelta = Math.max(-120, Math.min(120, e.deltaY));
    const zoomFactor = Math.exp(-clampedDelta * 0.0022);
    const nextZoom = Math.max(0.15, Math.min(4, doc.viewport.zoom * zoomFactor));
    const scaleRatio = nextZoom / doc.viewport.zoom;

    const nextX = mouseX - (mouseX - doc.viewport.x) * scaleRatio;
    const nextY = mouseY - (mouseY - doc.viewport.y) * scaleRatio;

    this.engine.execute({
      type: 'viewport.set',
      viewport: { x: nextX, y: nextY, zoom: nextZoom },
      recordHistory: false,
    });
  };

  private onDoubleClick = (e: MouseEvent): void => {
    if (this.mode !== 'editor') return;
    const target = e.target as Element | null;

    // 1. Double-click bend handle => remove bend (yEd behavior!)
    const bendEl = target?.closest('[data-bend-edge-id]') as Element | null;
    const bendEdgeId = bendEl?.getAttribute('data-bend-edge-id');
    const bendIdxAttr = bendEl?.getAttribute('data-bend-index');
    if (bendEdgeId && bendIdxAttr !== null && bendIdxAttr !== undefined) {
      const edge = this.engine.getEdge(bendEdgeId);
      if (edge) {
        const idx = Number(bendIdxAttr);
        const nextBends = edge.bends.filter((_, i) => i !== idx);
        this.engine.execute({ type: 'edge.update', id: edge.id, patch: { bends: nextBends } });
      }
      return;
    }

    // Proximity fallback for bend handle double-click on selected edges
    const doc = this.engine.getDocument();
    const world = this.renderer.screenToWorld(e.clientX, e.clientY, doc);
    const bendHitRadius = 10 / Math.max(0.15, doc.viewport.zoom);
    for (const selEdgeId of this.selectedEdgeIds) {
      const edge = this.engine.getEdge(selEdgeId);
      if (!edge) continue;
      const idx = edge.bends.findIndex((b) => Math.hypot(b.x - world.x, b.y - world.y) <= bendHitRadius);
      if (idx >= 0) {
        const nextBends = edge.bends.filter((_, i) => i !== idx);
        this.engine.execute({ type: 'edge.update', id: edge.id, patch: { bends: nextBends } });
        return;
      }
    }

    // 1b. Double-click label handle => edit label inline directly
    const labelEl = target?.closest('[data-label-id]') as Element | null;
    const labelTargetId = labelEl?.getAttribute('data-label-target-id');
    const labelKind = labelEl?.getAttribute('data-label-kind') as 'node' | 'edge' | null;
    if (labelTargetId && labelKind) {
      this.openInlineLabelEditor(labelKind, labelTargetId);
      return;
    }

    // 2. Double-click node => edit label
    const nodeGroup = target?.closest('[data-node-id]') as Element | null;
    const nodeId = nodeGroup?.getAttribute('data-node-id');
    if (nodeId) {
      this.openInlineLabelEditor('node', nodeId);
      return;
    }

    // 3. Double-click edge => edit edge label
    const edgeHitEl = target?.closest('[data-edge-hit-id]') as Element | null;
    const edgeHitId = edgeHitEl?.getAttribute('data-edge-hit-id');
    if (edgeHitId) {
      this.openInlineLabelEditor('edge', edgeHitId);
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.mode !== 'editor' || !this.isSvgVisible()) return;
    if (
      typeof document !== 'undefined' &&
      document.querySelector('dialog[open], [popover]:popover-open')
    ) {
      return;
    }
    const active = document.activeElement;
    if (
      active &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        (active as HTMLElement).isContentEditable ||
        Boolean(active.closest?.('dialog, [popover], [role="menu"]')))
    ) {
      return;
    }
    if (active?.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) {
      return;
    }
    // If another Diagrav canvas is explicitly focused, don't hijack its shortcuts
    if (active && active.classList.contains('diagrav-svg') && active !== this.renderer.svg) {
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    // Space => temporary hand-pan mode
    if (e.key === ' ' && !mod) {
      e.preventDefault();
      if (!this.spacePressed) {
        this.spacePressed = true;
        this.renderer.svg.style.cursor = 'grab';
      }
      return;
    }

    // Zoom hotkeys (Cmd+=, Cmd+-, Cmd+0)
    if (mod && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      this.zoomBy(1.2);
      return;
    }
    if (mod && e.key === '-') {
      e.preventDefault();
      this.zoomBy(1 / 1.2);
      return;
    }
    if (mod && e.key === '0') {
      e.preventDefault();
      this.setZoom(1);
      return;
    }

    // Undo / Redo (Cmd+Z / Cmd+Shift+Z / Ctrl+Y)
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.engine.redo();
      else this.engine.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      this.engine.redo();
      return;
    }

    // Copy / Cut / Paste (Cmd+C / Cmd+X / Cmd+V)
    if (mod && key === 'c' && this.selectedNodeIds.size > 0) {
      e.preventDefault();
      this.copySelection();
      return;
    }
    if (mod && key === 'x' && this.selectedNodeIds.size > 0) {
      e.preventDefault();
      if (this.copySelection()) {
        const commands: DiagramCommand[] = [];
        for (const id of this.selectedEdgeIds) commands.push({ type: 'edge.delete', id });
        for (const id of this.selectedNodeIds) commands.push({ type: 'node.delete', id });
        this.engine.execute({ type: 'batch', commands, label: 'Cut selection' });
        this.clearSelection();
      }
      return;
    }
    if (mod && key === 'v' && this.hasClipboard()) {
      e.preventDefault();
      this.pasteClipboard();
      return;
    }

    // Select All (Cmd+A)
    if (mod && key === 'a') {
      e.preventDefault();
      const doc = this.engine.getDocument();
      this.selectNodes(doc.nodes.map((n) => n.id));
      return;
    }

    // Duplicate selected nodes + internal edges (Cmd+D)
    if (mod && key === 'd' && this.selectedNodeIds.size > 0) {
      e.preventDefault();
      this.duplicateSelection();
      return;
    }

    // Arrow key nudge for selected nodes
    if (
      this.selectedNodeIds.size > 0 &&
      (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      const step = e.shiftKey ? 1 : this.gridSize;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      const commands: DiagramCommand[] = [];
      for (const id of this.selectedNodeIds) {
        const n = this.engine.getNode(id);
        if (n) {
          commands.push({
            type: 'node.update',
            id,
            patch: { geometry: { x: n.geometry.x + dx, y: n.geometry.y + dy } },
          });
        }
      }
      if (commands.length > 0) {
        this.engine.execute({ type: 'batch', commands, label: 'Nudge nodes' });
      }
      return;
    }

    // F2 => edit primary label of selected node/edge (yEd shortcut!)
    if (e.key === 'F2') {
      e.preventDefault();
      if (this.selectedNodeIds.size === 1) {
        this.openInlineLabelEditor('node', Array.from(this.selectedNodeIds)[0]);
      } else if (this.selectedEdgeIds.size === 1) {
        this.openInlineLabelEditor('edge', Array.from(this.selectedEdgeIds)[0]);
      }
      return;
    }

    // Escape => cancel draft / clear selection
    if (e.key === 'Escape') {
      this.abortDrag();
      this.draftEdge = null;
      this.clearSelection();
      return;
    }

    // Delete / Backspace
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.selectedNodeIds.size === 0 && this.selectedEdgeIds.size === 0) return;
      e.preventDefault();
      const commands: DiagramCommand[] = [];
      for (const id of this.selectedEdgeIds) commands.push({ type: 'edge.delete', id });
      for (const id of this.selectedNodeIds) commands.push({ type: 'node.delete', id });
      this.engine.execute({ type: 'batch', commands, label: 'Delete selection' });
      this.clearSelection();
    }
  };

  openInlineLabelEditor(kind: 'node' | 'edge', id: string): void {
    if (this.mode !== 'editor') return;
    this.closeInlineEditor(true);
    const doc = this.engine.getDocument();
    let worldPos: Point;
    let initialText = '';
    let baseFontSize = 13;
    let align: 'left' | 'center' | 'right' = 'center';
    let editorWidth = 180;

    if (kind === 'node') {
      const node = this.engine.getNode(id);
      if (!node) return;
      editorWidth = Math.max(130, Math.min(320, Math.round(node.geometry.width * doc.viewport.zoom)));
      const existing = node.labels[0];
      if (existing) {
        const pos = computeNodeLabelPosition(node, existing);
        worldPos = { x: pos.x, y: pos.y };
        initialText = existing.text;
        baseFontSize = existing.style.fontSize;
        align = pos.textAnchor === 'start' ? 'left' : pos.textAnchor === 'end' ? 'right' : 'center';
      } else {
        worldPos = {
          x: node.geometry.x + node.geometry.width / 2,
          y: node.geometry.y + node.geometry.height / 2,
        };
      }
    } else {
      const edge = this.engine.getEdge(id);
      if (!edge) return;
      const src = this.engine.getNode(edge.source.nodeId);
      const tgt = this.engine.getNode(edge.target.nodeId);
      if (!src || !tgt) return;
      const routed = this.routers.get(edge.routing).route(src, tgt, edge, this.shapes);
      const existing = edge.labels[0];
      if (existing) {
        const pos = computeEdgeLabelPosition(routed.points, existing);
        worldPos = { x: pos.x, y: pos.y };
        initialText = existing.text;
        baseFontSize = existing.style.fontSize;
      } else {
        worldPos = pointAlongPolyline(routed.points, 0.5).point;
      }
    }

    const screen = this.renderer.worldToScreen(worldPos, doc);
    const scaledFont = Math.max(11, Math.min(28, Math.round(baseFontSize * doc.viewport.zoom)));
    const input = document.createElement('textarea');
    input.value = initialText;
    input.rows = Math.max(1, initialText.split('\n').length);
    input.style.position = 'fixed';
    input.style.width = `${editorWidth}px`;
    input.style.minHeight = '30px';
    input.style.padding = '4px 8px';
    input.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    input.style.fontSize = `${scaledFont}px`;
    input.style.lineHeight = '1.3';
    input.style.textAlign = align;
    input.style.resize = 'none';
    input.style.overflow = 'hidden';
    input.style.boxSizing = 'border-box';
    input.style.border = '2px solid var(--j-accent, #2563eb)';
    input.style.borderRadius = '6px';
    input.style.background = 'var(--j-surface-1, #ffffff)';
    input.style.color = 'var(--j-fg, #0f172a)';
    input.style.outline = 'none';
    input.style.zIndex = '9999';
    input.style.boxShadow = '0 4px 12px rgba(15, 23, 42, 0.18)';

    const syncSizeAndPos = () => {
      input.style.height = 'auto';
      const h = Math.max(30, input.scrollHeight + 4);
      input.style.height = `${h}px`;
      const leftPos =
        align === 'left'
          ? screen.x - 8
          : align === 'right'
            ? screen.x - editorWidth + 8
            : screen.x - editorWidth / 2;
      input.style.left = `${leftPos}px`;
      input.style.top = `${screen.y - h / 2}px`;
    };

    const commit = () => {
      const text = input.value;
      if (text === initialText) return;
      if (kind === 'node') {
        const node = this.engine.getNode(id);
        if (node) {
          const existing = node.labels[0] ?? createDefaultNodeLabel(text);
          this.engine.execute({
            type: 'label.upsert',
            targetKind: 'node',
            targetId: id,
            label: { ...existing, text },
          });
        }
      } else {
        const edge = this.engine.getEdge(id);
        if (edge) {
          const existing = edge.labels[0] ?? createDefaultEdgeLabel(text);
          this.engine.execute({
            type: 'label.upsert',
            targetKind: 'edge',
            targetId: id,
            label: { ...existing, text },
          });
        }
      }
    };

    input.addEventListener('input', syncSizeAndPos);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        this.closeInlineEditor(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        this.closeInlineEditor(false);
      }
    });
    input.addEventListener('blur', () => this.closeInlineEditor(true));

    (input as HTMLTextAreaElement & { __commit?: () => void }).__commit = commit;
    document.body.appendChild(input);
    syncSizeAndPos();
    input.focus();
    input.select();
    this.activeInlineInput = input;
  }

  private closeInlineEditor(commit: boolean): void {
    const input = this.activeInlineInput;
    if (!input) return;
    this.activeInlineInput = null;
    if (commit) {
      const fn = (input as HTMLTextAreaElement & { __commit?: () => void }).__commit;
      fn?.();
    }
    input.remove();
  }
}
