# TraceLane Graph: handoff to Claude Code
2 December 2026 · Malaysia time

## What this is
A proof of concept showing where Neo4j changes a loan decision. It replaces the earlier Codex build in `..\loan-approval` (left untouched; the user disliked its UX and found the graph value unclear). Working folder: `C:\Users\USER\Desktop\GraphPOC\tracelane-graph`. No Git metadata.

Credit policy approves or declines an application on its own numbers. Neo4j is then asked who else shares its phone, device, bank account, address or employer, and whether any of them is confirmed fraud. The UI shows both verdicts side by side with a relationship map. All data is synthetic.

## Status
| Item | State |
|---|---|
| Offline tests (`npm test`, 8 tests) | Pass |
| UI | Rendered and exercised in headless Chrome against the in-memory engine; no console errors |
| `npm run load` against AuraDB | Works (user ran it) |
| `npm run verify` against AuraDB | **Not yet passing.** Last run: 332 of 342 comparisons matched; the 10 mismatches were all the weak-link count. Fixed in `src/cypher.mjs` (`... / 2 AS weak`) but **not yet re-run** |
| App against AuraDB in a browser | Not yet seen by Claude or the user |

## Resume here
1. User double-clicks `run-demo.cmd` (load with `--reuse`, re-score, verify, start). Or in normal PowerShell: `npm.cmd run load -- --reuse`, `npm.cmd run verify`, `npm.cmd start`, then open http://127.0.0.1:8600.
2. If `verify` prints mismatches, fix `src/cypher.mjs` / `src/neo4j.mjs` until it prints `PASS`. The in-memory twin (`src/memory.mjs`) is the oracle; scoring lives in `src/decision.mjs` and is shared.
3. Then walk the demo: Overview → Applications (approved by policy, referred by graph) → open a row → toggle submission-day view → "Run both and compare" → Check an applicant presets.

The sandbox Claude ran in cannot reach AuraDB, and Windows terminals are click-only for computer use, so Claude could not run Aura steps itself. The user runs them and pastes output back.

## Architecture
- Engines share one interface: `Neo4jGraph` (`src/neo4j.mjs`) and `MemoryGraph` (`src/memory.mjs`). With `NEO4J_URI` unset the app runs the memory twin and labels it in the header.
- `src/cypher.mjs`: every query, shown verbatim in the UI. Paths exclude hub addresses/employers (degree above 15), only pass through applications submitted by the cutoff (`$asOf`), and only count fraud confirmed by the cutoff.
- `src/decision.mjs`: credit rules, graph score (0 to 100), referral at 55.
- `src/analysis.mjs`: per-application assessment, ring detection (union-find over strong-identifier links), replay at submission time, ring timelines.
- `src/gen.mjs`: deterministic generator (seed 42), about 4,200 applications, four planted rings, benign look-alikes. `isFraud` ground truth is used only for the backtest and is never written to Neo4j.
- `src/sqlbaseline.mjs`: the same fraud-proximity question as recursive SQL in SQLite, for the comparison panel.
- `src/server.mjs`: HTTP API plus static UI in `public/`. `public/graph-view.js` is a dependency-free force-directed SVG graph.
- Graph model: `LoanApp` links to `Phone`, `Device`, `BankAccount` (strong), `Address`, `Employer` (weak, −20 per weak hop), `Dealership` (context only, never traversed). Only this project's labels are touched; the old TraceLane graph in the same Aura instance is not affected.

## Bugs found by running on Aura (both fixed)
1. Neo4j returns two relationships per application hop; the twin returns one. `shapePath()` in `src/neo4j.mjs` normalises it (unit-tested).
2. Weak-link count was doubled for the same reason; fixed in `FRAUD_PATHS`.
Expect similar twin-versus-Neo4j differences if anything else surfaces.

## Known limits and ideas
- Thresholds and weights were tuned on the synthetic data. On it, the graph refers 29 of 98 fraudulent applications that passed policy at submission time, with 0 false referrals among 3,106 genuine ones. 28 are lone fraudsters no graph can see; the rest are early ring members.
- The app is single-user with no authentication, bound to 127.0.0.1.
- Aura Free has no Graph Data Science library, so ring detection is union-find in Node over Cypher-returned links.
- Not built: eBuddy integration, case management or reviewer decisions (the old build had these; intentionally dropped), persisting live applicants across restarts beyond what is in Neo4j.
- `.env` was copied from the old folder and holds real Aura credentials. It is git-ignored; do not commit it.
- Ideas the user has not asked for: a scale slider that regenerates a larger portfolio to show timing against SQL, an "explain this ring" narrative page, export of referrals.

## Other workstreams from the 1 December handoff (not touched today)
Earlier Python loan/AML experiment, default-modelling and Superbike leakage review, OF business-nature codes, monthly Excel score distribution, and Collection Source Processing AWS UAT. Their status is as last reported in the 1 December handoff.
