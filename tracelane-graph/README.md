# TraceLane Graph

A proof of concept showing where a graph database changes a loan decision. Credit policy approves or declines an application on its own numbers; Neo4j then checks who else shares its phone, device, bank account, address or employer, and whether any of them is confirmed fraud. All data is synthetic, with four fraud rings planted so results can be checked.

## Run it (Windows PowerShell)

```powershell
cd C:\Users\USER\Desktop\GraphPOC\tracelane-graph
npm.cmd run load      # once: loads ~4,200 applications into AuraDB and scores them (a few minutes)
npm.cmd run verify    # optional: proves Aura returns the same answers as the reference engine
npm.cmd start         # then open http://127.0.0.1:8600
```

`.env` is copied from the old `loan-approval` folder and already holds the Aura credentials. `npm.cmd start` also offers a **Load demo data** button if the graph is empty. Without `NEO4J_URI` the app runs an in-memory twin instead (labelled in the header) so it can be demoed offline.

`npm run load` only deletes nodes with this project's labels (`LoanApp`, `Phone`, `Device`, `BankAccount`, `Address`, `Employer`, `Dealership`); the old TraceLane graph is untouched.

## Demo script

1. **Overview**: the headline number, then the replay: scored using only what was known on each submission day.
2. **Applications → Approved by policy, referred by graph**: open the top row. Left verdict approves, right refers. Follow the red route on the map.
3. Toggle *What it knew on submission day* to see the point-in-time view.
4. **Run both and compare**: the Cypher next to the equivalent recursive SQL.
5. **Check an applicant**: try each scenario; the address-only relative is approved on purpose.

## Layout

| File | Purpose |
|---|---|
| `src/gen.mjs` | Deterministic synthetic portfolio and planted rings |
| `src/cypher.mjs` | Every Cypher query (shown in the UI) |
| `src/neo4j.mjs` | Aura adapter |
| `src/memory.mjs` | In-memory twin used for offline runs and as the test oracle |
| `src/decision.mjs` | Credit policy and graph scoring (shared by both engines) |
| `src/analysis.mjs` | Scoring, ring detection, backtest |
| `src/sqlbaseline.mjs` | The same question in SQLite |
| `scripts/verify.mjs` | Compares Aura with the twin, answer for answer |

`npm test` runs the offline tests (no database needed).
