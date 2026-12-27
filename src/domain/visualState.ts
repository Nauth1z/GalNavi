import type { GuideDocument, PlaySession } from './model';
import { getGraphIndex, isPlayableFlowEdge } from './graphOrder';
import { deriveLoadBranchProjections } from './loadProjection';

export interface GuideNodeVisualState {
  isCurrent: boolean;
  isVisited: boolean;
  isOnChosenRoute: boolean;
  isAvailableNext: boolean;
  isUnselectedBranch: boolean;
}

const emptySessionKey = {} as PlaySession;
const visualStateCache = new WeakMap<GuideDocument, WeakMap<PlaySession, Map<string, GuideNodeVisualState>>>();

export function deriveGuideNodeVisualStates(graph: GuideDocument, session?: PlaySession): Map<string, GuideNodeVisualState> {
  const sessionKey = session ?? emptySessionKey;
  let bySession = visualStateCache.get(graph);
  const cached = bySession?.get(sessionKey);
  if (cached) return cached;

  const currentId = session?.currentNodeId;
  const visited = new Set(session?.visitedNodeIds ?? []);
  const chosenEdges = new Set(session?.chosenEdgeIds ?? []);
  const chosenRoute = new Set<string>(visited);
  if (currentId) chosenRoute.add(currentId);
  const history = session?.history;
  if (history) {
    for (let i = 0; i < history.length; i++) {
      const event = history[i]!;
      if (event.type === 'start') chosenRoute.add(event.nodeId);
      else if (event.type === 'advance') { chosenRoute.add(event.fromNodeId); chosenRoute.add(event.toNodeId); }
      else if (event.type === 'load') { chosenRoute.add(event.fromNodeId); chosenRoute.add(event.saveNodeId); }
      else if (event.type === 'rollback' && event.toNodeId) chosenRoute.add(event.toNodeId);
    }
  }

  const { nodes, outgoing } = getGraphIndex(graph);
  const available = new Set<string>();
  if (currentId) {
    const currentOut = outgoing.get(currentId);
    if (currentOut) {
      for (let i = 0; i < currentOut.length; i++) {
        const edge = currentOut[i]!;
        if (isPlayableFlowEdge(edge)) available.add(edge.target);
      }
    }
  }

  const unselected = new Set<string>();
  const queue: string[] = [];
  if (chosenEdges.size > 0) {
    for (let i = 0; i < graph.nodes.length; i++) {
      const edges = outgoing.get(graph.nodes[i]!.id);
      if (!edges || edges.length < 2) continue;
      let playableCount = 0;
      let hasChosen = false;
      for (let j = 0; j < edges.length; j++) {
        const edge = edges[j]!;
        if (!isPlayableFlowEdge(edge)) continue;
        playableCount++;
        if (chosenEdges.has(edge.id)) hasChosen = true;
      }
      if (playableCount < 2 || !hasChosen) continue;
      for (let j = 0; j < edges.length; j++) {
        const edge = edges[j]!;
        if (isPlayableFlowEdge(edge) && !chosenEdges.has(edge.id) && !chosenRoute.has(edge.target)) {
          queue.push(edge.target);
        }
      }
    }
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const nodeId = queue[cursor]!;
      if (unselected.has(nodeId) || chosenRoute.has(nodeId)) continue;
      unselected.add(nodeId);
      const nextEdges = outgoing.get(nodeId);
      if (!nextEdges) continue;
      for (let j = 0; j < nextEdges.length; j++) {
        const edge = nextEdges[j]!;
        if (isPlayableFlowEdge(edge)) queue.push(edge.target);
      }
    }
  }

  // Synchronize projected and referenced LOAD nodes with their SAVE and branch state:
  // 1) When the first node after a LOAD is completed (visited), treat the LOAD as completed too.
  // 2) When currently stopped on a LOAD node, highlight its projected branch entry (or SAVE) as available next.
  // 3) When its SAVE or branch entry is unselected, dim the LOAD node consistently.
  const projections = deriveLoadBranchProjections(graph);
  const projectedLoadIds = new Set<string>();
  for (let i = 0; i < projections.length; i++) {
    const projection = projections[i]!;
    projectedLoadIds.add(projection.loadNodeId);
    if (currentId === projection.loadNodeId) {
      available.add(projection.branchEntryNodeId);
    }
    if (visited.has(projection.branchEntryNodeId)) {
      visited.add(projection.loadNodeId);
      chosenRoute.add(projection.loadNodeId);
      unselected.delete(projection.loadNodeId);
    } else if (chosenEdges.has(projection.flowEdgeId)) {
      chosenRoute.add(projection.loadNodeId);
      unselected.delete(projection.loadNodeId);
    } else if (
      !chosenRoute.has(projection.loadNodeId) &&
      (unselected.has(projection.saveNodeId) || unselected.has(projection.branchEntryNodeId))
    ) {
      unselected.add(projection.loadNodeId);
    }
  }

  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.kind !== 'load' || projectedLoadIds.has(node.id)) continue;
    const nodeOut = outgoing.get(node.id);
    if (!nodeOut) continue;
    let refTarget: string | undefined;
    let refCount = 0;
    for (let j = 0; j < nodeOut.length; j++) {
      if (nodeOut[j]!.kind === 'load_reference') {
        refTarget = nodeOut[j]!.target;
        refCount++;
      }
    }
    const saveId = refCount === 1 && refTarget && nodes.get(refTarget)?.kind === 'save' ? refTarget : undefined;
    if (currentId === node.id && saveId) available.add(saveId);
    if (!chosenRoute.has(node.id) && saveId && unselected.has(saveId)) unselected.add(node.id);
  }

  const result = new Map<string, GuideNodeVisualState>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const id = graph.nodes[i]!.id;
    result.set(id, {
      isCurrent: id === currentId,
      isVisited: visited.has(id),
      isOnChosenRoute: chosenRoute.has(id),
      isAvailableNext: available.has(id),
      isUnselectedBranch: unselected.has(id),
    });
  }

  if (!bySession) {
    bySession = new WeakMap();
    visualStateCache.set(graph, bySession);
  }
  bySession.set(sessionKey, result);
  return result;
}

export function countEffectiveVisitedNodes(graph: GuideDocument, session?: PlaySession): { visited: number; total: number } {
  const states = deriveGuideNodeVisualStates(graph, session);
  let visited = 0;
  let total = 0;
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.ignored) continue;
    total += 1;
    if (states.get(node.id)?.isVisited) visited += 1;
  }
  return { visited, total };
}
