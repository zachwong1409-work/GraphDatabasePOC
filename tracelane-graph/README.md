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

## Where the graph lives: local, cloud or your own server

One setting, `TRACELANE_GRAPH`, in `.env` or the environment:

| Value | Meaning |
|---|---|
| `auto` (default) | Neo4j if `NEO4J_URI`, `NEO4J_USERNAME` and `NEO4J_PASSWORD` are all set, otherwise the in-memory engine |
| `memory` | In-memory engine only. Local, offline, ignores any Neo4j credentials |
| `neo4j` | Neo4j for everything, including the AML pages. Stops at startup if credentials are missing; it never falls back to memory quietly |

`NEO4J_URI` decides whether Neo4j is cloud or yours: a `*.databases.neo4j.io` address is Aura; anything else is treated as self-hosted (for example `bolt://localhost:7687` for a local Docker Neo4j, or `neo4j+s://...` with a private certificate via `NEO4J_CA_FILE`). Tested once against a local Docker `neo4j:5.26-community` (loan load, `verify`, AML load, grouping and detections all matched memory). That is a plain local container with no TLS, not a bank's environment.

Try it: `docker run -d --name tracelane-neo4j-local -p 127.0.0.1:7688:7687 -e NEO4J_AUTH=neo4j/<password> neo4j:5.26-community`, then set `TRACELANE_GRAPH=neo4j`, `NEO4J_URI=bolt://127.0.0.1:7688`, `NEO4J_USERNAME=neo4j`, `NEO4J_PASSWORD=<password>` in the shell (not in a committed file).

The AML pages follow `TRACELANE_GRAPH=neo4j`. `TRACELANE_AML_ENGINE=memory|neo4j` overrides that for the AML pages alone (the old value `aura` still works). In Neo4j mode they read the dataset loaded by `npm.cmd run aml:large -- --load --yes` (`TRACELANE_AML_SCALE`, default 20) and answer 503 with a reason if it is missing or different.

The header, Home page and Model page show the current mode.

## AI assistance (off by default)

`TRACELANE_AI=off|openai|bedrock`. Three features, all on the AML pages. A person decides everything; the model never closes, dismisses, escalates or files anything.

| Feature | Where | What the model does | Guard |
|---|---|---|---|
| Drafts | Case and alert pages: **Case note**, **Draft report** | Writes narrative text from the case facts | Used only if every number and identifier in it is in the facts; otherwise the fixed template is used and says so |
| Review order | Cases page: **Suggest an order** | Reorders open items and gives a reason | Must name only known open items; otherwise rule order is used |
| Ask the graph | Typology alerts page (needs `TRACELANE_GRAPH=neo4j`) | Turns a question into one Cypher query | One read-only statement over `Aml*` labels, a LIMIT, a time limit, shown before the result, and refused queries are never run |

Settings (put keys in the shell or a git-ignored `.env`, never in a committed file):
- **OpenAI:** `OPENAI_API_KEY`, `OPENAI_MODEL` (required, no default), optional `OPENAI_BASE_URL` for an approved gateway.
- **Bedrock:** `AWS_REGION`, `BEDROCK_MODEL_ID` (required), and `AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` (+ `AWS_SESSION_TOKEN`). Uses the Converse API.
- With sign-in required, an external service is refused unless `TRACELANE_AI_ALLOW_EXTERNAL=yes`, because STR content is confidential (BNM/RH/PD 030-14 paras 22.2.9 and 23.1).

Prompts leave this process when someone clicks a button; nothing is sent in the background. The case log records who asked, which writer produced the text and a hash of the facts, not the text itself (ask-the-graph also logs the question and query).

Tested with stubbed services and a local mock of the OpenAI API. **Not tested against real OpenAI or Bedrock**: that needs your keys, and SigV4 signing is checked only against the AWS documentation's key-derivation example, not a live call.
