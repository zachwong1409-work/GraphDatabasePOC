import { mkdir, writeFile } from 'node:fs/promises';
import { generate } from '../src/gen.mjs';
import { Neo4jGraph, auraConfig } from '../src/neo4j.mjs';
import { runAnalysis } from '../src/analysis.mjs';

const cfg = auraConfig();
if (!cfg) { console.error('Set NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD in .env first.'); process.exit(1); }
const ds = generate();
console.log('Connecting to', new URL(cfg.uri).hostname);
const graph = await Neo4jGraph.connect(cfg);
const t0 = Date.now();
if (process.argv.includes('--reuse') && await graph.ready()) console.log('Graph already loaded, keeping it.');
else await graph.load(ds, m => console.log(' ', m));
console.log('Scoring connected applications (point-in-time and current)…');
let last = 0;
const out = await runAnalysis(graph, ds, { concurrency: 8, onProgress: (n, total) => { if (n - last >= 100 || n === total) { last = n; console.log(`  ${n}/${total}`); } } });
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/analysis.json', import.meta.url), JSON.stringify({ backtest: out.backtest, rings: out.rings, generatedAt: new Date().toISOString() }));
console.log('Counts:', await graph.counts());
console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(0)}s. Start the app with: npm start`);
await graph.close();
