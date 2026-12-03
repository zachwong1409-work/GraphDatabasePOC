// Asks Aura and an independent in-memory implementation the same questions and compares every answer.
// Run `npm run load` first. A pass means the Cypher does exactly what the specification says.
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { Neo4jGraph, auraConfig } from '../src/neo4j.mjs';
import { runAnalysis } from '../src/analysis.mjs';

const cfg = auraConfig();
if (!cfg) { console.error('Set NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD in .env first.'); process.exit(1); }
const ds = generate();
const neo = await Neo4jGraph.connect(cfg);
if (!(await neo.ready())) { console.error('The graph is empty. Run: npm run load'); process.exit(1); }
const mem = await new MemoryGraph().load(ds);
await runAnalysis(mem, ds);

const sample = [...new Set([
  ...ds.rings.flatMap(r => r.members.filter((_, i) => i % 3 === 0)),
  ...ds.apps.filter(a => a.segment === 'household_of_fraud' || a.segment === 'repeat').slice(0, 12).map(a => a.id),
  ...ds.apps.filter((_, i) => i % 211 === 0).map(a => a.id)
])];
const byId = new Map(ds.apps.map(a => [a.id, a]));
const fails = [];
const same = (what, id, asOf, a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) fails.push({ what, id, asOf: asOf.slice(0, 10), neo4j: x.slice(0, 300), expected: y.slice(0, 300) }); };
const ms = { fraud: [], cluster: [], own: [] };
const t = async (k, f) => { const t0 = performance.now(); const r = await f(); ms[k].push(performance.now() - t0); return r; };

for (const id of sample) {
  for (const asOf of [ds.asOf, byId.get(id).submittedAt]) {
    const [nf, mf] = [await t('fraud', () => neo.fraudPaths(id, asOf)), await mem.fraudPaths(id, asOf)];
    same('fraud proximity', id, asOf, nf.map(p => [p.id, p.hops, p.weak]), mf.map(p => [p.id, p.hops, p.weak]));
    const [nc, mc] = [await t('cluster', () => neo.cluster(id, asOf)), await mem.cluster(id, asOf)];
    same('network', id, asOf, [nc.ids, nc.confirmedOthers, nc.denseEntities], [mc.ids, mc.confirmedOthers, mc.denseEntities]);
    const [no, mo] = [await t('own', () => neo.ownShares(id, asOf)), await mem.ownShares(id, asOf)];
    same('shared identifiers', id, asOf, no.map(o => [o.rel, o.entity, o.others]), mo.map(o => [o.rel, o.entity, o.others]));
  }
}
const [no, mo] = [await neo.overview(), await mem.overview()];
same('portfolio totals', 'all', ds.asOf, [no.apps, no.confirmedFraud, no.rulesApproved, no.graphFlagged, no.savedByGraph], [mo.apps, mo.confirmedFraud, mo.rulesApproved, mo.graphFlagged, mo.savedByGraph]);
same('detected rings', 'all', ds.asOf, no.rings.map(r => [r.id, r.members]), mo.rings.map(r => [r.id, r.members]));

const avg = a => (a.reduce((s, x) => s + x, 0) / a.length).toFixed(0);
console.log(`Checked ${sample.length} applications at two cutoffs each (${sample.length * 6} comparisons) + portfolio totals.`);
console.log(`Average Aura round trip: fraud proximity ${avg(ms.fraud)} ms, network ${avg(ms.cluster)} ms, shared identifiers ${avg(ms.own)} ms`);
if (fails.length) { console.error(`\n${fails.length} MISMATCH(ES):`); for (const f of fails.slice(0, 12)) console.error(JSON.stringify(f, null, 1)); await neo.close(); process.exit(1); }
console.log('PASS: Aura agrees with the reference implementation on every question.');
await neo.close();
