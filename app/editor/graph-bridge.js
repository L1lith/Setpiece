// Material graph document helpers.
//
// The Rete editor stays lazily loaded; these small helpers are what the scene
// serializer, inspector and tests use without mounting it.

export function emptyGraphDoc() {
  return {
    version: 2,
    touched: false,
    nodes: [{
      id: 'output',
      kind: 'output',
      label: 'Material output',
      position: { x: 330, y: 84 },
      controls: {},
    }],
    connections: [],
    composites: {},
  };
}

export function graphSummary(graph) {
  if (!graph) return null;
  return {
    nodes: graph.nodes?.length || 0,
    connections: graph.connections?.length || 0,
  };
}

export function graphIsWired(graph) {
  return Boolean(graph && Array.isArray(graph.connections) && graph.connections.length);
}
