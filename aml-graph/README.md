# AML Graph

Transaction monitoring (phase 1) and a customer risk and sanctions network (phase 2) on Neo4j (Linear: CLA-5). Customers, accounts and transfers are a graph. Four laundering typologies are detected by Cypher that runs inside Neo4j, and the alerts, case decisions and their history are stored in Neo4j too (no second database). All data is synthetic, with laundering patterns planted so results can be checked, plus look-alike decoys that must not alert.

## Run it (Windows PowerShell)

```powershell
cd C:\Users\USER\Desktop\GraphPOC\aml-graph
npm.cmd ci
npm.cmd run load      # once: clears this project's labels in Aura, loads ~400 customers / ~7,000 transfers, runs detection
npm.cmd run verify    # optional: Aura vs the in-memory reference engine, three cutoffs, all four typologies
npm.cmd start         # http://127.0.0.1:8700
```

`.env` was copied from `tracelane-graph` (Aura credentials, `PORT=8700`). `npm run load` only deletes nodes labelled `Customer`, `Account`, `Alert`, `Decision`, so the TraceLane graphs are untouched. With `NEO4J_URI` unset the app runs on an in-memory twin (labelled in the header).

## Graph model

```
(:Customer)-[:OWNS]->(:Account)-[:SENT {id, amount, at}]->(:Account)
(:Alert)-[:INVOLVES]->(:Account)        (:Decision)-[:DECIDES]->(:Alert)
```

Cash deposits are `SENT` from one `(:Account {kind:'cash'})` node. `at` is epoch milliseconds.

## Typologies (phase 1)

| Typology | What the Cypher looks for |
|---|---|
| Structuring | 5+ cash deposits of 80-100% of the 10,000 limit inside 7 days, totalling 40,000+ |
| Circular flow | A time-ordered loop of 3-4 transfers (2,000+, within 10% of each other, inside 14 days) back to the start |
| Layering chain | 3-5 hops, each forwarding 90-100% of what arrived within 24 hours, from the true origin |
| Mule account | Account under 60 days old gets 6+ distinct senders in a week, 80%+ leaves within 72 hours |

Thresholds live in `src/detect.mjs` and are passed to the queries as parameters. Scores add 10 when an owner is high-risk or politically exposed. A decision (dismiss, escalate, file SAR) needs a reason and an ID, and is stored as a `Decision` node.

## Customer risk network (phase 2)

```
(:Customer {type: 'person'|'company', nameKey})-[:HOLDS {pct, since}]->(:Customer)
(:Customer)-[:HAS_IDENTIFIER {since}]->(:Identifier {kind: phone|device|address})
(:Listed {list: 'SANCTIONS'|'PEP', nameKey, listedAt})
```

Screening is a graph match, not a separate service: a customer matches a watchlist entry when their `nameKey` (lower-cased words, sorted) equals the entry's, so "Volkov, Dmitri" matches "Dmitri Volkov". Every edge carries a `since` date and the queries honour the cutoff, so a person listed yesterday is not flagged last month.

| Typology | What the Cypher looks for |
|---|---|
| Sanctions exposure | A customer matching the sanctions list (score 100), or sharing a phone or device with one (85). Shared addresses are ignored |
| Hidden ownership | A sanctioned or PEP person whose effective share of a company (product of percentages along each chain, summed over chains) is 25%+ through 2 or more layers. A direct holding is visible, so it does not count |
| Shared identifier ring | 4+ customers on one phone or device (+10 if any is high-risk or a PEP) |

Network alerts store their evidence (edges, identifiers, list entries) as JSON on the `Alert` node and link to the involved `Customer` nodes, so the same alert queue, decisions and point-in-time replay apply.

## Demo script

1. **Run detection** (as of today). The scorecard should read 16 / 16 planted, 0 of 12 decoys flagged, 0 alerts on ordinary customers.
2. Open an alert. The money trail is drawn from the transfers, and "How the graph found it" shows the exact Cypher.
3. Record a decision as `A2`, then re-run detection: the status and history survive.
4. **Clear alerts**, pick *60 days ago*, run again: only activity known by then is judged (point-in-time cutoff). Stored alerts are kept between runs, so clear them first when replaying.

## Layout

| File | Purpose |
|---|---|
| `src/gen.mjs` | Deterministic synthetic bank, planted typologies and decoys (`truth`) |
| `src/cypher.mjs` | Every Cypher statement (shown in the UI) |
| `src/detect.mjs` | Thresholds, shaping, scoring, `runDetection` shared by both engines |
| `src/neo4j.mjs` | Aura adapter |
| `src/memory.mjs` | In-memory twin: offline mode and the test oracle |
| `src/server.mjs` | HTTP API and static files |
| `scripts/verify.mjs` | Compares Aura with the twin, finding for finding |

`npm test` runs the offline tests (no database needed).

## Possible next steps

Fuzzy name matching (transliterations, initials), multi-hop sanctions proximity beyond a shared identifier, and feeding network risk into the transaction scores (for example, a mule whose owner shares a device with a ring).
