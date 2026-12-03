// Loads the synthetic bank into Aura and runs the detections once.
import { generate } from '../src/gen.mjs';
import { Neo4jGraph, auraConfig } from '../src/neo4j.mjs';
import { runDetection } from '../src/detect.mjs';

const cfg = auraConfig();
if (!cfg) { console.error('NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD are not set (see .env.example).'); process.exit(1); }
const ds = generate();
const g = await Neo4jGraph.connect(cfg);
try {
  await g.load(ds, m => console.log(m));
  console.log(await g.counts());
  const t0 = performance.now();
  const alerts = await runDetection(g, ds.asOf);
  console.log(`${alerts.length} alerts in ${Math.round(performance.now() - t0)} ms`);
} finally { await g.close(); }
