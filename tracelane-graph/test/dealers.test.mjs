import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { runAnalysis } from '../src/analysis.mjs';
import { REVIEW_AT } from '../src/decision.mjs';
import { analyseDealers, binomTail } from '../src/dealers.mjs';

const ds = generate(), graph = await new MemoryGraph().load(ds);
await runAnalysis(graph, ds, {});
const pit = new Map((await graph.pitScores()).map(r => [r.id, r.pit])), res = analyseDealers(ds, pit, REVIEW_AT);

test('binomial tail matches known values', () => {
  assert.ok(Math.abs(binomTail(10, 3, 0.5) - 0.9453125) < 1e-9);
  assert.equal(binomTail(10, 0, 0.3), 1);
  assert.ok(binomTail(300, 11, 0.015) < 0.02 && binomTail(300, 11, 0.015) > 0.001);
});

test('only dealers with unusual concentration are flagged, and flagged ones really served planted rings', () => {
  const flagged = res.rows.filter(r => r.level !== 'normal');
  assert.ok(flagged.length >= 1);
  assert.equal(res.check.flaggedOthers, 0, 'no ordinary dealer should be flagged');
  assert.ok(res.check.flaggedServingRings >= 1);
});

test('misses stay visible: dealers serving rings that are not flagged are listed, not hidden', () => {
  assert.ok(res.check.servingRings > res.check.flaggedServingRings);
  assert.equal(res.check.missed.length, res.check.servingRings - res.check.flaggedServingRings);
});

test('a small sample is never flagged on fraud rate alone', () => {
  const tiny = { ...ds, apps: ds.apps.filter(a => a.dealer.id !== ds.dealers[0].id || a.fraud).slice(0, 500) };
  const r = analyseDealers({ ...tiny, dealers: ds.dealers }, null, REVIEW_AT);
  for (const d of r.rows) if (d.apps < 5) assert.equal(d.level, 'normal');
});

test('without graph scores the referral signal is unavailable, not zero', () => {
  const r = analyseDealers(ds, null, REVIEW_AT);
  assert.ok(r.rows.every(d => d.referred === null && !d.signals.some(s => s.key === 'referral_share')));
});

test('every score is the sum of its stated signals', () => {
  for (const d of res.rows) assert.equal(d.score, d.signals.reduce((s, x) => s + x.points, 0));
});
