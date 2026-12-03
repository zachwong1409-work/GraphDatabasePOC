# GraphPOC

Proof-of-concept work on graph-backed decisioning (Neo4j AuraDB) with synthetic data only. General working standards live in `~/.claude/CLAUDE.md`; this file adds project specifics.

## Layout
- `loan-approval/` is the current product, **TraceLane**: a single-process Node.js 24+ web app (SQLite for applications, policies and decisions; Neo4j AuraDB for fraud-evidence graph). This is the working copy. See `GraphPOC-handoff.md` for status and open work.
- `aml-graph/` and `tracelane-graph/` are earlier or parallel Node (22.13+) experiments. Treat them as reference unless asked to work in them.

## Commands (run inside the relevant subfolder)
- Start: `npm start` (loan-approval defaults to port 8484; the handoff uses `PORT=8485`)
- Test: `npm test` (local, uses simulated graph results, safe to run any time)
- Live graph checks: `npm run check:neo4j` (read-only), `npm run test:neo4j` (writes synthetic records to the demo AuraDB instance)
- On Windows PowerShell use `npm.cmd`. Network access to AuraDB may be blocked in the agent shell, so ask me to run live checks myself.

## Rules for this project
- Synthetic data only. No real customer data in fixtures, tests, prompts or logs.
- Never read, print or commit `.env` files or database credentials. Use `.env.example` for the shape of configuration.
- Never run `test:neo4j` or anything that writes to AuraDB without my go-ahead, and only against the dedicated demo instance.
- Keep `loan.sqlite` and `data/` out of Git and out of source packages. Stop the app before copying SQLite data.
- Missing values stay unavailable, never zero. A graph error leaves the assessment pending, not approved.
- Before changing graph queries, check the cutoff-aware timestamp logic in `graph/evidence-v1.cypher`; retry and replay must reuse the original inputs, policy, rule and cutoff.
- Run `npm test` before calling any change done, and state what was not covered (live AuraDB, browser walkthrough).

## Linear
- Our Linear team is ClaudecodeZac (issue prefix CLA). The project is "GraphPOC R&D".
- Before starting work, check the relevant CLA issue for context.
- Reference the issue ID (e.g. CLA-12) in branch names and commit messages.
- Ask me before creating, closing or editing issues unless I say otherwise.
