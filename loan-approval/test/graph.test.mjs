import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Neo4jEvidence, openAuraGraph, summarizeEvidence } from '../graph.mjs';

test('Neo4j adapter sends only masked contact values, roles, provenance and verification time', async () => {
  const captured = [];
  const graph = new Neo4jEvidence({
    database: 'loan-demo',
    driver: { executeQuery: async (statement, parameters, config) => {
      captured.push({ statement, parameters, config });
      return { records: [] };
    } }
  });
  const app = { identity: 'test-identity', dealer: 'outlet-north', mobile: '0100003333', office: '0300004444', referee: '0100005555' };
  const knownAt = '2025-03-01T00:00:00.000Z';
  await graph.writeApplication('demo', app, knownAt, true);
  await graph.writeApplication('manual', app, knownAt, false);
  assert.deepEqual(captured[0].config, { database: 'loan-demo' });
  assert.match(captured[0].statement, /MERGE \(a:Application \{id: \$id\}\)/);
  assert.doesNotMatch(JSON.stringify(captured[0].parameters), /0100003333|0300004444|0100005555/);
  const first = captured[0].parameters.contacts;
  assert.deepEqual(first.map(item => item.verifiedAt), [knownAt, null, null]);
  assert.deepEqual(first.map(item => item.role), ['applicant_mobile', 'dealer_office', 'referee']);
  assert.deepEqual(first.map(item => item.masked), ['•••• 3333', '•••• 4444', '•••• 5555']);
  for (const contact of first) {
    assert.equal(contact.knownAt, knownAt);
    assert.ok(contact.source);
  }
  assert.equal(captured[1].parameters.contacts[0].verifiedAt, null);
  assert.equal(captured[1].parameters.contacts[0].contactId, first[0].contactId);
});

test('graph service rejects Neo4j errors and caps evidence without returning a partial decision', async () => {
  const graph = new Neo4jEvidence({ driver: { executeQuery: async () => { throw new Error('Cypher error'); } } });
  await assert.rejects(() => graph.query('RETURN 1'), /Cypher error/);
  assert.throws(() => summarizeEvidence(Array(201)), /reviewable limit/);
  const app = { id: 'a', type: 'Application' };
  const contact = { id: 'b', type: 'Contact' };
  const relation = { id: 'c', from: app.id, to: contact.id };
  const result = summarizeEvidence([['context', [app, contact], [relation]], ['direct_match', [app, contact], [relation]]]);
  assert.equal(result.nodes.length, 2);
  assert.equal(result.edges.length, 1);
  assert.deepEqual(result.paths.map(path => path.edges), [['c'], ['c']]);
});

test('native driver records are decoded in Cypher field order and the driver closes', async () => {
  let closed = false;
  const graph = new Neo4jEvidence({ driver: {
    executeQuery: async () => ({ records: [{ *values() { yield 'first'; yield 'second'; } }] }),
    close: async () => { closed = true; }
  } });
  assert.deepEqual(await graph.query("RETURN 'first', 'second'"), [['first', 'second']]);
  await graph.close();
  assert.equal(closed, true);
});

test('AuraDB configuration requires instance credentials and a verified TLS Neo4j URI', async () => {
  const credentials = { NEO4J_USERNAME: 'neo4j', NEO4J_PASSWORD: 'synthetic-test-password' };
  await assert.rejects(() => openAuraGraph({}), /Set NEO4J_URI/);
  for (const uri of ['http://127.0.0.1:7474', 'neo4j://abc.databases.neo4j.io',
    'neo4j+s://abc.databases.neo4j.io.invalid', 'neo4j+s://fake:secret@abc.databases.neo4j.io']) {
    await assert.rejects(() => openAuraGraph({ ...credentials, NEO4J_URI: uri }), /Use the AuraDB/);
  }
});
