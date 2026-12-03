# GraphPOC handoff

2 December 2026 · Malaysia time

## Where to resume

**TraceLane is the current product name.** The working copy is `C:\Users\USER\Desktop\GraphPOC\loan-approval`. Work directly in that folder. The earlier Alder Motor Finance build and UI archive predate this working copy. The working folder has no Git metadata, so a branch or commit cannot identify this version.

The next acceptance step is to run the live AuraDB suite from normal Windows PowerShell, then use the current TraceLane build in Chrome to approve a clean sample, inspect and resolve a fraud referral, and recover from a simulated outage.

## Start TraceLane

Run this in normal Windows PowerShell, outside the restricted agent shell:

```powershell
cd 'C:\Users\USER\Desktop\GraphPOC\loan-approval'
$env:PORT = '8485'
npm.cmd start
```

Keep that window open and go to [http://127.0.0.1:8485](http://127.0.0.1:8485). Port 8485 distinguishes this build from the older demo previously observed on 8484. The app defaults to 8484 when `PORT` is unset. Stop the process with Ctrl+C.

| Account | Default password | Capability |
|---|---|---|
| `A1` | `123` | Submit and assess applications, publish policies |
| `A2` | `123` | Open and resolve referrals |

The accounts above are local demo defaults. Optional password overrides live in `.env`. A page headed **Alder Motor Finance**, or one that accepts the earlier operator login, may be the old server. The current sign-in title and sidebar say **TraceLane**.

For a fresh setup, use Node.js 24 or later, run `npm.cmd ci`, and populate `.env` from `.env.example` with the dedicated demo AuraDB instance URI, username, password and database name where needed. The server expects an Aura URI beginning with `neo4j+s://`. The first graph-backed assessment seeds synthetic graph evidence and needs permission to create constraints and write it. The current app is configured for AuraDB. The older local Docker Compose definition is present in the folder.

Keep `data/loan.sqlite` to retain applications, decisions, and policy history. Stop the app before copying its SQLite data or use a SQLite-consistent backup. Keep the contact hash key stable for a given demo graph so the same contact resolves to the same node. Keep `.env`, SQLite data, and database credentials out of source packages. Fresh workspaces use **Demo Lender** as the policy lender name. Existing policy history can still show the earlier lender name.

## What was built

TraceLane is a single-process Node.js web app for synthetic vehicle financing. The UI has Applications, New application, Application detail, Review queue, and Policy settings. The product name appears on sign-in, in the workspace, in browser titles, and in startup output. The loan product and lender remain editable policy fields.

| Component | Responsibility |
|---|---|
| SQLite | Application snapshots, versioned policies, assessment attempts, evidence returned at each cutoff, and reviewer decisions with reasons and identity |
| Lending workflow | Completeness and credit checks, followed by the required graph check for eligible applications |
| Neo4j AuraDB | Connected records for applications, identities, dealers, contacts, and fraud cases. The official JavaScript driver runs parameterized Cypher over encrypted Bolt. |
| Browser workspace | Applications, decision and assessment history, relationship evidence, and review actions |

Default policy thresholds are MYR 2,500 minimum monthly income, an 84-month maximum term, 90% maximum loan-to-value, and 45% maximum debt-service ratio. The instalment uses the financed amount and configured APR. Missing required information or a credit decline skips the graph check.

### Neo4j referral rule

The `graph-v1` query starts at the new application. It finds an earlier application under a different identity that shares the same verified applicant mobile. This is the **Direct mobile match**. It then follows a distinct applicant-mobile or referee contact on that earlier application to a confirmed fraud case. This is the **Extended fraud path**, which triggers referral. A shared dealer office number is displayed as context. Manually entered mobiles in the demo are unverified.

The synthetic chain runs from Casey Ellis to Drew Moss through a shared mobile, then through Drew's referee contact to case **FC-101**. The query returns the matching nodes and relationships for display. Reviewers can inspect the evidence source, availability time and applicable verification time. Contact values are masked in the UI.

The query checks relationship availability and relevant verification or confirmation timestamps against the assessment cutoff. Retry reuses the original inputs, policy, graph rule and cutoff. Replay creates a separate historical result and preserves the current decision. Reassessment uses the current policy and a fresh cutoff, after any open referral is resolved. A graph error leaves the assessment pending.

## Demo walkthrough

Sign in as `A1`. Open **Applications → New application**, choose a sample, and select **Run sample assessment**. Each run creates a synthetic application record. Outcomes below assume the baseline policy.

| Scenario | Expected result and what to inspect |
|---|---|
| Clean application | Approved after the credit and graph checks. |
| Over affordability limit | Declined. Expand Credit policy checks to see the instalment and debt-service ratio. |
| Shared dealer office | Approved. Inspect the dealer office contact role in Fraud evidence. |
| Confirmed fraud chain | In review. Compare Direct mobile match and Extended fraud path, and select case FC-101. |
| Confirmation after assessment | Approved at the original cutoff. Replay keeps the direct match and excludes the later confirmation. A fresh reassessment with the baseline policy can refer. |
| Missing information | Needs information. The sample lacks monthly income and term. |
| Graph outage and recovery | Assessment pending at first. Retry graph check should approve once the graph responds. |

To resolve the fraud sample, sign in as `A2`, open **Review queue**, and record a decision with a reason. Reopen the case to verify the final decision and original recommendation. To demonstrate policy history, record the clean sample's original assessment, publish a 20% debt-service ratio limit as `A1`, reassess the sample, then inspect the original approval in Assessment history. Use the baseline policy for the other walkthrough expectations.

## Verification and open work

| Check | Status |
|---|---|
| Current source | `npm.cmd test` reported 10 passing tests during this handoff. It exercises the HTTP handler with simulated graph results, the graph adapter, history, retry, permissions, and SQLite persistence. |
| Earlier running demo | Browser walkthrough verified a fresh clean approval, fraud referral, direct versus extended path, case FC-101, reviewer decline, and a pending graph check that approved on retry. That server used the earlier login. |
| Current build in Chrome | The isolated Node server reached its startup message. Chrome could not reach it from the test session, and a later attempt to open Chrome was unavailable. A current-build browser walkthrough remains open. |
| Live AuraDB suite | Both tests previously stopped at DNS resolution in the restricted shell. That attempt did not establish the current build's live graph behaviour. An earlier user-run read-only AuraDB connection check passed. |
| Real eBuddy integration | The local mock adapter exists and is disabled by default. Live integration remains open. |

From the TraceLane project folder in normal Windows PowerShell, run the read-only connection check first:

```powershell
npm.cmd run check:neo4j
```

Once it passes, run the live suite against the dedicated **demo** instance. This suite writes synthetic graph records.

```powershell
npm.cmd run test:neo4j
```

Then start TraceLane on 8485 and repeat the clean, fraud, reviewer, and outage flows above. Verify that the page says **TraceLane** and the current accounts work.

### eBuddy integration boundary

The optional local mock uses `LOAN_INTEGRATION=mock`. The provisional launch route is `POST /integration/ebuddy/launch`. A verifier consumes a short-lived, one-use ticket and establishes the permitted application or workspace scope. Viewer access can inspect permitted evidence. Reviewer access can resolve permitted referrals. Before a real integration, confirm the launch contract, trusted identity and role mapping, entitlements, private HTTPS and session requirements, and authorised eBuddy test environment.

## Source map

All paths below are relative to `C:\Users\USER\Desktop\GraphPOC\loan-approval`.

| Path | Owner of the behaviour |
|---|---|
| `README.md`, `.env.example`, `package.json` | Setup, configuration, dependency and script entry points |
| `server.mjs` | HTTP routes, login and session handling, static assets, startup |
| `workflow.mjs` | SQLite persistence, state transitions, review, replay and retries |
| `policy.mjs`, `fixtures.mjs` | Credit checks, baseline policy and synthetic inputs |
| `graph.mjs`, `graph/schema.cypher`, `graph/application.cypher`, `graph/case.cypher` | Driver setup, schema, seeding and application projection |
| `graph/evidence-v1.cypher` | Cutoff-aware graph evidence paths |
| `public/application.html`, `public/app.js`, `public/styles.css` | TraceLane UI and evidence graph |
| `integration.mjs` | Optional eBuddy launch interface and local mock |
| `test/workflow.test.mjs`, `test/graph.test.mjs`, `test/neo4j.test.mjs` | Local and live verification |

## Other work from the previous handoff

These are the carry-forward items from the 1 December handoff. Their status was last reported there.

| Workstream | Where to resume |
|---|---|
| Earlier Python loan and AML experiment | Recover `fixtures.json` and `index.html` for `loan-aml-poc` before repeating its Neo4j-backed smoke test. Expected AML result is one synthetic account linked to early settlements for three borrowers, totalling 28,000. The earlier cutoff should produce no alert. |
| Default modelling and Superbike leakage review | Reproduce annual and monthly cohort tables before fixing the split. The reported 12-month baseline was Jan 2021–Aug 2023 for development with Oct 2024–Mar 2025 held out. Compare a Jan 2022 start, resolve D1/D3 and conflicting default dates, verify first-instalment coverage, and review feature availability at judgement date in the named Superbike CSV. A feasible 29-month split and profitability target remain open. |
| OF business-nature codes | Validate the OF-specific mapping for `applicant_businessnature_code`, including observed value 90, against a dictionary or paired OF code and description data. |
| Monthly Excel score distribution | Verify a summary with one month per row, ten `prob_true` bands of width 0.1, and each count divided by total monthly population. Include 1.0 in the final band and reconcile missing or out-of-range scores separately. |
| Collection Source Processing AWS UAT | Resume AWS/UAT setup only. Confirm infrastructure, owner approval, and the integration-capable eBuddy artifact. The pinned Python release is `3f9bba5` on `COL-HUB/development`. The supplied eBuddy UAT baseline was `888097a` on `ai-hardening/development`; source review found it lacked the integration client. |

[Prior consolidated handoff](https://chatgpt.com/library?file_id=libfile_fde3_f-a144a132b81881918567e038fddadaf2_3cae60a9ab908191bd0d7c3f2b6ca397&account_id=personal) · [Collection Source Processing UAT runbook](https://chatgpt.com/library?file_id=libfile_fde3_f-d2b0f1d2bed88191958ce41dfaf15052_3cae60a9ab908191bd0d7c3f2b6ca397&account_id=personal)

