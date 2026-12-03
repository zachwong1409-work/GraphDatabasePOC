import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { runAnalysis, assess, sweep } from '../src/analysis.mjs';
import { ruleCheck, REVIEW_AT } from '../src/decision.mjs';

const ds = generate();
const graph = await new MemoryGraph().load(ds);
const out = await runAnalysis(graph, ds);
const byId = new Map(ds.apps.map(a => [a.id, a]));

test('dataset is deterministic', () => assert.deepEqual(generate().apps.slice(0, 50), ds.apps.slice(0, 50)));

test('graph rediscovers every planted ring without being told about them', () => {
  assert.equal(out.rings.length, ds.rings.length);
  for (const planted of ds.rings) {
    const hit = r => planted.members.filter(m => r.members.includes(m)).length;
    const found = out.rings.reduce((best, r) => hit(r) > hit(best) ? r : best);
    assert.ok(hit(found) >= planted.members.length * 0.9, planted.id + ' recovered only ' + hit(found) + '/' + planted.members.length);
    assert.ok(found.size <= planted.members.length + 2, planted.id + ' absorbed unrelated applicants');
  }
});

test('no legitimate application that passed credit policy is referred at submission time', () => {
  const pit = new Map(out.rows.map(r => [r.id, r.pit]));
  const bad = ds.apps.filter(a => !a.isFraud && ruleCheck(a).decision === 'approve' && pit.get(a.id) >= REVIEW_AT);
  assert.equal(bad.length, 0, bad.map(a => a.id).join());
});

test('relatives of a confirmed fraudster (address link only) are not referred', async () => {
  const relatives = ds.apps.filter(a => a.segment === 'household_of_fraud');
  assert.ok(relatives.length > 0);
  for (const a of relatives) assert.ok((await assess(graph, a, ds.asOf)).graph.score < REVIEW_AT, a.id);
});

test('backtest: graph catches ring fraud that passed credit policy, never uses ground truth', () => {
  const b = out.backtest;
  assert.ok(b.caughtByGraph >= 20, 'caught ' + b.caughtByGraph);
  assert.equal(b.falseReferrals, 0);
  assert.ok(b.missedLoneFraud > 0, 'lone fraudsters must remain visible as a limitation');
});

test('threshold sweep matches the backtest at the current threshold and is monotonic', async () => {
  const sw = sweep(ds, await graph.pitScores()), at = sw.points.find(p => p.t === REVIEW_AT), b = out.backtest;
  assert.equal(at.caught, b.caughtByGraph);
  assert.equal(at.falseReferrals, b.falseReferrals);
  assert.equal(at.exposureCaught, b.exposureCaught);
  for (let i = 1; i < sw.points.length; i++) {
    assert.ok(sw.points[i].referrals <= sw.points[i - 1].referrals, 'raising the threshold cannot add referrals');
    assert.ok(sw.points[i].caught <= sw.points[i - 1].caught);
  }
});

test('point-in-time: nothing confirmed after submission leaks into the score', async () => {
  for (const r of ds.rings) {
    const first = byId.get(r.members[0]);
    const s = await assess(graph, first, first.submittedAt);
    assert.equal(s.signals.fraud.length, 0);
    assert.equal(s.signals.cluster.size, 1);
  }
});

test('live applicant reusing a confirmed fraudster’s device is referred even though credit policy approves', async () => {
  const g = await new MemoryGraph().load(ds);
  const { value } = ds.showcase.direct;
  const e = ds.apps.find(a => a.device.value === value).device;
  const live = { ...ds.apps[0], id: 'LIVE-T', name: 'Test', submittedAt: new Date().toISOString(), device: e, fraud: false, fraudConfirmedAt: null, income: 7000, commitments: 300 };
  await g.addLive(live);
  const r = await assess(g, live, live.submittedAt);
  assert.equal(r.rules.decision, 'approve');
  assert.equal(r.decision.decision, 'refer');
  assert.equal(r.nearestFraudHops, 1);
});
