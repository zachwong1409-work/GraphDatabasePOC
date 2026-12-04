// The large synthetic dataset and the Aura loader's guards. Nothing here connects to Aura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, alertId } from '../src/aml/detect.mjs';
import { consolidate, buildKeys, groupKeys, involved, C } from '../src/aml/consolidate.mjs';
import { estimate, checkRoom, GROUPING_KEYS, GROUPING_HUBS, AML_LABELS, SCHEMA } from '../src/aml/aura.mjs';

test('scale 1 is the original dataset, and a larger scale multiplies only the ordinary background', () => {
  const a = generate(), b = generate(11, { scale: 1 }), big = generate(11, { scale: 4 });
  assert.deepEqual(a.transfers, b.transfers); assert.deepEqual(a.customers.length, b.customers.length);
  assert.ok(big.customers.length > 3 * a.customers.length && big.transfers.length > 3 * a.transfers.length);
  assert.equal(generate(11, { scale: 4 }).transfers.length, big.transfers.length, 'deterministic');
});

const ds = generate(11, { scale: 6 }), mem = await new MemoryGraph().load(ds), alerts = await runDetection(mem, ds.asOf), ctx = mem.consolidationContext(ds.asOf);

test('at scale, every planted pattern is still found, with no look-alike flagged and nothing unexplained', () => {
  const ids = new Set(alerts.map(a => a.id)), idOf = t => alertId(t.typology, t.key);
  assert.deepEqual(ds.truth.filter(t => !t.decoy && !ids.has(idOf(t))).map(t => t.note), []);
  assert.deepEqual(ds.truth.filter(t => t.decoy && ids.has(idOf(t))).map(t => t.note), []);
  const known = new Set(ds.truth.map(idOf)); assert.deepEqual([...ids].filter(i => !known.has(i)), []);
});

test('hub traps: a branch phone on nine customers and a payroll company link nothing, and the phone is reported as set aside', () => {
  const ring = alerts.find(a => a.typology === 'id_ring' && a.key === 'phone:0129990000');
  assert.equal(ring.count, 9);
  const r = consolidate(mem.rawAlerts(), ctx), caseOf = id => r.cases.find(c => c.alerts.includes(id));
  assert.equal(caseOf(ring.id), undefined, 'the ring alert stands alone');
  const [s1, s2] = alerts.filter(a => a.typology === 'structuring' && /^AL-structuring-AC-/.test(a.id)).filter(a => ds.truth.some(t => t.note === '8 deposits in 6 days' || t.note === '6 deposits in 3 days' ? alertId(t.typology, t.key) === a.id : false));
  assert.ok(s1 && s2 && caseOf(s1.id) === undefined && caseOf(s2.id) === undefined, 'two structuring subjects on that phone are not merged through it');
  assert.ok(r.hubs.some(h => h.text.includes('0000') && h.alerts >= 2), 'the dropped phone is listed');
  assert.equal(r.cases.length, 3, 'the same three real cases as the small dataset');
});

test('the two-step grouping (keys, then groups) is the same function as consolidate', () => {
  const a = consolidate(mem.rawAlerts(), ctx), b = groupKeys(mem.rawAlerts(), buildKeys(mem.rawAlerts(), ctx));
  assert.deepEqual(a, b);
});

test('involved(): a big ring involves no customers, an ordinary alert involves its customers and the owners of its subject accounts', () => {
  const ring = alerts.find(a => a.key === 'phone:0129990000'), small = alerts.find(a => a.typology === 'id_ring' && a.count === 5);
  assert.deepEqual(involved(ring, ctx).customers, []);
  assert.equal(involved(small, ctx).customers.length, 5);
  const st = alerts.find(a => a.typology === 'structuring'); assert.deepEqual(involved(st, ctx).customers, [ctx.ownerOf(st.key)]);
});

test('loader guards: the estimate matches the data, the room check counts what is already in Aura, and AML labels are kept apart from loan labels', () => {
  const small = generate(), e = estimate(small);
  assert.equal(e.nodes.customers, small.customers.length); assert.equal(e.relationships.sent, small.transfers.length);
  assert.equal(e.totalNodes, e.nodes.customers + e.nodes.accounts + e.nodes.identifiers + e.nodes.listed);
  assert.equal(e.nodes.identifiers, new Set(small.identifiers.map(i => i.id)).size, 'identifiers shared by several customers are one node');
  const roomy = checkRoom(e, { otherNodes: 25341, otherRelationships: 34300 }); assert.equal(roomy.ok, true);
  const tight = checkRoom(e, { otherNodes: 119000, otherRelationships: 34300 }); assert.equal(tight.ok, false, '60% of 200,000 nodes is exceeded');
  assert.ok(AML_LABELS.every(l => l.startsWith('Aml')));
  for (const loan of ['LoanApp', 'Phone', 'Device', 'BankAccount', 'Address', 'Employer', 'Dealership']) assert.ok(!AML_LABELS.includes(loan));
  assert.ok(SCHEMA.every(s => !/LoanApp|BankAccount/.test(s)));
});

test('the grouping Cypher uses only parameters we supply, only AML labels, and writes nothing', () => {
  for (const q of [GROUPING_KEYS, GROUPING_HUBS]) {
    for (const [, p] of q.matchAll(/\$(\w+)/g)) assert.ok(['asOf', 'hubUsers'].includes(p), p);
    assert.ok(!/\b(CREATE|MERGE|DELETE|SET|REMOVE)\b/.test(q), 'read-only');
    assert.ok(!/:(LoanApp|Phone|Device|BankAccount|Address|Employer|Dealership)\b/.test(q));
  }
  assert.equal(C.hubUsers, 6);
});
