import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { client, workspace } from './http.mjs';
import { createIntegration, MockIdentityProvider } from '../integration.mjs';
import { lateDate } from '../fixtures.mjs';
import { Workflow } from '../workflow.mjs';

function fakeGraph() {
  return {
    calls: [],
    online: true,
    async evaluate(input) {
      this.calls.push(input);
      if (!this.online || input.mode === 'simulate_outage') throw new Error('Unavailable');
      const paths = [];
      if (input.snapshot.mobile === '0100003001' || input.snapshot.mobile === '0100004001') {
        paths.push({ kind: 'direct_match' });
      }
      if (input.snapshot.mobile === '0100003001' ||
          (input.snapshot.mobile === '0100004001' && input.asOf >= lateDate)) paths.push({ kind: 'confirmed_chain' });
      if (input.snapshot.office) paths.push({ kind: 'dealer_context' });
      return { nodes: [], edges: [], paths };
    }
  };
}

test('standalone entry and baseline scenario outcomes, with the adapter disabled', async t => {
  const graph = fakeGraph();
  const { base } = await workspace(t, graph);
  const operator = client(base);
  assert.match((await operator.http('/')).data, /TraceLane/);
  assert.equal((await operator.launch('no-integration')).status, 404);
  assert.equal((await operator.api('/applications')).status, 401);
  assert.equal((await operator.http('/applications/new')).status, 200);
  assert.equal((await operator.api('/login', { username: 'A1', password: 'wrong' })).status, 401);
  assert.equal((await operator.api('/login', { username: 'constructor', password: 'wrong' })).status, 401);
  assert.equal((await operator.login('operator')).status, 200);
  assert.equal((await operator.api('/session')).data.principal.username, 'A1');
  assert.equal((await operator.api('/session')).data.mock, false);
  assert.equal((await operator.api('/integration/mock-ticket', { role: 'reviewer' })).status, 404);
  const expected = {
    clean: 'approve', affordability: 'decline', dealer: 'approve', chain: 'refer',
    late: 'approve', missing: 'needs_information', outage: 'assessment_pending'
  };
  for (const [scenario, outcome] of Object.entries(expected)) {
    const { status, data } = await operator.submit(scenario);
    assert.equal(status, 201);
    assert.equal(data.status, outcome, scenario);
    const result = data.history[0];
    assert.equal(result.policyVersion, 1);
    assert.equal(result.graphVersion, 'graph-v1');
    if (scenario === 'chain') {
      assert.equal(result.credit.recommendation, 'eligible');
      assert.equal(result.graph.checks[0].matches, 1);
      assert.equal(result.graph.checks[1].matches, 1);
      assert.equal(result.snapshot.mobile, '•••• 3001');
      assert.doesNotMatch(JSON.stringify(data), /0100003001/);
    }
    if (scenario === 'dealer') assert.equal(result.graph.checks[2].matches, 1);
    if (scenario === 'missing') assert.deepEqual(result.credit.checks[0].inputs.missing, ['income', 'term']);
    if (scenario === 'affordability') {
      assert.equal(result.credit.checks.find(check => check.id === 'affordability').passed, false);
      assert.equal(result.graph.status, 'skipped');
    }
  }
  assert.equal(graph.calls.length, 5);
});

test('replay pins the original evidence cutoff and publishing preserves policy history', async t => {
  const { base } = await workspace(t, fakeGraph());
  const operator = client(base);
  await operator.login('operator');
  const late = (await operator.submit('late')).data;
  const original = late.history[0];
  const current = (await operator.api('/settings')).data.policy;
  assert.equal((await operator.api('/policies', { ...current.settings, currency: 'USD' })).status, 409);
  const published = await operator.api('/policies', { ...current.settings, maxDsr: 0.2 });
  assert.equal(published.status, 201);
  assert.equal(published.data.version, 2);
  const replay = (await operator.assess(late, 'replay')).data;
  assert.equal(replay.recommendation, 'approve');
  assert.equal(replay.policyVersion, original.policyVersion);
  assert.equal(replay.asOf, original.asOf);
  assert.equal(replay.graph.checks[0].matches, 1);
  assert.equal(replay.graph.checks[1].matches, 0);
  assert.equal((await operator.detail(late.id)).data.currentAssessment, original.id);
  const newAssessment = (await operator.assess(late, 'reassess')).data;
  assert.equal(newAssessment.policyVersion, 2);
  assert.equal(newAssessment.recommendation, 'decline');
  const detail = (await operator.detail(late.id)).data;
  assert.equal(detail.history.length, 3);
  assert.deepEqual(detail.history.find(item => item.id === original.id), original);
  assert.equal((await operator.submit('clean')).data.status, 'decline');
});

test('graph outage fails closed and concurrent repeated requests reuse one assessment', async t => {
  const graph = fakeGraph();
  graph.online = false;
  const { base } = await workspace(t, graph);
  const operator = client(base);
  await operator.login('operator');
  const requestKey = randomUUID();
  const results = await Promise.all([operator.submit('clean', requestKey), operator.submit('clean', requestKey)]);
  const app = results[0].data;
  assert.equal(app.status, 'assessment_pending');
  assert.equal(app.history[0].graph.status, 'unavailable');
  assert.equal(results[1].data.currentAssessment, app.currentAssessment);
  assert.equal(graph.calls.length, 1);
  assert.equal((await operator.submit('dealer', requestKey)).status, 409);
  const { policy } = (await operator.api('/settings')).data;
  await operator.api('/policies', { ...policy.settings, maxDsr: 0.01 });
  graph.online = true;
  const retryKey = randomUUID();
  const outcomes = await Promise.all([
    operator.assess(app, 'retry', app.currentAssessment, retryKey),
    operator.assess(app, 'retry', app.currentAssessment, retryKey)
  ]);
  assert.equal(outcomes[0].data.recommendation, 'approve');
  assert.equal(outcomes[0].data.policyVersion, 1);
  assert.equal(outcomes[0].data.asOf, app.history[0].asOf);
  assert.equal(outcomes[1].data.id, outcomes[0].data.id);
  assert.equal(graph.calls.length, 2);
  assert.equal((await operator.assess(app, 'retry')).status, 409);
  assert.equal((await operator.detail(app.id)).data.history.length, 2);
});

test('mock launch verifies staff, enforces application scope and audits only the verified reviewer', async t => {
  const provider = new MockIdentityProvider();
  const { base } = await workspace(t, fakeGraph(), createIntegration({ enabled: true, provider }));
  const operator = client(base);
  const viewer = client(base);
  const reviewer = client(base);
  await operator.login('operator');
  const app = (await operator.submit('chain')).data;
  const other = (await operator.submit('clean')).data;
  assert.equal((await viewer.launch('unverified')).status, 401);
  const launch = async (who, role) => {
    const issued = await operator.api('/integration/mock-ticket', { applicationId: app.id, role });
    assert.equal(issued.status, 201);
    const result = await who.launch(issued.data.ticket);
    assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), '/applications/' + app.id);
    assert.match((await who.http(result.headers.get('location'))).data, /TraceLane/);
    assert.equal((await who.launch(issued.data.ticket)).status, 401);
  };
  await launch(viewer, 'viewer');
  assert.equal((await viewer.detail(app.id)).status, 200);
  assert.equal((await viewer.detail(other.id)).status, 403);
  assert.equal((await viewer.api('/applications/' + other.id + '/assessments/' + other.currentAssessment + '/evidence')).status, 403);
  assert.deepEqual((await viewer.api('/applications')).data.map(item => item.id), [app.id]);
  assert.equal((await viewer.review(app)).status, 403);
  assert.equal((await operator.review(app)).status, 403);
  assert.equal((await operator.assess(app, 'reassess')).status, 409);
  await launch(reviewer, 'reviewer');
  assert.equal((await reviewer.review(other)).status, 403);
  assert.equal((await reviewer.submit('clean')).status, 403);
  assert.equal((await reviewer.review(app, { reason: '' })).status, 400);
  const resolution = await reviewer.review(app, { reviewer: 'spoofed-name' });
  assert.equal(resolution.status, 201);
  assert.equal(resolution.data.reviewer, 'mock:mock-loan-reviewer');
  assert.equal((await reviewer.review(app)).status, 201);
  assert.equal((await reviewer.review(app, { decision: 'approve' })).status, 409);
  const decided = (await reviewer.detail(app.id)).data;
  assert.equal(decided.status, 'decline');
  assert.equal(decided.history[0].recommendation, 'refer');
  assert.equal(decided.history[0].review.reason, 'Confirmed synthetic evidence');
  assert.deepEqual((await reviewer.api('/reviews')).data, []);
  const reassessed = await operator.assess(app, 'reassess');
  assert.equal(reassessed.status, 200);
  assert.deepEqual((await operator.detail(app.id)).data.history[1], decided.history[0]);
});

test('standalone authorized reviewer resolves a case without enabling integration', async t => {
  const { base } = await workspace(t, fakeGraph());
  const operator = client(base);
  const reviewer = client(base);
  await operator.login('operator');
  await reviewer.login('reviewer');
  const app = (await operator.submit('chain')).data;
  assert.equal((await reviewer.api('/reviews')).data[0].id, app.id);
  assert.equal((await reviewer.review(app, { decision: 'approve' })).data.reviewer, 'standalone:demo-reviewer');
  assert.equal((await operator.detail(app.id)).data.status, 'approve');
});

test('SQLite retains policy, masked snapshots and idempotency through a restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'loan-check-'));
  const file = join(directory, 'audit.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
    rmdirSync(directory);
  });
  const graph = fakeGraph();
  const actor = 'standalone:demo-operator';
  const key = randomUUID();
  let original;
  const first = new Workflow(file, graph);
  try {
    original = await first.submit(actor, key, { scenario: 'clean' });
    first.publish(actor, { ...first.policy().settings, minIncome: 7000 });
  } finally { first.db.close(); }
  const reopened = new Workflow(file, graph);
  try {
    const restored = await reopened.submit(actor, key, { scenario: 'clean' });
    assert.deepEqual(restored, original);
    assert.equal(restored.snapshot.mobile, '•••• 1001');
    assert.equal(reopened.policy().version, 2);
    assert.equal(graph.calls.length, 1);
  } finally { reopened.db.close(); }
});
