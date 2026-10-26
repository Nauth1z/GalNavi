import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { relative } from 'node:path';

const baseline = process.argv.includes('--baseline');
const result = await build({
  stdin: { contents: "export { deriveGuideNodeVisualStates as visual } from './src/domain/visualState'; export { validateGraph as validate } from './src/domain/validation';", resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', write: false,
  plugins: baseline ? [{ name: 'baseline-from-git', setup(builder) { builder.onLoad({ filter: /[\\/]src[\\/]domain[\\/].*\.ts$/ }, ({ path }) => ({ contents: execFileSync('git', ['show', `HEAD:${relative(process.cwd(), path).replaceAll('\\', '/')}`], { encoding: 'utf8' }), loader: 'ts' })); } }] : [],
});
const { visual, validate } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const measure = (run) => { const samples = []; for (let i = 0; i < 5; i++) { const start = performance.now(); run(); samples.push(performance.now() - start); } return Number(samples.sort((a, b) => a - b)[2].toFixed(3)); };
const rows = [];
for (const size of [1000, 5000]) for (const branching of [false, true]) {
  const graph = {
    nodes: Array.from({ length: size }, (_, i) => ({ id: `n${i}`, kind: i ? 'step' : 'root', label: `步骤 ${i}`, parseConfidence: 1, parseWarnings: [], userEdited: false, source: { startLine: i + 1, endLine: i + 1 } })),
    edges: Array.from({ length: size - 1 }, (_, i) => ({ id: `e${i}`, source: `n${branching ? Math.floor(i / 3) : i}`, target: `n${i + 1}`, kind: 'progress' })),
  };
  const fresh = () => ({ nodes: [...graph.nodes], edges: [...graph.edges] });
  const row = { size, shape: branching ? '3-way tree' : 'chain', visualColdMs: measure(() => visual(fresh())), validationColdMs: measure(() => validate(fresh())), visualWarmMs: measure(() => visual(graph)), validationWarmMs: measure(() => validate(graph)) };
  rows.push(row); console.log(row);
}
const report = { date: new Date().toISOString(), baseline, node: process.version, platform: process.platform, os: release(), cpu: cpus()[0]?.model, samples: 5, statistic: 'median', rows };
mkdirSync('docs', { recursive: true });
writeFileSync(`docs/performance-${baseline ? 'before' : 'after'}.json`, JSON.stringify(report, null, 2) + '\n');
