// Every Cypher statement the app runs. Detection runs inside Neo4j; the UI shows these verbatim.
//
// Model:  (:Customer)-[:OWNS]->(:Account)-[:SENT {id, amount, at}]->(:Account)
//         (:Alert)-[:INVOLVES]->(:Account)      (:Decision)-[:DECIDES]->(:Alert)
// `at` is epoch milliseconds. Cash deposits are SENT from the single (:Account {kind:'cash'}) node.

// Phase 2 adds:
//   (:Customer {type: 'person'|'company', nameKey})-[:HOLDS {pct, since}]->(:Customer)      ownership
//   (:Customer)-[:HAS_IDENTIFIER {since}]->(:Identifier {kind: phone|device|address, value})
//   (:Listed {list: 'SANCTIONS'|'PEP', nameKey, listedAt})      watchlist entries, matched by nameKey
//   (:Alert).evidence is a JSON string for network alerts (edges between customers, identifiers and list entries)
export const LABELS = ['Customer', 'Account', 'Alert', 'Decision', 'Identifier', 'Listed'];

export const SCHEMA = [
  ...LABELS.map(l => `CREATE CONSTRAINT ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) REQUIRE n.id IS UNIQUE`),
  'CREATE INDEX sent_id IF NOT EXISTS FOR ()-[t:SENT]-() ON (t.id)',
  'CREATE INDEX sent_at IF NOT EXISTS FOR ()-[t:SENT]-() ON (t.at)',
  'CREATE INDEX customer_namekey IF NOT EXISTS FOR (c:Customer) ON (c.nameKey)',
  'CREATE INDEX listed_namekey IF NOT EXISTS FOR (l:Listed) ON (l.nameKey)'
];

export const LOAD_CUSTOMERS = `
UNWIND $rows AS r
MERGE (c:Customer {id: r.id})
SET c.name = r.name, c.country = r.country, c.risk = r.risk, c.pep = r.pep, c.type = r.type, c.nameKey = r.nameKey`.trim();

export const LOAD_IDENTIFIERS = `
UNWIND $rows AS r
MERGE (i:Identifier {id: r.id})
SET i.kind = r.kind, i.value = r.value
WITH i, r
MATCH (c:Customer {id: r.customerId})
CREATE (c)-[:HAS_IDENTIFIER {since: r.since}]->(i)`.trim();

export const LOAD_HOLDINGS = `
UNWIND $rows AS r
MATCH (a:Customer {id: r.from})
MATCH (b:Customer {id: r.to})
CREATE (a)-[:HOLDS {pct: r.pct, since: r.since}]->(b)`.trim();

export const LOAD_LISTED = `
UNWIND $rows AS r
MERGE (l:Listed {id: r.id})
SET l.name = r.name, l.nameKey = r.nameKey, l.list = r.list, l.country = r.country, l.listedAt = r.listedAt`.trim();

export const LOAD_ACCOUNTS = `
UNWIND $rows AS r
MERGE (a:Account {id: r.id})
SET a.kind = r.kind, a.openedAt = r.openedAt
WITH a, r WHERE r.customerId IS NOT NULL
MATCH (c:Customer {id: r.customerId})
MERGE (c)-[:OWNS]->(a)`.trim();

export const LOAD_TRANSFERS = `
UNWIND $rows AS r
MATCH (s:Account {id: r.from})
MATCH (d:Account {id: r.to})
CREATE (s)-[:SENT {id: r.id, amount: r.amount, at: r.at}]->(d)`.trim();

// ---- typologies -----------------------------------------------------------------------------

// 1. Structuring: several cash deposits just under the reporting limit inside one window.
export const STRUCTURING = `
MATCH (:Account {kind: 'cash'})-[t:SENT]->(a:Account)
WHERE t.at <= $asOf AND t.amount >= $band * $limit AND t.amount < $limit
WITH a, collect(t) AS ts
UNWIND ts AS t0
WITH a, ts, t0, [t IN ts WHERE t.at >= t0.at AND t.at <= t0.at + $windowMs] AS w
WHERE size(w) >= $n
WITH a, w, t0 ORDER BY size(w) DESC, t0.at, t0.id
WITH a, head(collect(w)) AS w
WITH a, w, reduce(s = 0.0, t IN w | s + t.amount) AS total
WHERE total >= $total
RETURN a.id AS key, [a.id, 'CASH'] AS accounts, [t IN w | t.id] AS transfers, total, size(w) AS count`.trim();

// 2. Circular flow: a time-ordered loop of 3-4 transfers of near-equal size that ends where it began.
export const CYCLE = `
MATCH p = (a:Account {kind: 'retail'})-[rs:SENT*3..4]->(a)
WHERE all(r IN rs WHERE r.at <= $asOf AND r.amount >= $circleMin)
  AND all(i IN range(0, size(rs) - 2) WHERE rs[i].at <= rs[i + 1].at)
  AND rs[size(rs) - 1].at - rs[0].at <= $circleMs
  AND all(r IN rs WHERE abs(r.amount - rs[0].amount) <= $tol * rs[0].amount)
WITH rs, nodes(p) AS ns
WHERE all(i IN range(0, size(ns) - 2) WHERE all(j IN range(i + 1, size(ns) - 2) WHERE ns[i] <> ns[j]))
RETURN [n IN ns[0..size(ns) - 1] | n.id] AS accounts, [r IN rs | r.id] AS transfers,
       reduce(s = 0.0, r IN rs | s + r.amount) AS total`.trim();

// 3. Layering: a chain of 3-5 hops where each hop forwards 90-100% of what arrived, within a day.
//    Only chains that start at their true origin are kept, and only the longest one per origin.
export const LAYERING = `
MATCH p = (a:Account {kind: 'retail'})-[rs:SENT*3..5]->(z:Account)
WHERE all(r IN rs WHERE r.at <= $asOf AND r.amount >= $passMin)
  AND all(i IN range(0, size(rs) - 2) WHERE rs[i + 1].at >= rs[i].at AND rs[i + 1].at - rs[i].at <= $passMs
          AND rs[i + 1].amount <= rs[i].amount AND rs[i + 1].amount >= $keep * rs[i].amount)
  AND NOT EXISTS {
    MATCH (:Account)-[t0:SENT]->(a)
    WHERE t0.at <= rs[0].at AND t0.at <= $asOf AND rs[0].at - t0.at <= $passMs
      AND rs[0].amount <= t0.amount AND rs[0].amount >= $keep * t0.amount
  }
WITH a, rs, nodes(p) AS ns
WHERE all(i IN range(0, size(ns) - 1) WHERE all(j IN range(i + 1, size(ns) - 1) WHERE ns[i] <> ns[j]))
WITH a, rs, ns, size(rs) AS hops, reduce(s = '', r IN rs | s + r.id + ',') AS sig
ORDER BY hops DESC, sig
WITH a, head(collect({rs: rs, ns: ns})) AS best
RETURN a.id AS key, [n IN best.ns | n.id] AS accounts, [r IN best.rs | r.id] AS transfers, best.rs[0].amount AS total`.trim();

// 4. Mule: a young account that receives from many distinct senders, then forwards most of it fast.
export const MULE = `
MATCH (:Account {kind: 'retail'})-[i0:SENT]->(m:Account {kind: 'retail'})
WHERE i0.at <= $asOf
WITH m, min(i0.at) AS first
MATCH (s:Account {kind: 'retail'})-[i:SENT]->(m)
WHERE i.at >= first AND i.at <= first + $weekMs AND i.at <= $asOf AND m.openedAt >= first - $ageMs
WITH m, first, collect(DISTINCT s.id) AS senders, sum(i.amount) AS inTotal, collect(i.id) AS inIds
WHERE size(senders) >= $muleSenders
MATCH (m)-[o:SENT]->(d:Account)
WHERE o.at >= first AND o.at <= first + $weekMs + $outMs AND o.at <= $asOf
WITH m, senders, inTotal, inIds, sum(o.amount) AS outTotal, collect(o.id) AS outIds, collect(DISTINCT d.id) AS dests
WHERE outTotal >= $share * inTotal
RETURN m.id AS key, [m.id] + senders + dests AS accounts, inIds + outIds AS transfers, inTotal AS total, size(senders) AS count`.trim();

// 5. Sanctions exposure: a customer whose name matches a sanctions-list entry, or who shares a phone or
//    device with one. Addresses are ignored (neighbours are not associates). Names are matched on nameKey.
export const SANCTIONS = `
MATCH (l:Listed {list: 'SANCTIONS'})
WHERE l.listedAt <= $asOf
MATCH (s:Customer {type: 'person', nameKey: l.nameKey})
RETURN s.id AS key, 0 AS hops, [s.id] AS customers, l.id AS listId, l.name AS listName, [] AS idents
UNION
MATCH (l:Listed {list: 'SANCTIONS'})
WHERE l.listedAt <= $asOf
MATCH (s:Customer {type: 'person', nameKey: l.nameKey})-[a:HAS_IDENTIFIER]->(i:Identifier)<-[b:HAS_IDENTIFIER]-(c:Customer)
WHERE i.kind IN ['phone', 'device'] AND a.since <= $asOf AND b.since <= $asOf AND c <> s
  AND NOT EXISTS { MATCH (l2:Listed {list: 'SANCTIONS', nameKey: c.nameKey}) WHERE l2.listedAt <= $asOf }
WITH c, s, l, collect({id: i.id, kind: i.kind, value: i.value}) AS idents
RETURN c.id + '<>' + s.id AS key, 2 AS hops, [c.id, s.id] AS customers, l.id AS listId, l.name AS listName, idents`.trim();

// 6. Hidden ownership: a sanctioned or PEP person whose effective share of a company (the product of the
//    percentages along each ownership chain, summed over chains) reaches the threshold through 2+ layers.
export const HIDDEN_OWNERSHIP = `
MATCH (l:Listed)
WHERE l.list IN ['SANCTIONS', 'PEP'] AND l.listedAt <= $asOf
MATCH (p:Customer {type: 'person', nameKey: l.nameKey})
MATCH path = (p)-[hs:HOLDS*1..4]->(co:Customer {type: 'company'})
WHERE all(h IN hs WHERE h.since <= $asOf)
WITH p, l, co, hs, nodes(path) AS ns, reduce(e = 1.0, h IN hs | e * h.pct) AS eff
WITH p, l, co, sum(eff) AS effective, max(size(hs)) AS layers,
     collect({ids: [n IN ns | n.id], pcts: [h IN hs | h.pct]}) AS chains
WHERE layers >= 2 AND effective >= $uboMin
RETURN co.id + ':' + p.id AS key, [co.id, p.id] AS customers, l.id AS listId, l.name AS listName, l.list AS listKind,
       effective, layers, chains`.trim();

// 7. Shared identifier ring: one phone or device used by several customers.
export const ID_RING = `
MATCH (c:Customer)-[h:HAS_IDENTIFIER]->(i:Identifier)
WHERE i.kind IN ['phone', 'device'] AND h.since <= $asOf
WITH i, collect(c) AS cs
WHERE size(cs) >= $ringMin
RETURN i.id AS key, i.kind AS kind, i.value AS value, [c IN cs | c.id] AS customers,
       any(c IN cs WHERE c.risk = 'high' OR c.pep = true) AS risky`.trim();

export const DETECTIONS = { structuring: STRUCTURING, cycle: CYCLE, layering: LAYERING, mule: MULE, sanctions: SANCTIONS, hidden_ownership: HIDDEN_OWNERSHIP, id_ring: ID_RING };

// ---- alerts and cases -----------------------------------------------------------------------

export const HIGH_RISK = `
MATCH (c:Customer)-[:OWNS]->(a:Account)
WHERE a.id IN $ids AND (c.risk = 'high' OR c.pep = true)
RETURN DISTINCT a.id AS id`.trim();

export const UPSERT_ALERTS = `
UNWIND $alerts AS al
MERGE (x:Alert {id: al.id})
  ON CREATE SET x.status = 'open', x.firstDetectedAt = $now
SET x.typology = al.typology, x.key = al.key, x.score = al.score, x.severity = al.severity, x.total = al.total,
    x.count = al.count, x.hops = al.hops, x.effective = al.effective, x.highRisk = al.highRisk, x.summary = al.summary,
    x.transfers = al.transfers, x.evidence = al.evidence, x.asOf = $asOf, x.lastDetectedAt = $now`.trim();

export const LINK_ACCOUNTS = `
UNWIND $alerts AS al
UNWIND al.accounts AS id
MATCH (x:Alert {id: al.id})
MATCH (a:Account {id: id})
MERGE (x)-[:INVOLVES]->(a)`.trim();

export const LINK_CUSTOMERS = `
UNWIND $alerts AS al
UNWIND al.customers AS id
MATCH (x:Alert {id: al.id})
MATCH (c:Customer {id: id})
MERGE (x)-[:INVOLVES]->(c)`.trim();

export const ALERT_CUSTOMERS = `
MATCH (c:Customer) WHERE c.id IN $ids
RETURN c.id AS id, c.name AS name, c.type AS type, c.risk AS risk, c.pep AS pep, c.country AS country`.trim();

export const LIST_ALERTS = `
MATCH (x:Alert)
WHERE $status IS NULL OR x.status = $status
RETURN properties(x) AS alert,
       [(x)-[:INVOLVES]->(:Account)<-[:OWNS]-(c:Customer) | c.name] + [(x)-[:INVOLVES]->(c2:Customer) | c2.name] AS owners
ORDER BY x.score DESC, x.id`.trim();

export const ALERT = `
MATCH (x:Alert {id: $id})
RETURN properties(x) AS alert,
       [(d:Decision)-[:DECIDES]->(x) | properties(d)] AS decisions`.trim();

export const ALERT_EDGES = `
MATCH (s:Account)-[t:SENT]->(d:Account)
WHERE t.id IN $ids
RETURN t.id AS id, s.id AS source, d.id AS target, t.amount AS amount, t.at AS at
ORDER BY t.at, t.id`.trim();

export const ALERT_NODES = `
MATCH (a:Account) WHERE a.id IN $ids
OPTIONAL MATCH (c:Customer)-[:OWNS]->(a)
RETURN a.id AS id, a.kind AS kind, a.openedAt AS openedAt, c.name AS owner, c.risk AS risk, c.pep AS pep, c.country AS country`.trim();

export const DECIDE = `
MATCH (x:Alert {id: $id})
CREATE (d:Decision {id: $did, outcome: $outcome, reason: $reason, by: $by, at: $now})-[:DECIDES]->(x)
SET x.status = $status
RETURN x.id AS id`.trim();

export const COUNTS = `
CALL { MATCH (c:Customer) RETURN count(c) AS customers }
CALL { MATCH (a:Account) RETURN count(a) AS accounts }
CALL { MATCH ()-[t:SENT]->() RETURN count(t) AS transfers }
CALL { MATCH (x:Alert) RETURN count(x) AS alerts }
CALL { MATCH (l:Listed) RETURN count(l) AS listed }
CALL { MATCH ()-[h:HOLDS]->() RETURN count(h) AS holdings }
RETURN customers, accounts, transfers, alerts, listed, holdings`.trim();

export const RESET_ALERTS = 'MATCH (n) WHERE n:Alert OR n:Decision WITH n LIMIT 2000 DETACH DELETE n RETURN count(*) AS c';
export const CLEAR = 'MATCH (n) WHERE n:Customer OR n:Account OR n:Alert OR n:Decision OR n:Identifier OR n:Listed WITH n LIMIT 2000 DETACH DELETE n RETURN count(*) AS c';
