import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { client, workspace } from './http.mjs';
import { createIntegration, MockIdentityProvider } from '../integration.mjs';
import { graphVersion, openAuraGraph } from '../graph.mjs';

test('HTTP workspace end to end with real Neo4j, including time cutoffs and recovery', async t => {
  const graph = await openAuraGraph();
  t.after(() => graph.close());
  assert.deepEqual(await graph.query("RETURN 'ready' AS status"), [['ready']], 'AuraDB must be reachable');
  const { base } = await workspace(t, graph, createIntegration({ enabled: true, provider: new MockIdentityProvider() }), { tcp: true });
  const operator = client(base);
  const viewer = client(base);
  const reviewer = client(base);
  assert.match((await operator.http('/')).data, /styles.css/);
  await operator.login('operator');
  for (const [scenario, expected] of [['clean', 'approve'], ['affordability', 'decline'], ['missing', 'needs_information']]) {
    const app = (await operator.submit(scenario)).data;
    assert.equal(app.status, expected, scenario);
  }
  const dealer = (await operator.submit('dealer')).data;
  assert.equal(dealer.status, 'approve');
  assert.ok(dealer.history[0].graph.evidence.paths.some(path => path.kind === 'dealer_context'));
  const chain = (await operator.submit('chain')).data;
  assert.equal(chain.status, 'refer');
  const evidence = chain.history[0].graph.evidence;
  assert.ok(evidence.paths.some(path => path.kind === 'direct_match' && path.edges.length === 4));
  assert.ok(evidence.paths.some(path => path.kind === 'confirmed_chain' && path.edges.length === 4));
  assert.ok(evidence.nodes.some(node => node.id === 'case-confirmed' && node.confirmedAt));
  assert.doesNotMatch(JSON.stringify(evidence), /0100003001|0100003002/);
  assert.equal((await operator.api('/applications/' + chain.id + '/assessments/' + chain.currentAssessment + '/evidence')).status, 200);
  const late = (await operator.submit('late')).data;
  assert.equal(late.status, 'approve');
  assert.ok(late.history[0].graph.evidence.paths.some(path => path.kind === 'direct_match'));
  assert.ok(!late.history[0].graph.evidence.nodes.some(node => node.id === 'case-late'));
  assert.equal((await operator.assess(late, 'replay')).data.recommendation, 'approve');
  assert.equal((await operator.assess(late, 'reassess')).data.recommendation, 'refer');
  const launch = async (who, role) => {
    const { data } = await operator.api('/integration/mock-ticket', { applicationId: chain.id, role });
    const result = await who.launch(data.ticket);
    assert.equal(result.headers.get('location'), '/applications/' + chain.id);
    assert.match((await who.http(result.headers.get('location'))).data, /TraceLane/);
    assert.equal((await who.detail(chain.id)).status, 200);
  };
  await launch(viewer, 'viewer');
  assert.equal((await viewer.review(chain)).status, 403);
  assert.equal((await viewer.detail(dealer.id)).status, 403);
  await launch(reviewer, 'reviewer');
  assert.equal((await reviewer.review(chain)).data.reviewer, 'mock:mock-loan-reviewer');
  assert.equal((await operator.detail(chain.id)).data.history[0].recommendation, 'refer');
  const outage = (await operator.submit('outage')).data;
  assert.equal(outage.status, 'assessment_pending');
  assert.equal((await operator.assess(outage, 'retry')).data.recommendation, 'approve');

  const query = graph.query;
  let interrupted;
  try {
    graph.query = async () => { throw new Error('Disconnected Neo4j driver'); };
    interrupted = (await operator.submit('clean')).data;
  } finally { graph.query = query; }
  assert.equal(interrupted.status, 'assessment_pending');
  assert.equal((await operator.assess(interrupted, 'retry')).data.recommendation, 'approve');

  const policy = (await operator.api('/settings')).data.policy;
  await operator.api('/policies', { ...policy.settings, maxDsr: 0.2 });
  const latest = (await operator.assess(dealer, 'reassess')).data;
  assert.equal(latest.policyVersion, 2);
  assert.equal(latest.recommendation, 'decline');
  assert.equal((await operator.detail(dealer.id)).data.history[1].recommendation, 'approve');
});

test('real Neo4j excludes a verification and a contact record until each becomes available', async t => {
  const graph = await openAuraGraph();
  t.after(() => graph.close());
  await graph.ensureSeed();
  const id = 'verification-test-' + randomUUID();
  const snapshot = { identity: id, dealer: 'outlet-north', mobile: '0100003001' };
  const knownAt = '2025-03-01T00:00:00.000Z';
  const verifiedAt = '2025-03-15T00:00:00.000Z';
  await graph.writeApplication(id, snapshot, knownAt, false);
  await graph.query(`MATCH (:Application {id: $id})-[r:USES_CONTACT]->(:Contact)
    SET r.verifiedAt = $verifiedAt RETURN r.id`, { id, verifiedAt });
  const run = asOf => graph.evaluate({ id, snapshot, knownAt, asOf, version: graphVersion, verified: false });
  const original = await run(knownAt);
  assert.ok(original.edges.some(edge => edge.role === 'applicant_mobile' && edge.verifiedAt === null));
  assert.ok(!original.paths.some(path => path.kind === 'direct_match' || path.kind === 'confirmed_chain'));
  const atVerification = await run(verifiedAt);
  assert.ok(atVerification.paths.some(path => path.kind === 'confirmed_chain'));
  await assert.rejects(() => run('2025-02-15T00:00:00.000Z'), /assessment cutoff/);
});
