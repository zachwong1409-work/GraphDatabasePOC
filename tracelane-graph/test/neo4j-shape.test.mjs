import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shapePath } from '../src/neo4j.mjs';
test('Neo4j path rows (two relationships per hop) become one relationship per application hop', () => {
  const nodes = [{ id: 'A' }, { id: 'phone:1' }, { id: 'B' }, { id: 'device:2' }, { id: 'C', fraud: true }];
  const p = shapePath(nodes, ['USES_PHONE', 'USES_PHONE', 'USES_DEVICE', 'USES_DEVICE']);
  assert.deepEqual(p.rels, [{ type: 'USES_PHONE', from: 'A', via: 'phone:1', to: 'B' }, { type: 'USES_DEVICE', from: 'B', via: 'device:2', to: 'C' }]);
  assert.equal(p.nodes[4].fraud, true);
});
