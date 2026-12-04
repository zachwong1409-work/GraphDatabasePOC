// The seven detections as Neo4j will run them: query derivation, parameters, and the comparison harness. Nothing here connects to Aura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, P } from '../src/aml/detect.mjs';
import { toAml, AML_DETECTIONS, AML_HIGH_RISK, compareAlerts } from '../src/aml/aura.mjs';
import * as Q from '../src/aml/cypher.mjs';

const ds = generate(), mem = await new MemoryGraph().load(ds), alerts = await runDetection(mem, ds.asOf);

test('detection Cypher for Aura is derived from the reference queries, uses Aml names only, is read-only and has every parameter', () => {
  assert.deepEqual(Object.keys(AML_DETECTIONS), Object.keys(Q.DETECTIONS));
  assert.equal(toAml("MATCH (a:Account)-[t:SENT]->(b:Customer) WHERE a.kind = 'x'"), "MATCH (a:AmlAccount)-[t:AML_SENT]->(b:AmlCustomer) WHERE a.kind = 'x'");
  const supplied = new Set([...Object.keys(P), 'asOf', 'ids']), writes = new RegExp('\\b(' + ['CRE' + 'ATE', 'MER' + 'GE', 'DEL' + 'ETE', 'SET', 'REM' + 'OVE', 'DET' + 'ACH'].join('|') + ')\\b');
  for (const [k, q] of [...Object.entries(AML_DETECTIONS), ['highRisk', AML_HIGH_RISK]]) {
    assert.ok(!/:(Customer|Account|Listed|Identifier|SENT|HOLDS|HAS_IDENTIFIER|OWNS)\b/.test(q), `${k} still has an old name`);
    assert.ok(/:Aml\w+|:AML_\w+/.test(q), k);
    assert.ok(!writes.test(q), `${k} must be read-only`);
    for (const [, p] of q.matchAll(/\$(\w+)/g)) assert.ok(supplied.has(p), `${k} uses $${p}`);
  }
});

test('compareAlerts reports missing, extra and differing alerts, and ignores float noise below a cent', () => {
  const a = [{ id: 'A', typology: 'x', score: 80, total: 1000.001, transfers: ['t2', 't1'], accounts: [], customers: [], evidence: null }, { id: 'B', typology: 'x', score: 70 }];
  const b = [{ id: 'A', typology: 'x', score: 80, total: 1000.0, transfers: ['t1', 't2'], accounts: [], customers: [], evidence: null }, { id: 'C', typology: 'x', score: 60 }];
  const r = compareAlerts(a, b);
  assert.deepEqual([r.same, r.onlyA, r.onlyB, r.differing], [false, ['B'], ['C'], []]);
  assert.equal(compareAlerts(a.slice(0, 1), b.slice(0, 1)).same, true);
  assert.deepEqual(compareAlerts([{ id: 'A', score: 80, summary: 'x' }], [{ id: 'A', score: 81, summary: 'x' }]).differing, [{ id: 'A', fields: ['score'] }]);
});

test('an engine returning the same raw findings through the engine contract gives identical alerts, so the harness is sound', async () => {
  const raw = await mem.detections(ds.asOf), engine = { async detections() { return structuredClone(raw); }, highRisk: ids => mem.highRisk(ids), async upsertAlerts() {} };
  assert.equal(compareAlerts(alerts, await runDetection(engine, ds.asOf)).same, true);
});
