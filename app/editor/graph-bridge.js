// Material graph document helpers.
//
// The Rete editor stays lazily loaded; these small helpers are what the scene
// serializer, inspector and tests use without mounting it.

export function emptyGraphDoc(kind = 'material') {
  const camera = kind === 'camera';
  return {
    version: 2,
    touched: false,
    nodes: [{
      id: 'output',
      kind: camera ? 'cameraOutput' : 'output',
      label: camera ? 'Camera output' : 'Material output',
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

export function cameraGraphIsWired(graph) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) return false;
  const output = [...graph.nodes].reverse().find((node) => node?.kind === 'cameraOutput');
  if (!output) return false;
  return graph.connections.some((connection) => (
    connection?.target === output.id && connection?.targetInput === 'color'
  ));
}
