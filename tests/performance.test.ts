import { describe, it, expect } from 'vitest';
import { deriveGuideNodeVisualStates } from '../src/domain/visualState';
import { validateGraph } from '../src/domain/validation';
import type { GuideDocument } from '../src/domain/model';

describe('synthetic graph benchmark (no timing thresholds)', () => {
  for (const size of [1000, 5000]) for (const branching of [false, true]) {
    it(`${size} nodes / ${branching ? 'branches' : 'chain'}`, () => {
      const graph: GuideDocument = {
        nodes: Array.from({ length: size }, (_, i) => ({ id: `n${i}`, kind: i ? 'step' : 'root', label: `步骤 ${i}`, parseConfidence: 1, parseWarnings: [], userEdited: false, source: { startLine: i + 1, endLine: i + 1 } })),
        edges: Array.from({ length: size - 1 }, (_, i) => ({ id: `e${i}`, source: `n${branching ? Math.floor(i / 3) : i}`, target: `n${i + 1}`, kind: 'progress' })),
      };
      const measure = (run: () => unknown) => { const samples: number[] = []; for (let i = 0; i < 5; i++) { const start = performance.now(); run(); samples.push(performance.now() - start); } return samples.sort((a, b) => a - b)[2]!.toFixed(2); };
      console.info(JSON.stringify({ size, branching, visualMs: measure(() => deriveGuideNodeVisualStates(graph)), validationMs: measure(() => validateGraph(graph)) }));
      expect(deriveGuideNodeVisualStates(graph).size).toBe(size);
    });
  }
});
