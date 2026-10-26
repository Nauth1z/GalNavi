import type { GuideDocument, GuideEdge, GuideNode } from './model';

export const MAIN_LAYOUT_EDGE_KINDS = ['progress', 'choice', 'unlock'] as const;
const mainLayoutKinds = new Set<string>(MAIN_LAYOUT_EDGE_KINDS);

export function compareNodesBySourceOrder(left: GuideNode, right: GuideNode): number {
  const leftLine = left.source?.startLine ?? Number.MAX_SAFE_INTEGER;
  const rightLine = right.source?.startLine ?? Number.MAX_SAFE_INTEGER;
  if (leftLine !== rightLine) return leftLine - rightLine;
  const leftEnd = left.source?.endLine ?? Number.MAX_SAFE_INTEGER;
  const rightEnd = right.source?.endLine ?? Number.MAX_SAFE_INTEGER;
  if (leftEnd !== rightEnd) return leftEnd - rightEnd;
  return left.id.localeCompare(right.id);
}

export function compareNodesByPreferredOrder(left: GuideNode, right: GuideNode): number {
  if (left.position && right.position && left.position.x !== right.position.x) return left.position.x - right.position.x;
  return compareNodesBySourceOrder(left, right);
}

export function isMainLayoutEdge(edge: GuideEdge): boolean {
  return mainLayoutKinds.has(edge.kind);
}

export function isPlayableFlowEdge(edge: GuideEdge): boolean {
  return isMainLayoutEdge(edge);
}

export function getOrderedFlowEdges(graph: GuideDocument, sourceId: string): GuideEdge[] {
  const index = getGraphIndex(graph);
  const cached = index.ordered.get(sourceId); if (cached) return cached;
  const nodes = index.nodes;
  const ordered = (index.outgoing.get(sourceId) ?? [])
    .filter(isPlayableFlowEdge)
    .sort((left, right) => {
      const leftTarget = nodes.get(left.target);
      const rightTarget = nodes.get(right.target);
      if (leftTarget && rightTarget) {
        const nodeOrder = compareNodesByPreferredOrder(leftTarget, rightTarget);
        if (nodeOrder !== 0) return nodeOrder;
      } else if (leftTarget) return -1;
      else if (rightTarget) return 1;
      const labelOrder = (left.label ?? '').localeCompare(right.label ?? '');
      return labelOrder || left.id.localeCompare(right.id);
    });
  index.ordered.set(sourceId, ordered); return ordered;
}

const adjacencyCache = new WeakMap<GuideEdge[], { incoming: Map<string, GuideEdge[]>; outgoing: Map<string, GuideEdge[]> }>();
const graphCache = new WeakMap<GuideDocument, GraphIndex>();
export interface GraphIndex {
  nodes: Map<string, GuideNode>;
  incoming: Map<string, GuideEdge[]>;
  outgoing: Map<string, GuideEdge[]>;
  savesBySlot: Map<string, GuideNode[]>;
  ordered: Map<string, GuideEdge[]>;
}
export function getGraphIndex(graph: GuideDocument): GraphIndex {
  const previous = graphCache.get(graph); if (previous) return previous;
  let adjacency = adjacencyCache.get(graph.edges);
  if (!adjacency) {
    adjacency = { incoming: new Map(), outgoing: new Map() };
    for (const edge of graph.edges) {
      const outgoing = adjacency.outgoing.get(edge.source) ?? []; outgoing.push(edge); adjacency.outgoing.set(edge.source, outgoing);
      const incoming = adjacency.incoming.get(edge.target) ?? []; incoming.push(edge); adjacency.incoming.set(edge.target, incoming);
    }
    adjacencyCache.set(graph.edges, adjacency);
  }
  const savesBySlot = new Map<string, GuideNode[]>();
  for (const node of graph.nodes) if (node.kind === 'save' && node.saveSlot) { const saves = savesBySlot.get(node.saveSlot) ?? []; saves.push(node); savesBySlot.set(node.saveSlot, saves); }
  const index = { ...adjacency, nodes: new Map(graph.nodes.map((node) => [node.id, node])), savesBySlot, ordered: new Map<string, GuideEdge[]>() };
  graphCache.set(graph, index); return index;
}
