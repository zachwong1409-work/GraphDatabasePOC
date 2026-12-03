import { openAuraGraph } from './graph.mjs';

let graph;
try {
  graph = await openAuraGraph();
  const [[status]] = await graph.query("RETURN 'ready' AS status");
  if (status !== 'ready') throw new Error('Unexpected result from the Cypher connectivity check.');
  console.log('Connected to AuraDB. Cypher connectivity check passed.');
} catch (error) {
  console.error('AuraDB check failed: ' + error.message);
  process.exitCode = 1;
} finally {
  await graph?.close();
}
