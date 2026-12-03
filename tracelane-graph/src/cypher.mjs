// Every query the product runs against Neo4j. The UI shows these verbatim under "How the graph decided".
import { HUB_LIMIT } from './decision.mjs';

const ALL = 'USES_PHONE|USES_DEVICE|PAYS_FROM|LIVES_AT|WORKS_AT';
const STRONG = 'USES_PHONE|USES_DEVICE|PAYS_FROM';
// A path may only pass through applications that existed at the cutoff, and never through an
// over-shared address/employer (a hub such as a big employer says nothing about two individuals).
const OK = '(n:LoanApp AND n.submittedAt <= $asOf) OR n:Phone OR n:Device OR n:BankAccount OR n.degree <= $hub';

export const LABELS = ['LoanApp', 'Phone', 'Device', 'BankAccount', 'Address', 'Employer', 'Dealership'];

export const SCHEMA = LABELS.map(l => `CREATE CONSTRAINT ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) REQUIRE n.id IS UNIQUE`);

export const LOAD = `
UNWIND $rows AS row
MERGE (a:LoanApp {id: row.id})
SET a += row.props
MERGE (p:Phone {id: row.phone.id})       SET p.label = row.phone.label
MERGE (d:Device {id: row.device.id})     SET d.label = row.device.label
MERGE (b:BankAccount {id: row.bank.id})  SET b.label = row.bank.label
MERGE (h:Address {id: row.address.id})   SET h.label = row.address.label
MERGE (e:Employer {id: row.employer.id}) SET e.label = row.employer.label
MERGE (s:Dealership {id: row.dealer.id}) SET s.label = row.dealer.label
MERGE (a)-[:USES_PHONE]->(p)
MERGE (a)-[:USES_DEVICE]->(d)
MERGE (a)-[:PAYS_FROM]->(b)
MERGE (a)-[:LIVES_AT]->(h)
MERGE (a)-[:WORKS_AT]->(e)
MERGE (a)-[:VIA_DEALER]->(s)`.trim();

export const DEGREES = `
MATCH (e) WHERE (e:Phone OR e:Device OR e:BankAccount OR e:Address OR e:Employer OR e:Dealership) AND ($ids IS NULL OR e.id IN $ids)
OPTIONAL MATCH (e)<-[r]-(:LoanApp)
WITH e, count(r) AS d
SET e.degree = d`.trim();

// 1. How close is this applicant to confirmed fraud, and through what?
export const FRAUD_PATHS = `
MATCH p = (a:LoanApp {id: $id})-[:${ALL}*2..8]-(f:LoanApp)
WHERE f.id <> $id AND f.fraud = true AND f.fraudConfirmedAt <= $asOf
  AND all(n IN nodes(p) WHERE ${OK})
WITH p, f, nodes(p) AS ns, length(p) / 2 AS hops,
     size([r IN relationships(p) WHERE type(r) IN ['LIVES_AT', 'WORKS_AT']]) / 2 AS weak
WHERE none(x IN ns WHERE size([y IN ns WHERE y = x]) > 1)
RETURN f.id AS fraudId, f.name AS name, hops, weak,
       [n IN ns | {id: n.id, kind: head(labels(n)), label: n.label,
                   fraud: n.fraud = true AND n.fraudConfirmedAt <= $asOf}] AS nodes,
       [r IN relationships(p) | type(r)] AS rels
ORDER BY hops, weak
LIMIT 300`.trim();

// 2. Who is in this applicant's network (phones, devices and bank accounts only)?
export const CLUSTER = `
MATCH (a:LoanApp {id: $id})
OPTIONAL MATCH p = (a)-[:${STRONG}*2..6]-(b:LoanApp)
WHERE b.id <> $id
  AND all(n IN nodes(p) WHERE (n:LoanApp AND n.submittedAt <= $asOf) OR n:Phone OR n:Device OR n:BankAccount)
WITH collect(DISTINCT b) AS others
RETURN [x IN others | x.id] AS ids,
       size([x IN others WHERE x.fraud = true AND x.fraudConfirmedAt <= $asOf]) AS confirmedOthers`.trim();

export const DENSITY = `
MATCH (m:LoanApp)-[:${STRONG}]->(e) WHERE m.id IN $ids
WITH e, count(DISTINCT m) AS users WHERE users >= 2
RETURN count(e) AS entities`.trim();

// 3. Which of this applicant's own identifiers have been seen before?
export const OWN_SHARES = `
MATCH (a:LoanApp {id: $id})-[r:${ALL}]->(e)<-[:${ALL}]-(o:LoanApp)
WHERE o.id <> $id AND o.submittedAt <= $asOf
  AND (e:Phone OR e:Device OR e:BankAccount OR e.degree <= $hub)
RETURN type(r) AS rel, e.id AS entity, e.label AS label,
       count(DISTINCT o) AS others, collect(DISTINCT o.id)[0..6] AS sample
ORDER BY entity`.trim();

export const SUBGRAPH = `
MATCH p = (a:LoanApp {id: $id})-[:${ALL}*1..6]-(x)
WHERE all(n IN nodes(p) WHERE ${OK})
RETURN [n IN nodes(p) | {id: n.id, kind: head(labels(n)), label: n.label, score: n.graphScore, ring: n.ringId,
                         fraud: n.fraud = true AND n.fraudConfirmedAt <= $asOf}] AS nodes,
       [r IN relationships(p) | {type: type(r), from: startNode(r).id, to: endNode(r).id}] AS edges
LIMIT 900`.trim();

export const CANDIDATES = `
MATCH (a:LoanApp)-[:${ALL}]->(e)<-[:${ALL}]-(o:LoanApp)
WHERE a.live = false AND o.id <> a.id AND (e:Phone OR e:Device OR e:BankAccount OR e.degree <= $hub)
RETURN DISTINCT a.id AS id`.trim();

export const STRONG_PAIRS = `
MATCH (e)<-[:${STRONG}]-(a:LoanApp) WHERE a.live = false
WITH e, collect(a.id) AS ids WHERE size(ids) > 1
RETURN e.id AS via, ids`.trim();

export const WRITE_SCORES = `
UNWIND $rows AS r
MATCH (a:LoanApp {id: r.id})
SET a.graphScore = r.score, a.pitScore = r.pit, a.nearestFraudHops = r.hops, a.graphDecision = r.decision, a.ringId = r.ring`.trim();

export const params = (id, asOf) => ({ id, asOf, hub: HUB_LIMIT });
