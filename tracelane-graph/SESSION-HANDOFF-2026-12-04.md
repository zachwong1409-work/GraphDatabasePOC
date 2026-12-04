> This is a session handoff. Read all sections before responding.

# Handoff

## 1. Goal
Build the TraceLane Graph PoC in `C:\Users\USER\Desktop\GraphPOC\tracelane-graph`: Neo4j-backed fraud-ring detection for loan approval plus an AML investigation product (typology alerts, mule networks, STR review), aimed at a gap in the Malaysian market with a bank as first customer. Synthetic data only. The user reviews and pushes; Claude never pushes.

## 2. Current State
- Branch `tracelane-graph-case-management-aml`, HEAD `9a9620894b8ec52ef71bd17a54893285f5cc6861` ("TraceLane: Compliance Officer flow, case consolidation, Aura/local Neo4j engine, AI assistance"). Earlier commits: 0341aff, 732f067, 016866f, 6e3b16b. Not pushed. Working tree was clean after the commit, except this file.
- `npm.cmd test` (run in `tracelane-graph`): 105 tests, all passing.
- Done and committed:
  - Compliance Officer role (user `huda`), STR state machine (escalate, dismiss, establish, no_grounds, file, reopen), working-day clocks (Malaysia time), Reports due page, confidentiality gate (approvers get 403 on `/api/aml*`, `/api/mule*`, `/api/reports-due` when sign-in is required).
  - Alert consolidation into cases (`src/aml/consolidate.mjs`): strong links only, hub limits `{hubAlerts 8, hubUsers 6, typologyBonus 5}`, permanent split, case identity assigned on first review.
  - Large synthetic AML dataset (`generate(seed, {scale})`), Aura loader with size guard (`scripts/aml-large.mjs`, `src/aml/aura.mjs`).
  - AML pages can read from Neo4j (`src/aml/aura-engine.mjs`), read-only, with a 503 and no silent fallback if Neo4j is unreachable or holds a different dataset.
  - One setting `TRACELANE_GRAPH=auto|memory|neo4j` (`src/mode.mjs`); `TRACELANE_AML_ENGINE=memory|neo4j` overrides AML only (old value `aura` accepted). `neo4j` without credentials stops startup. Header, Home and Model pages show the mode.
  - AI, off by default (`TRACELANE_AI=off|openai|bedrock`): grounded case notes and STR drafts (case and alert pages), suggested review order (Cases page), ask-the-graph (Typology alerts page, needs Neo4j mode).
- Verified live (earlier in this work): on Aura at scale 20, grouping (3 cases, 11 standing alone, 1 hub) and the seven typology detections (20 alerts today; 9, 4, 3 at 30/60/90 days back) match the in-memory engine exactly. Loan `verify` passes on Aura and on a local Docker Neo4j (342 comparisons). AML pages ran from both Aura and the local container (20 alerts, 3 cases).
- Aura holds: loan data (25,341 nodes / 34,300 relationships) plus AML data under `Aml*` labels (35,880 / 172,254), about 31% of nodes and 52% of relationships against inferred Free ceilings (about 200,000 / 400,000; inferred from the console percentages, not confirmed).
- Local Neo4j: Docker container `tracelane-neo4j-local` (image `neo4j:5.26-community`, port 127.0.0.1:7688, test password `tracelane-local-test`, holds loan plus AML scale-20 data). It is stopped, not removed; `docker start tracelane-neo4j-local` restarts it. Unrelated old container `loan-approval-neo4j-1` was left untouched.
- Not verified:
  - No real OpenAI or Bedrock call has ever been made (no keys). The AI path was tested with stubs and a local mock of the OpenAI API only. SigV4 signing was checked only against the AWS documentation's key-derivation example, not a live Bedrock call.
  - Browser checks: memory mode, 14 pages, no console errors. Not checked: sign-in mode in a browser, dark theme (only the Cases top bar seen), real phone width (the preview pane emulation was unreliable), clicking review/split buttons on the Cases page, the new AI buttons in dark theme or at phone width.
  - Self-hosted Neo4j only tested as a plain local container: no TLS, no private CA (`NEO4J_CA_FILE` untested).
  - Detection and grouping agreement between engines shows the same rules, not real-world accuracy. All data is synthetic and written by us.
  - Aura graph-algorithm availability unverified (the connected-components step runs in JavaScript). Ceilings above are inferred.
  - "End of next working day" reading of BNM para 22.2.6, and whether the 5 Feb 2024 policy document is current, are unconfirmed. BNM TFS sections 27-29 not reviewed. No holiday calendar is built in (weekends only unless `TRACELANE_HOLIDAYS_FILE` is set).
  - AI grounding checks numbers and identifiers only, not names or wording; a read-only Cypher guard does not prove a query answers the question.

## 3. Files in Flight
All paths under `C:\Users\USER\Desktop\GraphPOC\tracelane-graph` (git root is `C:\Users\USER\Desktop\GraphPOC`).

| File | Status | Notes |
|------|--------|-------|
| src/server.mjs | done | Engine/mode selection, async `amlCases`, AI routes (`/api/aml/triage`, `/api/aml/ask`, `/api/aml/cases/:id/narrative`, `/api/aml/:id/narrative`), `aiProvider`, `amlEngine`, `amlScale`, `amlClient` options for tests |
| src/mode.mjs | done | `resolveMode`, `placeName` |
| src/ai/provider.mjs | done | OpenAI and Bedrock (bearer or SigV4); never live-tested |
| src/ai/guard.mjs | done | `groundedIn`, `checkCypher`, `parseJson` |
| src/aml/ai.mjs | done | `caseFacts`, `narrate`, `triage`, `ask` |
| src/aml/aura-engine.mjs, src/aml/aura.mjs | done | Read-only Neo4j engine; loader (writes only to `Aml*` labels) |
| src/aml/consolidate.mjs, src/clocks.mjs, src/cases.mjs | done | Cases, clocks, review state machine |
| src/model.mjs | done | Model page text (mode, AI, controls) |
| public/app.js, public/styles.css | done | New pages and AI cards |
| scripts/aml-large.mjs | done | Flags: `--scale N`, `--check`, `--load --yes` (WRITES), `--compare`, `--detect` |
| test/ (ai, mode, aml-aura-engine, aml-detect, aml-large, clocks, consolidate, etc.) | done | 105 tests; stubbed Aura and AI |
| README.md | done | Sections on graph mode and AI |
| SESSION-HANDOFF-2026-12-04.md | done | This file, untracked; commit only if asked. Do not confuse with the tracked HANDOFF.md, which is an older handoff |
| data/cases.jsonl | needs attention | Git-ignored, holds test records from this work (hash chain is valid); delete or keep as the user prefers |
| `GraphPOC-handoff.md` (repo root) | needs attention | Older handoff from before this work; stale |
| `.env` | not touched | Holds Aura credentials. Never read, print or commit it |

## 4. Changes and Decisions
- Free tier only: user explicitly parked scale-ups ("lets stick with free tier"). Size guard refuses a load above 60% of the inferred ceilings.
- AML data lives under `Aml*` labels so loan labels never collide and a loan reload clears only its own labels.
- Aura/Neo4j AML mode never falls back to memory: a wrong dataset, unreachable server or timed-out query returns 503 with a reason. Reason: a silent fallback would show different data as if it were Aura's. The dataset check compares customer, account and transfer counts with the generated dataset (`TRACELANE_AML_SCALE`, default 20).
- The model is never the authority: no AI feature decides, closes, files or dismisses. Reason: BNM para 22.2.7 gives the Compliance Officer sole discretion; the app records and flags but never submits to BNM.
- AI text is accepted only if every number and identifier is in the facts; otherwise the template is used and labelled. Facts are pre-formatted (amounts, dates) so a model has nothing to calculate.
- Triage: a model answer is used only if it names known open items with grounded reasons; otherwise fixed rules (overdue clock, then score, then amount).
- Ask-the-graph: one read-only statement, `Aml*`/`AML_*` names only, LIMIT 50 default (max 100), 20 s timeout, query shown before results, refused queries never sent. Not available in memory mode (no query language).
- No default model for OpenAI or Bedrock (`OPENAI_MODEL`, `BEDROCK_MODEL_ID` required) so a retired name is never used by accident. With sign-in required, an external AI service is refused unless `TRACELANE_AI_ALLOW_EXTERNAL=yes`, because STR content is confidential (BNM/RH/PD 030-14 paras 22.2.9, 23.1).
- The case log stores who asked, which writer, and a hash of the facts for AI drafts, not the text. Ask-the-graph logs question and query under `AI:ask`; triage under `AI:triage`.
- Engine value in the AML API changed from `aura` to `neo4j`; startup line now `graph: memory` or `graph: neo4j · cloud|self-hosted`.
- Review deadline is set by the bank (`TRACELANE_REVIEW_DAYS`); demo default 3 is labelled "demo default". Submission due end of next working day after suspicion is established (reading unconfirmed).
- Commit was one large commit at the user's request. No Linear issue ID is in the branch name or message (the issue is unknown); ask before creating or editing Linear issues (team ClaudecodeZac, prefix CLA, project "GraphPOC R&D").

## 5. Failed Attempts
- A `\\` sequence in Bash heredocs and a Python patch written through Bash lost a backslash, producing an invalid regex in `src/ai/guard.mjs`. Fix: use only single-backslash-free regexes there (`'[^']*'`), and write files with the Write/Edit tools rather than Bash heredocs when backslashes matter.
- Reading `/tmp` files from Node on Windows failed (path mismatch with Git Bash); use the session scratchpad path instead.
- Running `npm run check:neo4j` in `tracelane-graph` fails: that script exists only in `loan-approval`. Use `npm.cmd run verify` here.
- Earlier in the session: one Aura connection refusal at startup (the instance had been paused; resumed in the console), a hash-navigation test quirk in the browser pane, and several test-bound mistakes, all fixed.
- The browser pane's mobile emulation reported width 600 and cropped screenshots, so phone-width layout was not confirmed. A contrast check against a transparent body background was invalid.

## 6. Next Step
1. Run the AI features against a real service with the user's own keys, set in the shell (never in committed files): `TRACELANE_AI=openai` with `OPENAI_API_KEY` and `OPENAI_MODEL`, or `TRACELANE_AI=bedrock` with `AWS_REGION`, `BEDROCK_MODEL_ID` and either `AWS_BEARER_TOKEN_BEDROCK` or access keys. From `tracelane-graph`: `npm.cmd start`, open `#/cases`, click one draft. Expect failures here first (model name, SigV4 signing, response shape); fix in `src/ai/provider.mjs`.
2. Browser-test what is unverified: sign-in mode, dark theme, phone width, Cases review/split buttons, the AI cards.
3. Optional later work: onboarding/loan link-up, CTR reconciliation, Aura graph-algorithm grouping, scale-up (parked: free tier), TLS and private-CA test for self-hosted Neo4j, ask the user for the Linear issue ID before any further commit.

Authorization boundaries for the next session:
- Never push, open PRs or deploy. Commit only when asked, with an explicit reviewed file list, and give a post-commit summary.
- Never read, print or commit `.env` or credentials. Never run `--load --yes`, `npm run load` or anything that writes to Aura without an explicit go-ahead. Writes against the local container are fine (set `NEO4J_URI=bolt://127.0.0.1:7688` and related variables in the shell first; confirm the script prints `Connecting to 127.0.0.1`).
- Read-only Aura checks (`npm.cmd run verify`, the app with `TRACELANE_GRAPH=neo4j`) were authorised earlier but re-confirm if in doubt; network to Aura may be blocked in the agent shell.
- Keep `data/` and `loan.sqlite` out of Git. Synthetic data only. Stop the app before copying SQLite data.
