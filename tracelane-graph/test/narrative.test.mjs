import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { assess } from '../src/analysis.mjs';
import { factsFor, narrate, groundingCheck, suggestedChecks } from '../src/narrative.mjs';

const ds = generate(), graph = await new MemoryGraph().load(ds);
const today = async a => { const r = await assess(graph, a, ds.asOf); return { score: r.graph.score, parts: r.graph.parts, rules: r.rules, decision: r.decision, story: r.story, asOf: r.asOf, reviewAt: 55,
  cluster: { size: r.signals.cluster.size, confirmedOthers: r.signals.cluster.confirmed }, fraudPaths: r.signals.fraud.slice(0, 5).map(f => ({ id: f.id, name: f.name, hops: f.hops, weak: f.weak, path: f.path })) }; };
const ringApp = ds.apps.find(a => a.ring && !a.fraud && a.amount > 0), clean = ds.apps.find(a => a.segment === 'background');
const declined = ds.apps.find(a => a.segment === 'background' && a.commitments > a.income * 0.5);

test('a referred case gets a grounded note, checks tied to the link type, and a letter with no fraud language', async () => {
  const f = factsFor(ringApp, await today(ringApp)), out = await narrate(f);
  assert.equal(out.provider, 'template'); assert.equal(out.grounding.ok, true, out.grounding.unsupported.join());
  assert.match(out.internalNote, new RegExp(ringApp.id));
  assert.ok(out.checks.length > 0 && out.findings.length > 2);
  assert.doesNotMatch(out.applicantLetter, /fraud|ring|network|linked|graph|score|suspicio/i, 'the applicant must not be told why');
  assert.match(out.applicantLetter, /additional verification/);
});

test('a declined case lists policy reasons only', async () => {
  const f = factsFor(declined, await today(declined)), out = await narrate(f);
  assert.equal(f.ruleDecision, 'decline');
  assert.match(out.applicantLetter, /unable to approve/); assert.doesNotMatch(out.applicantLetter, /fraud|graph|score/i);
  assert.deepEqual(suggestedChecks(f), ['Declined by credit policy. The graph is not needed.']);
});

test('a clean approval gets a clean note', async () => {
  const out = await narrate(factsFor(clean, await today(clean)));
  assert.match(out.applicantLetter, /passed our initial review/);
});

test('model text is accepted only if grounded; invented ids or numbers fall back to the template', async () => {
  const f = factsFor(ringApp, await today(ringApp));
  const good = await narrate(f, { generate: async () => `Case ${f.id} scored ${f.score}; recommendation is ${f.recommended}. Please verify the applicant before release.` });
  assert.equal(good.provider, 'model');
  const bad = await narrate(f, { generate: async () => `Case ${f.id} is linked to APP-99999 and has 12345 prior defaults of MYR 777,777.` });
  assert.match(bad.provider, /rejected/); assert.match(bad.internalNote, new RegExp(f.id)); assert.ok(!bad.internalNote.includes('99999'));
  assert.ok(bad.grounding.unsupported.includes('APP-99999'));
  const down = await narrate(f, { generate: async () => { throw new Error('offline'); } });
  assert.match(down.provider, /unavailable/);
});

test('grounding check ignores formatting of amounts', () => {
  const f = { id: 'APP-00001', amount: 90928, score: 100, reviewAt: 55, parts: [] };
  assert.equal(groundingCheck('MYR 90,928 for APP-00001, score 100, threshold 55', f).ok, true);
  assert.equal(groundingCheck('MYR 91,000', f).ok, false);
});
