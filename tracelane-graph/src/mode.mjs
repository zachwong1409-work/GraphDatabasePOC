// Where the graph lives. One setting, TRACELANE_GRAPH, with three values:
//   memory  the in-memory engine. Local, offline, nothing leaves this process.
//   neo4j   a Neo4j database at NEO4J_URI: Aura (cloud), or a server you run yourself (Docker, on-premises, private cloud).
//   auto    the default: neo4j when NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD are all set, otherwise memory.
// Asking for neo4j without credentials is an error at startup, never a quiet switch to memory.
// The AML pages follow TRACELANE_GRAPH=neo4j when it is set explicitly (they need the AML data loaded with scripts/aml-large.mjs).
// TRACELANE_AML_ENGINE=memory|neo4j overrides that for the AML pages only. The old value "aura" is accepted as neo4j.
import { auraConfig } from './neo4j.mjs';

const ONE_OF = (name, v, ok) => { if (!ok.includes(v)) throw new Error(`${name}=${v} is not valid. Use one of: ${ok.join(', ')}.`); return v; };

export function resolveMode(env = process.env) {
  const asked = ONE_OF('TRACELANE_GRAPH', (env.TRACELANE_GRAPH?.trim().toLowerCase() || 'auto'), ['auto', 'memory', 'neo4j']);
  const amlRaw = env.TRACELANE_AML_ENGINE?.trim().toLowerCase() || null;
  const amlAsked = amlRaw === null ? null : amlRaw === 'aura' ? 'neo4j' : ONE_OF('TRACELANE_AML_ENGINE', amlRaw, ['memory', 'neo4j']);
  const creds = auraConfig(env);
  if (asked === 'neo4j' && !creds) throw new Error('TRACELANE_GRAPH=neo4j needs NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD. Set them, or use TRACELANE_GRAPH=memory.');
  const graph = asked === 'memory' ? 'memory' : creds ? 'neo4j' : 'memory';
  const aml = amlAsked ?? (asked === 'neo4j' ? 'neo4j' : 'memory');
  if (aml === 'neo4j' && graph !== 'neo4j') throw new Error('The AML pages are set to read from Neo4j, but the graph is set to memory. Use TRACELANE_GRAPH=neo4j, or TRACELANE_AML_ENGINE=memory.');
  return { requested: asked, graph, aml, amlRequested: amlAsked, cfg: graph === 'neo4j' ? creds : null };
}

/** Plain-language names for the places the data can come from, given describeTarget(cfg). */
export function placeName(engine, target) {
  if (engine !== 'neo4j') return { short: 'In-memory engine', place: 'local' };
  return target?.kind === 'neo4j-aura' ? { short: 'Neo4j Aura', place: 'cloud' } : { short: 'Neo4j (self-hosted)', place: 'self-hosted' };
}
