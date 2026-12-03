// Proves Aura returns the same raw findings as the in-memory reference engine, typology by typology,
// at the latest cutoff and at two earlier cutoffs. Needs the data loaded first (npm run load).
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { Neo4jGraph, auraConfig } from '../src/neo4j.mjs';
import { shape, TYPOLOGIES, DAY } from '../src/detect.mjs';

const cfg = auraConfig();
if (!cfg) { console.error('NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD are not set (see .env.example).'); process.exit(1); }
const ds = generate();
const twin = await new MemoryGraph().load(ds);
const aura = await Neo4jGraph.connect(cfg);
let bad = 0;
const norm = (typology, rows) => new Map(rows.map(r => { const a = shape(typology, r); return [a.id, `${a.accounts.join()}|${a.customers.join()}|${a.transfers.join()}|${a.total?.toFixed(2)}|${a.count ?? a.hops}|${a.effective}|${JSON.stringify(a.evidence)}`]; }));
try {
  for (const back of [0, 30, 60]) {
    const asOf = ds.asOf - back * DAY;
    const [x, y] = [await aura.detections(asOf), await twin.detections(asOf)];
    for (const t of Object.keys(TYPOLOGIES)) {
      const [a, b] = [norm(t, x[t]), norm(t, y[t])];
      const diff = [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k));
      console.log(`${diff.length ? 'FAIL' : 'ok  '} ${t.padEnd(12)} as of -${String(back).padStart(2)}d  aura ${a.size}  twin ${b.size}`);
      for (const k of diff) { bad++; console.log('     ', k, '\n       aura', a.get(k), '\n       twin', b.get(k)); }
    }
  }
} finally { await aura.close(); }
console.log(bad ? `\n${bad} mismatches` : '\nAura matches the reference engine.');
process.exit(bad ? 1 : 0);
