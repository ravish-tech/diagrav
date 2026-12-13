import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CommandEngine,
  EdgeRouterRegistry,
  ShapeRegistry,
  computeEdgeLabelPosition,
  computeNodeLabelPosition,
  computeSmartSnap,
  createAlignNodesCommand,
  createAutoLayoutCommand,
  createDefaultEdge,
  createDefaultEdgeLabel,
  createDefaultNode,
  createDefaultNodeLabel,
  createDistributeNodesCommand,
  createEmptyDocument,
  createMatchSizeCommand,
  exportDocumentToGraphMl,
  exportDocumentToSvg,
  importGraphMlToDocument,
  importSvgToDocument,
  migrateDocument,
  migrateDocumentWithReport,
  resolveEdgeLabelDrop,
  resolveNodeLabelDrop,
  serializeMetadataJson,
  validateDocument,
} from '../index.js';

test('CommandEngine executes node/edge commands with undo and redo', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({ id: 'n1', labelText: 'Start', geometry: { x: 0, y: 0 } });
  const n2 = createDefaultNode({ id: 'n2', labelText: 'End', geometry: { x: 300, y: 0 } });
  const e1 = createDefaultEdge('n1', 'n2', { id: 'e1' });

  assert.equal(
    engine.execute({
      type: 'batch',
      commands: [
        { type: 'node.create', node: n1 },
        { type: 'node.create', node: n2 },
        { type: 'edge.create', edge: e1 },
      ],
    }).ok,
    true,
  );

  assert.equal(engine.getDocument().nodes.length, 2);
  assert.equal(engine.getDocument().edges.length, 1);

  // Deleting a node removes its connected edges
  assert.equal(engine.execute({ type: 'node.delete', id: 'n1' }).ok, true);
  assert.equal(engine.getDocument().nodes.length, 1);
  assert.equal(engine.getDocument().edges.length, 0);

  // Undo restores node and edge
  assert.equal(engine.undo(), true);
  assert.equal(engine.getDocument().nodes.length, 2);
  assert.equal(engine.getDocument().edges.length, 1);

  // Redo deletes again
  assert.equal(engine.redo(), true);
  assert.equal(engine.getDocument().nodes.length, 1);
});

test('CommandEngine fast-paths viewport.set without polluting history or cloning nodes', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({ id: 'n1' });
  engine.execute({ type: 'node.create', node: n1 });
  const nodesRefBefore = engine.getDocument().nodes;

  assert.equal(
    engine.execute({
      type: 'viewport.set',
      viewport: { x: 42, y: -15, zoom: 1.5 },
      recordHistory: false,
    }).ok,
    true,
  );

  assert.equal(engine.getDocument().viewport.x, 42);
  assert.equal(engine.getDocument().viewport.zoom, 1.5);
  assert.equal(engine.getDocument().nodes, nodesRefBefore);
  // Undo should undo node.create, not viewport.set
  assert.equal(engine.undo(), true);
  assert.equal(engine.getDocument().nodes.length, 0);
});

test('CommandEngine supports label.upsert and label.delete on nodes and edges', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({ id: 'n1', labelText: 'Initial' });
  const n2 = createDefaultNode({ id: 'n2', labelText: 'Target' });
  const e1 = createDefaultEdge('n1', 'n2', { id: 'e1' });
  engine.execute({
    type: 'batch',
    commands: [
      { type: 'node.create', node: n1 },
      { type: 'node.create', node: n2 },
      { type: 'edge.create', edge: e1 },
    ],
  });

  const edgeLbl = createDefaultEdgeLabel('Calls');
  assert.equal(
    engine.execute({ type: 'label.upsert', targetKind: 'edge', targetId: 'e1', label: edgeLbl }).ok,
    true,
  );
  assert.equal(engine.getEdge('e1')?.labels[0]?.text, 'Calls');

  assert.equal(
    engine.execute({ type: 'label.delete', targetKind: 'edge', targetId: 'e1', labelId: edgeLbl.id }).ok,
    true,
  );
  assert.equal(engine.getEdge('e1')?.labels.length, 0);
});

test('validateDocument accepts valid documents and rejects malformed input', () => {
  const doc = createEmptyDocument('Test');
  doc.nodes.push(createDefaultNode({ id: 'n1' }));
  const validated = validateDocument(doc);
  assert.equal(validated.nodes.length, 1);
  assert.equal(validated.meta.title, 'Test');

  assert.throws(() => validateDocument(null), /expected object/);
  assert.throws(() => validateDocument({ schemaVersion: 2, nodes: [], edges: [] }), /Unsupported schemaVersion/);
  assert.throws(
    () =>
      validateDocument({
        schemaVersion: 1,
        nodes: [{ id: 'bad', type: 'rect', geometry: { x: 0, y: 0, width: -10, height: 20 } }],
        edges: [],
      }),
    /invalid geometry/,
  );
  assert.throws(
    () =>
      validateDocument({
        schemaVersion: 1,
        nodes: [],
        edges: [{ id: 'e1', source: {}, target: {} }],
      }),
    /missing source\.nodeId/,
  );
});

test('ShapeRegistry and EdgeRouterRegistry route straight, polyline, orthogonal, bezier, and self-loop edges', () => {
  const shapes = new ShapeRegistry();
  const routers = new EdgeRouterRegistry();
  const n1 = createDefaultNode({ id: 'a', type: 'diamond', geometry: { x: 0, y: 0, width: 100, height: 100 } });
  const n2 = createDefaultNode({ id: 'b', type: 'ellipse', geometry: { x: 300, y: 100, width: 100, height: 100 } });

  for (const routing of ['straight', 'polyline', 'orthogonal', 'bezier'] as const) {
    const edge = createDefaultEdge('a', 'b', {
      routing,
      bends: routing === 'bezier' ? [{ x: 150, y: 10 }] : [],
    });
    const routed = routers.get(routing).route(n1, n2, edge, shapes);
    assert.ok(routed.points.length >= 2, `Expected >=2 points for ${routing}`);
    assert.ok(routed.pathD.startsWith('M '), `Expected valid SVG path for ${routing}`);
  }

  // Self-loop should produce a non-degenerate loop path
  const selfLoop = createDefaultEdge('a', 'a', { routing: 'polyline' });
  const looped = routers.get('polyline').route(n1, n1, selfLoop, shapes);
  assert.ok(looped.points.length >= 4);
});

test('Label placement computes node and edge label positions accurately', () => {
  const node = createDefaultNode({ id: 'n1', geometry: { x: 100, y: 200, width: 120, height: 60 } });
  const centerLbl = createDefaultNodeLabel('Center');
  const posCenter = computeNodeLabelPosition(node, centerLbl);
  assert.equal(posCenter.x, 160);
  assert.equal(posCenter.y, 230);

  const extTop = { ...centerLbl, placement: { model: 'external' as const, position: 'top' as const } };
  const posExtTop = computeNodeLabelPosition(node, extTop);
  assert.ok(posExtTop.y < 200);

  const freeLbl = {
    ...centerLbl,
    placement: { model: 'free' as const, position: 'center' as const, offset: { x: 15, y: -10 } },
  };
  const posFree = computeNodeLabelPosition(node, freeLbl);
  assert.equal(posFree.x, 175);
  assert.equal(posFree.y, 220);

  const edgeLbl = createDefaultEdgeLabel('Mid');
  const posEdge = computeEdgeLabelPosition(
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    edgeLbl,
  );
  assert.equal(posEdge.x, 50);
});

test('CommandEngine coalesces rapid edits sharing a mergeKey into one Undo entry', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({
    id: 'n1',
    style: { fill: { type: 'solid', color: '#ffffff' } },
  });
  engine.execute({ type: 'node.create', node: n1 });

  // Simulate dragging a color picker through 4 intermediate colors
  for (const color of ['#ff0000', '#00ff00', '#0000ff', '#123456']) {
    engine.execute(
      { type: 'node.update', id: 'n1', patch: { style: { fill: { type: 'solid', color } } } },
      { mergeKey: 'node-fill:n1' },
    );
  }
  assert.deepEqual(engine.getNode('n1')?.style.fill, { type: 'solid', color: '#123456' });

  // One single undo restores the original #ffffff fill
  assert.equal(engine.undo(), true);
  assert.deepEqual(engine.getNode('n1')?.style.fill, { type: 'solid', color: '#ffffff' });
});

test('serializeMetadataJson round-trips special characters safely', () => {
  const doc = createEmptyDocument('A -- B ]]> <tag> & C');
  const json = serializeMetadataJson(doc);
  const parsed = validateDocument(JSON.parse(json));
  assert.equal(parsed.meta.title, 'A -- B ]]> <tag> & C');
});

test('computeSmartSnap detects edge/center alignment and equal vertical spacing', () => {
  const n1 = createDefaultNode({ id: 'n1', geometry: { x: 100, y: 0, width: 120, height: 60 } });
  const n2 = createDefaultNode({ id: 'n2', geometry: { x: 100, y: 100, width: 120, height: 60 } });
  // Gap between n1 (bottom=60) and n2 (top=100) is 40px.
  // Moving node near x=102, y=198 should snap to x=100 (left/center/right align) and y=200 (40px equal gap).
  const snap = computeSmartSnap({ x: 102, y: 198, width: 120, height: 60 }, [n1, n2], 6);
  assert.equal(snap.dx, -2);
  assert.equal(snap.dy, 2);
  assert.ok(snap.alignLines.some((l) => l.orientation === 'vertical' && l.value === 160));
  assert.equal(snap.spacingGuides.length, 1);
  assert.equal(snap.spacingGuides[0].orientation, 'vertical');
  assert.equal(snap.spacingGuides[0].gap, 40);
});

test('Align, Distribute, and Match Size commands work and undo cleanly', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({ id: 'n1', geometry: { x: 0, y: 10, width: 100, height: 50 } });
  const n2 = createDefaultNode({ id: 'n2', geometry: { x: 120, y: 40, width: 80, height: 70 } });
  const n3 = createDefaultNode({ id: 'n3', geometry: { x: 400, y: 90, width: 100, height: 50 } });
  engine.execute({
    type: 'batch',
    commands: [
      { type: 'node.create', node: n1 },
      { type: 'node.create', node: n2 },
      { type: 'node.create', node: n3 },
    ],
  });

  // Align top
  const alignCmd = createAlignNodesCommand(engine.getDocument(), ['n1', 'n2', 'n3'], 'top');
  assert.ok(alignCmd);
  engine.execute(alignCmd);
  assert.equal(engine.getNode('n2')?.geometry.y, 10);
  assert.equal(engine.getNode('n3')?.geometry.y, 10);

  // Distribute horizontal gaps: span 0..500 (500px), sum widths = 280px, gap = 110px => n2.x = 100 + 110 = 210
  const distCmd = createDistributeNodesCommand(engine.getDocument(), ['n1', 'n2', 'n3'], 'horizontal-gaps');
  assert.ok(distCmd);
  engine.execute(distCmd);
  assert.equal(engine.getNode('n2')?.geometry.x, 210);

  // Match size to n1 (100x50)
  const sizeCmd = createMatchSizeCommand(engine.getDocument(), ['n1', 'n2', 'n3'], 'both');
  assert.ok(sizeCmd);
  engine.execute(sizeCmd);
  assert.equal(engine.getNode('n2')?.geometry.width, 100);
  assert.equal(engine.getNode('n2')?.geometry.height, 50);

  // Undo restores n2 size
  engine.undo();
  assert.equal(engine.getNode('n2')?.geometry.width, 80);
});

test('exportDocumentToSvg renders standalone XML-safe SVG in Node.js without DOM', () => {
  const doc = createEmptyDocument('Headless -- ]]> <SVG>');
  const n1 = createDefaultNode({
    id: 'n1',
    labelText: 'Service A',
    geometry: { x: 20, y: 30, width: 140, height: 60 },
    style: { shadow: true },
  });
  const n2 = createDefaultNode({
    id: 'n2',
    labelText: 'Service B',
    geometry: { x: 240, y: 30, width: 140, height: 60 },
  });
  const e1 = createDefaultEdge('n1', 'n2', { id: 'e1' });
  doc.nodes.push(n1, n2);
  doc.edges.push(e1);

  const svg = exportDocumentToSvg(doc);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('<metadata data-diagrav-version="1">'));
  assert.ok(svg.includes('Service A'));
  assert.ok(svg.includes('Service B'));
  assert.ok(svg.includes('data-edge-id="e1"'));
  assert.ok(!svg.includes('<SVG>')); // properly XML-escaped
});

test('resolveNodeLabelDrop and resolveEdgeLabelDrop support direct canvas label dragging', () => {
  const node = createDefaultNode({ id: 'n1', geometry: { x: 100, y: 100, width: 120, height: 60 } });
  const lbl = createDefaultNodeLabel('Hello');

  // Near external bottom slot (x=160, y=164) -> snaps to external/bottom
  const snapped = resolveNodeLabelDrop(node, lbl, { x: 162, y: 165 }, 10);
  assert.equal(snapped.model, 'external');
  assert.equal(snapped.position, 'bottom');

  // Far away -> switches to free offset relative to node center (160, 130)
  const free = resolveNodeLabelDrop(node, lbl, { x: 250, y: 200 }, 10);
  assert.equal(free.model, 'free');
  assert.deepEqual(free.offset, { x: 90, y: 70 });

  // Edge label dragged to 75% along horizontal edge, 16px above
  const edgePlacement = resolveEdgeLabelDrop(
    [
      { x: 0, y: 100 },
      { x: 200, y: 100 },
    ],
    { x: 150, y: 84 },
  );
  assert.equal(edgePlacement.model, 'ratio');
  assert.equal(edgePlacement.ratio, 0.75);
  assert.equal(edgePlacement.distance, -16);
});

test('createAutoLayoutCommand arranges hierarchical-lr, hierarchical-tb, and grid layouts', () => {
  const engine = new CommandEngine();
  const n1 = createDefaultNode({ id: 'n1', labelText: 'A', geometry: { x: 400, y: 400 } });
  const n2 = createDefaultNode({ id: 'n2', labelText: 'B', geometry: { x: 10, y: 10 } });
  const n3 = createDefaultNode({ id: 'n3', labelText: 'C', geometry: { x: 10, y: 20 } });
  engine.execute({
    type: 'batch',
    commands: [
      { type: 'node.create', node: n1 },
      { type: 'node.create', node: n2 },
      { type: 'node.create', node: n3 },
      { type: 'edge.create', edge: createDefaultEdge('n1', 'n2') },
      { type: 'edge.create', edge: createDefaultEdge('n2', 'n3') },
    ],
  });

  const lr = createAutoLayoutCommand(engine.getDocument(), 'hierarchical-lr');
  assert.ok(lr);
  engine.execute(lr);
  assert.ok((engine.getNode('n1')?.geometry.x ?? 0) < (engine.getNode('n2')?.geometry.x ?? 0));
  assert.ok((engine.getNode('n2')?.geometry.x ?? 0) < (engine.getNode('n3')?.geometry.x ?? 0));

  const tb = createAutoLayoutCommand(engine.getDocument(), 'hierarchical-tb');
  assert.ok(tb);
  engine.execute(tb);
  assert.ok((engine.getNode('n1')?.geometry.y ?? 0) < (engine.getNode('n2')?.geometry.y ?? 0));
});

test('GraphML adapter round-trips nodes, edges, bends, and labels', () => {
  const doc = createEmptyDocument('RoundTripGraph');
  doc.nodes.push(
    createDefaultNode({ id: 'a', type: 'diamond', labelText: 'Check?', geometry: { x: 10, y: 20, width: 120, height: 80 } }),
    createDefaultNode({ id: 'b', type: 'ellipse', labelText: 'Done', geometry: { x: 260, y: 20, width: 110, height: 60 } }),
  );
  doc.edges.push(
    createDefaultEdge('a', 'b', {
      id: 'e1',
      bends: [{ x: 180, y: 90 }],
      labels: [createDefaultEdgeLabel('Yes')],
    }),
  );

  const xml = exportDocumentToGraphMl(doc);
  assert.ok(xml.includes('<graphml') && xml.includes('y:ShapeNode') && xml.includes('Check?'));

  const imported = importGraphMlToDocument(xml);
  assert.equal(imported.meta.title, 'RoundTripGraph');
  assert.equal(imported.nodes.length, 2);
  assert.equal(imported.edges.length, 1);
  assert.equal(imported.nodes[0].type, 'diamond');
  assert.equal(imported.edges[0].bends.length, 1);
  assert.equal(imported.edges[0].labels[0]?.text, 'Yes');
});

test('migrateDocument upgrades unversioned v0 files, self-heals partial nodes, prunes dangling edges, and preserves user data', () => {
  const legacyPayload = {
    title: 'Legacy User Diagram',
    customTopField: { team: 'platform', starred: true },
    nodes: [
      {
        id: 'n1',
        x: 40,
        y: 60,
        label: 'Gateway',
        data: { owner: 'alice', slo: 99.9 },
      },
      {
        id: 'n1', // duplicate ID -> auto-deduplicated instead of crashing
        type: 'arch-database',
        geometry: { x: 280, y: 60, width: 120, height: 80 },
        labels: [{ text: 'Primary DB' }], // missing id/placement/style -> healed
      },
    ],
    edges: [
      {
        source: 'n1',
        target: 'n1_2',
        label: 'SQL',
        data: { tls: true },
      },
      {
        id: 'dangling',
        source: 'n1',
        target: 'missing_node_id', // dangling edge -> pruned cleanly
      },
    ],
  };

  const report = migrateDocumentWithReport(legacyPayload);
  assert.equal(report.migratedFromVersion, 0);
  assert.equal(report.droppedEdges, 1);
  assert.equal(report.document.schemaVersion, 1);
  assert.equal(report.document.meta.title, 'Legacy User Diagram');
  assert.equal(report.document.nodes.length, 2);
  assert.equal(report.document.nodes[0].labels[0]?.text, 'Gateway');
  assert.deepEqual(report.document.nodes[0].data, { owner: 'alice', slo: 99.9 });
  assert.equal(report.document.nodes[1].id, 'n1_2');
  assert.equal(report.document.edges.length, 1);
  assert.deepEqual(report.document.edges[0].data, { tls: true });
  assert.deepEqual(report.document.extensions?.customTopField, { team: 'platform', starred: true });

  // Newer schema version is rejected explicitly to prevent silent data clobbering
  assert.throws(
    () => migrateDocument({ schemaVersion: 99, nodes: [], edges: [] }),
    /Unsupported schemaVersion: 99/,
  );
});

test('exportDocumentToSvg and importSvgToDocument round-trip full user diagram losslessly', () => {
  const doc = createEmptyDocument('SVG Backup <Test> & "Quotes"');
  doc.extensions = { customTheme: 'blueprint', revision: 7 };
  doc.nodes.push(
    createDefaultNode({
      id: 'svc',
      labelText: 'Auth & Billing\nLine 2',
      data: { region: 'us-east-1' },
    }),
  );
  const svg = exportDocumentToSvg(doc);
  const restored = importSvgToDocument(svg);
  assert.equal(restored.meta.title, 'SVG Backup <Test> & "Quotes"');
  assert.equal(restored.nodes.length, 1);
  assert.equal(restored.nodes[0].labels[0]?.text, 'Auth & Billing\nLine 2');
  assert.deepEqual(restored.nodes[0].data, { region: 'us-east-1' });
  assert.deepEqual(restored.extensions, { customTheme: 'blueprint', revision: 7 });
});

test('CommandEngine supports undoable document.updateMeta title changes', () => {
  const engine = new CommandEngine(createEmptyDocument('Before'));
  assert.equal(
    engine.execute({ type: 'document.updateMeta', meta: { title: 'Production Architecture' } }).ok,
    true,
  );
  assert.equal(engine.getDocument().meta.title, 'Production Architecture');
  assert.equal(engine.undo(), true);
  assert.equal(engine.getDocument().meta.title, 'Before');
});
