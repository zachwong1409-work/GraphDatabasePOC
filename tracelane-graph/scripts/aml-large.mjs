// Large synthetic AML dataset on Neo4j Aura: size it, load it, and compare Aura's alert grouping with the in-memory result.
//   node scripts/aml-large.mjs [--scale 20]                 DRY RUN (default): generate, count, check the room, run in memory. Connects to nothing.
//   node scripts/aml-large.mjs --scale 20 --check           also read Aura's current size (read-only) and check the room
//   node scripts/aml-large.mjs --scale 20 --load --yes      WRITES the dataset to the demo Aura instance (AML labels only), then the alerts
//   node scripts/aml-large.mjs --scale 20 --compare         read-only: Aura's grouping against the in-memory grouping
//   node scripts/aml-large.mjs --scale 20 --detect [--days 60] [--timeout-s 120]   read-only: the seven detections run by Neo4j, compared with memory
// Writes only happen with both --load and --yes. Run only against the dedicated demo instance.
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, DAY } from '../src/aml/detect.mjs';
import { consolidate, groupKeys, C } from '../src/aml/consolidate.mjs';
import { estimate, checkRoom, compareAlerts, AmlAura, FREE_LIMITS, MAX_SHARE } from '../src/aml/aura.mjs';
import { Neo4jGraph, auraConfig } from '../src/neo4j.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; }, flag = k => process.argv.includes(k);
const scale = +arg('--scale', 20), pct = x => (x * 100).toFixed(0) + '%', ms = t => Math.round(performance.now() - t) + ' ms';
if (!(scale >= 1 && scale <= 200)) { console.error('--scale must be 1 to 200'); process.exit(2); }

let t = performance.now();
const ds = generate(11, { scale }), est = estimate(ds);
console.log(`Generated scale ${scale} in ${ms(t)}: ${ds.customers.length} customers, ${ds.accounts.length} accounts, ${ds.transfers.length} transfers, ${ds.identifiers.length} identifiers`);
console.log(`Would add ${est.totalNodes} nodes and ${est.totalRelationships} relationships (${JSON.stringify(est.nodes)} / ${JSON.stringify(est.relationships)})`);

t = performance.now();
const mem = await new MemoryGraph().load(ds), alerts = await runDetection(mem, ds.asOf), ctx = mem.consolidationContext(ds.asOf);
const planted = ds.truth.filter(x => !x.decoy), found = new Set(alerts.map(a => a.id));
console.log(`In memory: ${alerts.length} alerts in ${ms(t)}; planted ${planted.length}, ${planted.filter(x => found.has(`AL-${x.typology}-${x.key}`) || alerts.some(a => a.typology === x.typology && a.key === x.key)).length} found`);
t = performance.now();
const local = consolidate(mem.rawAlerts(), ctx);
console.log(`In-memory grouping: ${local.cases.length} cases (${local.cases.reduce((n, c) => n + c.alerts.length, 0)} alerts), ${local.standalone.length} standing alone, ${local.hubs.length} hub entities set aside, ${ms(t)}`);

if (!flag('--check') && !flag('--load') && !flag('--compare') && !flag('--detect')) {
  console.log(`\nDry run only. Nothing was connected to or written. Free-tier room: ceilings assumed ${FREE_LIMITS.nodes} nodes / ${FREE_LIMITS.relationships} relationships, loads refused above ${pct(MAX_SHARE)}.`);
  process.exit(0);
}
const cfg = auraConfig();
if (!cfg) { console.error('Set NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD in .env first.'); process.exit(1); }
console.log('\nConnecting to', new URL(cfg.uri).hostname);
const aura = new AmlAura(await Neo4jGraph.connect(cfg));
try {
  const cur = await aura.counts(), room = checkRoom(est, cur);
  console.log(`Aura now: ${cur.nodes} nodes, ${cur.relationships} relationships (AML data: ${cur.amlNodes} / ${cur.amlRelationships}; other data: ${cur.otherNodes} / ${cur.otherRelationships})`);
  console.log(`After this load: ${room.nodes} nodes (${pct(room.nodeShare)} of the Free ceiling), ${room.relationships} relationships (${pct(room.relationshipShare)}). ${room.ok ? 'Within the limit.' : 'OVER the ' + pct(MAX_SHARE) + ' limit: refusing to load.'}`);

  if (flag('--load')) {
    if (!flag('--yes')) { console.error('\nNot loading: this writes to Aura. Add --yes to confirm.'); process.exit(1); }
    if (!room.ok) process.exit(1);
    t = performance.now();
    await aura.load(ds, m => console.log(' ', m));
    const n = await aura.loadAlerts(alerts, ctx);
    console.log(`Loaded in ${Math.round((performance.now() - t) / 1000)} s, with ${n} alerts. Aura now:`, await aura.counts());
  }
  if (flag('--compare')) {
    t = performance.now();
    const keys = await aura.groupingKeys(mem.rawAlerts(), ds.asOf), remote = groupKeys(mem.rawAlerts(), keys);
    const ms1 = ms(t), shape = r => JSON.stringify(r.cases.map(c => [c.alerts.slice().sort(), c.why.map(w => w.key).sort()]).sort()) + '|' + JSON.stringify(r.standalone) + '|' + JSON.stringify(r.hubs.map(h => [h.key, h.alerts]).sort());
    console.log(`Aura grouping: ${remote.cases.length} cases, ${remote.standalone.length} standing alone, ${remote.hubs.length} hub entities, key queries took ${ms1}`);
    if (shape(remote) === shape(local)) console.log('SAME: Aura and the in-memory engine group the alerts identically (cases, reasons and hubs).');
    else {
      console.log('DIFFERENT: the two groupings disagree.');
      const a = new Set(local.cases.map(c => c.alerts.slice().sort().join())), b = new Set(remote.cases.map(c => c.alerts.slice().sort().join()));
      for (const x of a) if (!b.has(x)) console.log('  only in memory:', x);
      for (const x of b) if (!a.has(x)) console.log('  only on Aura:', x);
      process.exitCode = 1;
    }
  }
  if (flag('--detect')) {
    const days = +arg('--days', 0), asOf = ds.asOf - days * DAY, timeoutMs = +arg('--timeout-s', 120) * 1000;
    const local = await runDetection(await new MemoryGraph().load(ds), asOf), engine = aura.detectionEngine({ timeoutMs });
    console.log(`
Detections judged as of ${days ? days + ' days ago' : 'today'}. Neo4j runs each query read-only, limit ${timeoutMs / 1000} s each.`);
    t = performance.now();
    const remote = await runDetection(engine, asOf), total = ms(t);
    for (const [k, r] of Object.entries(engine.report)) console.log(`  ${k.padEnd(17)} ${r.timedOut ? 'TIMED OUT' : r.rows + ' finding(s)'}, ${r.ms} ms`);
    const skipped = Object.entries(engine.report).filter(([, r]) => r.timedOut).map(([k]) => k), keep = a => !skipped.includes(a.typology), cmp = compareAlerts(local.filter(keep), remote.filter(keep));
    console.log(`Neo4j: ${remote.length} alerts. Memory: ${local.filter(keep).length} alerts${skipped.length ? ' (excluding ' + skipped.join(', ') + ')' : ''}. Total Neo4j time ${total}.`);
    if (cmp.same && !skipped.length) console.log('SAME: Neo4j and the in-memory engine raise identical alerts (ids, scores, summaries, evidence).');
    else if (cmp.same) console.log(`SAME for what finished, but ${skipped.join(', ')} did not finish, so those are NOT verified.`);
    else {
      console.log('DIFFERENT:');
      for (const i of cmp.onlyA) console.log('  only in memory:', i);
      for (const i of cmp.onlyB) console.log('  only on Neo4j:', i);
      for (const d of cmp.differing) console.log('  differs:', d.id, d.fields.join(', '));
    }
    if (!cmp.same || skipped.length) process.exitCode = 1;
  }
} finally { await aura.g.close(); }
