// TRACELANE_GRAPH: memory, neo4j or auto. Pure environment logic, no connection is made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMode, placeName } from '../src/mode.mjs';
import { describeTarget } from '../src/neo4j.mjs';

const creds = { NEO4J_URI: 'neo4j+s://x.databases.neo4j.io', NEO4J_USERNAME: 'u', NEO4J_PASSWORD: 'p' };

test('auto follows the credentials; memory ignores them; AML defaults to memory', () => {
  assert.deepEqual([resolveMode({}).graph, resolveMode({}).aml], ['memory', 'memory']);
  assert.deepEqual([resolveMode(creds).graph, resolveMode(creds).aml, resolveMode(creds).requested], ['neo4j', 'memory', 'auto']);
  const m = resolveMode({ ...creds, TRACELANE_GRAPH: 'memory' }); assert.deepEqual([m.graph, m.cfg], ['memory', null]);
});

test('neo4j set explicitly: needs credentials (no quiet fallback) and brings the AML pages with it', () => {
  assert.throws(() => resolveMode({ TRACELANE_GRAPH: 'neo4j' }), /needs NEO4J_URI/);
  const m = resolveMode({ ...creds, TRACELANE_GRAPH: 'neo4j' }); assert.deepEqual([m.graph, m.aml], ['neo4j', 'neo4j']);
  assert.equal(resolveMode({ ...creds, TRACELANE_GRAPH: 'neo4j', TRACELANE_AML_ENGINE: 'memory' }).aml, 'memory');
});

test('AML override: neo4j, the old name aura, and the conflicts that are refused', () => {
  assert.equal(resolveMode({ ...creds, TRACELANE_AML_ENGINE: 'aura' }).aml, 'neo4j');
  assert.equal(resolveMode({ ...creds, TRACELANE_AML_ENGINE: 'neo4j' }).aml, 'neo4j');
  assert.throws(() => resolveMode({ TRACELANE_AML_ENGINE: 'neo4j' }), /graph is set to memory/);
  assert.throws(() => resolveMode({ ...creds, TRACELANE_GRAPH: 'memory', TRACELANE_AML_ENGINE: 'neo4j' }), /graph is set to memory/);
  assert.throws(() => resolveMode({ TRACELANE_GRAPH: 'cloud' }), /not valid/);
  assert.throws(() => resolveMode({ TRACELANE_AML_ENGINE: 'maybe' }), /not valid/);
});

test('a self-hosted address is a valid Neo4j target, named as such, and is not called Aura', () => {
  const local = { ...creds, NEO4J_URI: 'bolt://localhost:7687' }, m = resolveMode(local);
  assert.equal(m.graph, 'neo4j');
  assert.deepEqual(placeName('neo4j', describeTarget(m.cfg)), { short: 'Neo4j (self-hosted)', place: 'self-hosted' });
  assert.deepEqual(placeName('neo4j', describeTarget(resolveMode(creds).cfg)), { short: 'Neo4j Aura', place: 'cloud' });
  assert.deepEqual(placeName('memory', describeTarget(null)), { short: 'In-memory engine', place: 'local' });
});
