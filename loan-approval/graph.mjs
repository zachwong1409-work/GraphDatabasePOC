import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fraudCases, outlets, priorApps, priorDate } from './fixtures.mjs';

const load = name => readFileSync(new URL('./graph/' + name + '.cypher', import.meta.url), 'utf8');
const schema = load('schema').split(';').map(text => text.trim()).filter(Boolean);
const appQuery = load('application');
const caseQuery = load('case');
const queries = { 'graph-v1': load('evidence-v1') };
export const graphVersion = 'graph-v1';
export const mask = value => '•••• ' + value.slice(-4);

export class Neo4jEvidence {
  constructor({ driver, database = 'neo4j', key = 'synthetic-contact-v1' }) {
    this.driver = driver;
    this.database = database;
    this.key = key;
  }

  async query(statement, parameters = {}) {
    const result = await this.driver.executeQuery(statement, parameters, { database: this.database });
    return result.records.map(record => Array.from(record.values()));
  }

  close() { return this.driver.close(); }

  contact(value) {
    return {
      contactId: 'contact-' + createHmac('sha256', this.key).update(value).digest('hex'),
      masked: mask(value)
    };
  }

  async writeApplication(id, snapshot, knownAt, verified) {
    const source = verified ? 'Synthetic intake fixture' : 'Standalone application intake';
    const contacts = [
      ['mobile', 'applicant_mobile'], ['office', 'dealer_office'], ['referee', 'referee']
    ].filter(([field]) => snapshot[field]).map(([field, role]) => ({
      ...this.contact(snapshot[field]), id: id + ':' + role, role, knownAt,
      source: verified && field === 'mobile' ? 'Synthetic mobile verification' : source,
      verifiedAt: verified && field === 'mobile' ? knownAt : null
    }));
    await this.query(appQuery, {
      id, label: 'Application ' + (id.startsWith('LA-') ? id.slice(0, 11) : id),
      identity: 'identity:' + snapshot.identity, identityLabel: 'Identity ' + snapshot.identity,
      dealer: 'dealer:' + snapshot.dealer, dealerLabel: outlets[snapshot.dealer], knownAt, source, contacts
    });
  }

  ensureSeed() {
    this.initialization ??= this.seed().catch(error => {
      this.initialization = null;
      throw error;
    });
    return this.initialization;
  }

  async seed() {
    for (const statement of schema) await this.query(statement);
    for (const app of priorApps) await this.writeApplication(app.id, app, priorDate, true);
    for (const item of fraudCases) {
      const { contact, ...facts } = item;
      await this.query(caseQuery, {
        ...facts, ...this.contact(contact), knownAt: priorDate,
        source: 'Synthetic investigation intake', confirmationSource: 'Synthetic fraud case confirmation'
      });
    }
  }

  async evaluate({ id, snapshot, knownAt, asOf, version, verified, mode }) {
    if (mode === 'simulate_outage') throw new Error('Synthetic Neo4j outage');
    await this.ensureSeed();
    await this.writeApplication(id, snapshot, knownAt, verified);
    const evidence = summarizeEvidence(await this.query(queries[version], { id, asOf }));
    if (!evidence.edges.some(edge => edge.from === id && edge.type === 'APPLICANT')) {
      throw new Error('Neo4j did not return the application identity at the assessment cutoff');
    }
    return evidence;
  }
}

export async function openAuraGraph(env = process.env) {
  const uri = env.NEO4J_URI?.trim();
  const username = env.NEO4J_USERNAME?.trim();
  const password = env.NEO4J_PASSWORD;
  if (!uri || !username || !password) {
    throw new Error('Set NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD from your AuraDB instance credentials.');
  }
  let endpoint;
  try { endpoint = new URL(uri); }
  catch { throw new Error('Use the Neo4j AuraDB connection URI from the Aura Console.'); }
  if (endpoint.protocol !== 'neo4j+s:' || !endpoint.hostname.endsWith('.databases.neo4j.io') ||
      endpoint.username || endpoint.password) {
    throw new Error('Use the AuraDB neo4j+s:// connection URI and supply credentials separately.');
  }
  const { default: neo4j } = await import('neo4j-driver');
  const driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
    connectionTimeout: 5_000,
    connectionAcquisitionTimeout: 8_000,
    maxTransactionRetryTime: 3_000,
    maxConnectionPoolSize: 10
  });
  return new Neo4jEvidence({ driver, database: env.NEO4J_DATABASE?.trim() || 'neo4j', key: env.CONTACT_HASH_KEY });
}

export function summarizeEvidence(rows) {
  if (rows.length > 200) throw new Error('Evidence exceeded the reviewable limit');
  const nodes = new Map();
  const edges = new Map();
  const paths = [];
  for (const [kind, pathNodes, pathEdges] of rows) {
    for (const node of pathNodes) nodes.set(node.id, node);
    for (const edge of pathEdges) edges.set(edge.id, edge);
    paths.push({ kind, nodes: pathNodes.map(node => node.id), edges: pathEdges.map(edge => edge.id) });
  }
  return {
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()].sort((a, b) => a.id.localeCompare(b.id)),
    paths: paths.sort((a, b) => a.kind.localeCompare(b.kind) || a.edges.join().localeCompare(b.edges.join()))
  };
}
