import { describe, expect, it } from 'vitest';
import type { GuideDocument, GuideNode } from '../src/domain/model';
import { advanceProgress, createSession, loadProgress, rollbackProgress, startProgress } from '../src/domain/progress';
import { countEffectiveVisitedNodes, deriveGuideNodeVisualStates } from '../src/domain/visualState';
import { createProject } from '../src/domain/project';
import { validateIntegrity } from '../src/storage/serialization';

const node = (id: string, kind: GuideNode['kind'] = 'step'): GuideNode => ({ id, kind, label: id, parseConfidence: 1, parseWarnings: [], userEdited: false });
const graph: GuideDocument = {
  nodes: [node('root', 'root'), node('a'), node('b'), node('c'), node('end', 'ending'), node('save', 'save'), node('load', 'load')],
  edges: [
    { id: 'ra', source: 'root', target: 'a', kind: 'progress' },
    { id: 'ab', source: 'a', target: 'b', kind: 'choice' }, { id: 'ac', source: 'a', target: 'c', kind: 'choice' },
    { id: 'be', source: 'b', target: 'end', kind: 'progress' },
    { id: 'ls', source: 'load', target: 'save', kind: 'load_reference' },
  ],
};

describe('progress', () => {
  it('advances a single path and records selected edge', () => {
    const started = startProgress(createSession('test', 1), 'root', graph, 2);
    const result = advanceProgress(started, graph, undefined, 3);
    expect(result.status).toBe('advanced'); expect(result.session.currentNodeId).toBe('a'); expect(result.session.chosenEdgeIds).toContain('ra');
  });
  it('requires an explicit branch and records it', () => {
    const session = { ...createSession(), currentNodeId: 'a' };
    expect(advanceProgress(session, graph).status).toBe('branch_required');
    const result = advanceProgress(session, graph, 'ab');
    expect(result.session.currentNodeId).toBe('b'); expect(result.session.chosenEdgeIds).toContain('ab');
  });
  it('records an ending', () => {
    const result = advanceProgress({ ...createSession(), currentNodeId: 'b' }, graph);
    expect(result.session.completedEndingNodeIds).toContain('end');
  });
  it('rolls back from history repeatedly', () => {
    let session = startProgress(createSession('test', 1), 'root', graph, 2);
    session = advanceProgress(session, graph, undefined, 3).session;
    session = advanceProgress(session, graph, 'ab', 4).session;
    session = rollbackProgress(session, graph, 5);
    expect(session.currentNodeId).toBe('a');
    session = rollbackProgress(session, graph, 6);
    expect(session.currentNodeId).toBe('root');
  });
  it('loads only through a unique load reference', () => {
    const session = loadProgress({ ...createSession(), currentNodeId: 'load' }, graph);
    expect(session.currentNodeId).toBe('save');
  });
  it('rejects an invalid current node', () => {
    expect(() => advanceProgress({ ...createSession(), currentNodeId: 'missing' }, graph)).toThrow('当前进度节点不存在');
  });
  it('orders branch choices by target source rather than edge array order', () => {
    const orderedGraph: GuideDocument = {
      nodes: [node('root', 'root'), { ...node('first'), source: { startLine: 2, endLine: 2 } }, { ...node('second'), source: { startLine: 3, endLine: 3 } }],
      edges: [{ id: 'second-edge', source: 'root', target: 'second', kind: 'choice' }, { id: 'first-edge', source: 'root', target: 'first', kind: 'choice' }],
    };
    const result = advanceProgress({ ...createSession(), currentNodeId: 'root' }, orderedGraph);
    expect(result.status).toBe('branch_required');
    if (result.status === 'branch_required') expect(result.edgeIds).toEqual(['first-edge', 'second-edge']);
  });
  it('derives chosen and unselected route state only from the session record', () => {
    const session = advanceProgress({ ...createSession(), currentNodeId: 'a' }, graph, 'ab', 2).session;
    const states = deriveGuideNodeVisualStates(graph, session);
    expect(states.get('b')?.isCurrent).toBe(true);
    expect(states.get('a')?.isVisited).toBe(true);
    expect(states.get('c')?.isUnselectedBranch).toBe(true);
    expect(states.get('c')?.isOnChosenRoute).toBe(false);
  });

  it('dims projected and referenced LOAD nodes when their SAVE or branch is unselected', () => {
    const branchGraph: GuideDocument = {
      nodes: [
        { ...node('root', 'root'), source: { startLine: 1, endLine: 1 } },
        { ...node('branch-a', 'choice'), source: { startLine: 2, endLine: 2 } },
        { ...node('branch-b', 'choice'), source: { startLine: 3, endLine: 3 } },
        { ...node('save-b', 'save'), saveSlot: '1', source: { startLine: 4, endLine: 4 } },
        { ...node('after-save', 'step'), source: { startLine: 5, endLine: 5 } },
        { ...node('load-b', 'load'), saveSlot: '1', source: { startLine: 6, endLine: 6 } },
        { ...node('after-load', 'step'), source: { startLine: 7, endLine: 7 } },
      ],
      edges: [
        { id: 'r-a', source: 'root', target: 'branch-a', kind: 'choice' },
        { id: 'r-b', source: 'root', target: 'branch-b', kind: 'choice' },
        { id: 'b-s', source: 'branch-b', target: 'save-b', kind: 'progress' },
        { id: 's-1', source: 'save-b', target: 'after-save', kind: 'progress' },
        { id: 's-2', source: 'save-b', target: 'after-load', kind: 'progress' },
        { id: 'l-s', source: 'load-b', target: 'save-b', kind: 'load_reference' },
      ],
    };
    const session = advanceProgress({ ...createSession(), currentNodeId: 'root' }, branchGraph, 'r-a', 2).session;
    const states = deriveGuideNodeVisualStates(branchGraph, session);
    expect(states.get('save-b')?.isUnselectedBranch).toBe(true);
    expect(states.get('load-b')?.isUnselectedBranch).toBe(true);
    expect(states.get('load-b')?.isAvailableNext).toBe(false);
  });

  it('advances from a projected LOAD node into its branch entry, passes integrity validation, and rolls back atomically', () => {
    const loadGraph: GuideDocument = {
      nodes: [
        { ...node('root', 'root'), source: { startLine: 1, endLine: 1 } },
        { ...node('save1', 'save'), saveSlot: '1', source: { startLine: 2, endLine: 2 } },
        { ...node('route-a', 'step'), source: { startLine: 3, endLine: 3 } },
        { ...node('load1', 'load'), saveSlot: '1', source: { startLine: 4, endLine: 4 } },
        { ...node('route-b', 'step'), source: { startLine: 5, endLine: 5 } },
        { ...node('end-b', 'ending'), source: { startLine: 6, endLine: 6 } },
      ],
      edges: [
        { id: 'r-s', source: 'root', target: 'save1', kind: 'progress' },
        { id: 's-a', source: 'save1', target: 'route-a', kind: 'progress' },
        { id: 's-b', source: 'save1', target: 'route-b', kind: 'progress' },
        { id: 'b-e', source: 'route-b', target: 'end-b', kind: 'progress' },
        { id: 'l-s', source: 'load1', target: 'save1', kind: 'load_reference' },
      ],
    };
    const started = startProgress(createSession('读档推进', 1), 'load1', loadGraph, 2);
    expect(deriveGuideNodeVisualStates(loadGraph, started).get('route-b')?.isAvailableNext).toBe(true);

    const advanced = advanceProgress(started, loadGraph, undefined, 10);
    expect(advanced.status).toBe('advanced');
    expect(advanced.session.currentNodeId).toBe('route-b');
    expect(advanced.session.chosenEdgeIds).toContain('s-b');
    expect(advanced.session.visitedNodeIds).toContain('load1');

    const project = { ...createProject('校验', '原文', loadGraph, 1), sessions: [advanced.session], activeSessionId: advanced.session.id };
    // Rewrite session IDs to match namespaced project guide or validate raw guide directly
    expect(() => validateIntegrity({ ...project, guide: loadGraph })).not.toThrow();

    const rolled = rollbackProgress(advanced.session, loadGraph, 20);
    expect(rolled.currentNodeId).toBe('load1');
  });

  it('falls back to SAVE when a LOAD has no projected branch and errors clearly when unbound', () => {
    const started = startProgress(createSession('回跳', 1), 'load', graph, 2);
    const result = advanceProgress(started, graph, undefined, 3);
    expect(result.status).toBe('advanced');
    expect(result.session.currentNodeId).toBe('save');

    const unboundGraph: GuideDocument = {
      nodes: [node('root', 'root'), node('orphan-load', 'load')],
      edges: [],
    };
    const orphanSession = startProgress(createSession('未绑定', 1), 'orphan-load', unboundGraph, 2);
    expect(() => advanceProgress(orphanSession, unboundGraph, undefined, 3)).toThrow('未绑定有效的 SAVE');
  });

  it('marks a LOAD node as completed when its first following node is completed', () => {
    const loadGraph: GuideDocument = {
      nodes: [
        { ...node('root', 'root'), source: { startLine: 1, endLine: 1 } },
        { ...node('save1', 'save'), saveSlot: '1', source: { startLine: 2, endLine: 2 } },
        { ...node('route-a', 'step'), source: { startLine: 3, endLine: 3 } },
        { ...node('load1', 'load'), saveSlot: '1', source: { startLine: 4, endLine: 4 } },
        { ...node('route-b', 'step'), source: { startLine: 5, endLine: 5 } },
        { ...node('end-b', 'ending'), source: { startLine: 6, endLine: 6 } },
      ],
      edges: [
        { id: 'r-s', source: 'root', target: 'save1', kind: 'progress' },
        { id: 's-a', source: 'save1', target: 'route-a', kind: 'progress' },
        { id: 's-b', source: 'save1', target: 'route-b', kind: 'progress' },
        { id: 'b-e', source: 'route-b', target: 'end-b', kind: 'progress' },
        { id: 'l-s', source: 'load1', target: 'save1', kind: 'load_reference' },
      ],
    };
    // Player jumps from SAVE 1 directly to route-b (skipping load1), then completes route-b into end-b.
    let session = startProgress(createSession('直达测试', 1), 'save1', loadGraph, 2);
    session = advanceProgress(session, loadGraph, 's-b', 3).session;
    // Before route-b is completed, load1 is on chosen route but not yet completed.
    expect(deriveGuideNodeVisualStates(loadGraph, session).get('load1')?.isVisited).toBe(false);
    // Complete route-b by advancing to end-b.
    session = advanceProgress(session, loadGraph, undefined, 4).session;
    const states = deriveGuideNodeVisualStates(loadGraph, session);
    expect(states.get('route-b')?.isVisited).toBe(true);
    expect(states.get('load1')?.isVisited).toBe(true);
    expect(countEffectiveVisitedNodes(loadGraph, session).visited).toBe(3); // save1, route-b, and load1
  });
});
