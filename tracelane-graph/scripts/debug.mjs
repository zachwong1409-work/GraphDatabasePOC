import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { assess } from '../src/analysis.mjs';
const ds = generate(); const g = new MemoryGraph(); await g.load(ds);
for (const rid of process.argv.slice(2)) {
  const r = ds.rings.find(x => x.id === rid);
  for (const id of r.members) {
    const a = ds.apps.find(x => x.id === id);
    const s = await assess(g, a, a.submittedAt);
    console.log(rid, id, a.submittedAt.slice(0, 10), a.fraud ? 'FRAUD@' + a.fraudConfirmedAt.slice(0, 10) : '-', 'pit', s.graph.score,
      s.graph.parts.map(p => p.key + ':' + p.points).join(' '), 'cl', s.signals.cluster.size, 'dense', s.signals.dense.entities, 'hops', s.nearestFraudHops);
  }
}
