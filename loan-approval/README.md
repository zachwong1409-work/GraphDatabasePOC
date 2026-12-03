# TraceLane

TraceLane is a loan decisioning and fraud review workspace. Its vehicle-financing demo uses synthetic applications to show how credit policy checks, relationship evidence, and reviewer decisions fit into one workflow.

## Run locally

Use Node.js 24 or newer and a dedicated AuraDB instance in your Neo4j account. The app connects through the official `neo4j-driver` JavaScript package using encrypted Bolt. All graph reads and writes use the parameterized Cypher files in `graph/`.

1. Sign in to the [Neo4j Aura Console](https://console.neo4j.io/). Select an existing demo AuraDB instance or create an AuraDB Free instance if available on your account.
2. Download the instance credentials when creating a new instance. Save the credentials file as `.env` in the same folder as `package.json`, or copy `.env.example` to `.env` and fill in the instance URI, username and password locally. The database credentials are issued for the instance.
3. From the project folder in PowerShell, run:

```powershell
npm.cmd install
npm.cmd run check:neo4j
npm.cmd start
```

Once the connectivity check passes, start the app and open [http://127.0.0.1:8484](http://127.0.0.1:8484). Use the local demo accounts below. Choose **New application** from the Applications page to enter an application or run a sample assessment.

| Username | Default password | Access |
| --- | --- | --- |
| `A1` | `123` | Submit applications, run assessments and manage policy |
| `A2` | `123` | Open and resolve referrals |

Use `npm` in place of `npm.cmd` on macOS or Linux. The app applies the graph schema and loads the synthetic evidence on the first reachable graph check. The credentials in `.env` stay on the server side.

Use a dedicated AuraDB demo instance and an instance user that can create constraints and write the fixture data. The web application listens on loopback. Stop the Node process with Ctrl+C. When updating a prior local demo, keep `data/loan.sqlite` to retain application history. The next live graph check projects its synthetic applications into the configured AuraDB instance. The database connection check runs a read-only Cypher query.

| Setting | Default | Purpose |
|---|---|---|
| `PORT` | `8484` | Local workspace port |
| `LOAN_DB` | `./data/loan.sqlite` | SQLite audit and application file |
| `NEO4J_URI` | Required | AuraDB connection URI beginning with `neo4j+s://` |
| `NEO4J_USERNAME`, `NEO4J_PASSWORD` | Required | Database instance credentials from Aura Console |
| `NEO4J_DATABASE` | `neo4j` | Graph database name |
| `CONTACT_HASH_KEY` | Demo key | Stable HMAC key for synthetic contact matching. Keep it consistent for the lifetime of a demo graph. |
| `LOAN_OPERATOR_PASSWORD`, `LOAN_REVIEWER_PASSWORD` | `123` | Optional password overrides for `A1` and `A2`, respectively. |
| `LOAN_INTEGRATION` | `disabled` | Use `mock` for the local integration launcher. |

The lender name, loan product name, APR, eligibility thresholds and affordability thresholds are editable in **Policy settings**. The default lender for a fresh workspace is Demo Lender. Currency can be set before submitting applications. Subsequent versions use the same currency so a reassessment cannot reinterpret recorded amounts in another currency.

## Demo walkthrough

From **Applications**, select a prepared scenario and click **Load and assess scenario**. Each load creates a new application ID. The baseline outcomes below assume the default policy.

| Scenario | Baseline outcome | What to show |
|---|---|---|
| Clean application | Approve | Credit checks passed and the required graph checks completed. |
| Over affordability limit | Decline | Expand the credit results to see income, commitments, instalment, calculated debt-service ratio and limit. |
| Shared dealer office | Approve | Select **Shared dealer office** in Evidence path. Inspect the contact role and source. |
| Confirmed fraud chain | Refer for review | Compare **Direct mobile match** with **Extended fraud path**. The first identifies the earlier application under a different identity. The second follows its referee contact to a confirmed case. |
| Confirmation after assessment | Approve at the original cutoff | Run **Replay at original cutoff**. The direct match remains visible and the later confirmation is excluded. Reassess with the baseline policy on today's timeline to see the referral. |
| Missing information | Needs information | The required-details check names the missing income and term. |
| Graph outage and recovery | Assessment pending, then Approve | This fixture simulates one graph failure on its initial assessment. Click **Retry graph check** with a reachable AuraDB instance. |

Select a node or numbered relationship to inspect the evidence source, time first available, and applicable verification time. Contact values are masked in the workspace. When signed in as the reviewer, open **Review queue**, select a referral, and record an approve or decline decision with a reason. Reopen the application to see the original recommendation beside the reviewer’s decision.

For policy history, load the clean fixture and record its policy version. Publish a new version with a maximum debt-service ratio of **20%**, then reassess that application. With the default fixture inputs, the new assessment declines for affordability. Select the earlier entry in **Assessment history** to see its original policy version, credit inputs, and approval. Publishing never rewrites an earlier assessment.

## Architecture and decision behavior

- **SQLite** records immutable application snapshots and policies, assessment requests and attempts, graph evidence as returned at the cutoff, and reviewer actions. The application points to its current assessment. Each review is tied to a specific referral and stores the authenticated subject, reason, decision, and UTC timestamp.
- **Neo4j** stores applications, identities, dealer outlets, normalized contact nodes and fraud cases. Application and case contact edges carry role, source and `knownAt`. Verified synthetic mobile edges carry `verifiedAt`. Fraud cases carry `confirmedAt` and confirmation source. Those timestamps represent availability to the decision service. A case-contact link or verification entered later cannot qualify for an earlier cutoff. Typed relationships and contact roles distinguish verified applicant mobile, dealer office and referee evidence. Any mobile entered manually in the demo is unverified.
- **Workflow** validates completeness first. Baseline lending checks require positive financing, monthly income of at least MYR 2,500, a term of at most 84 months, loan-to-value of at most 90%, and debt-service ratio of at most 45%. Financing amount is vehicle value less down payment. Debt-service ratio is existing monthly commitments plus the fixed monthly instalment, divided by monthly income. The instalment uses principal, term and the policy APR divided by twelve, with a zero-interest calculation when APR is zero. Policy comparisons use the calculated values before display rounding. These are illustrative rules.
- **Graph rule `graph-v1`** starts with an applicant mobile verified by the cutoff. The same mobile must appear as a verified applicant mobile on an earlier application under another identity. That application must share a second applicant-mobile or referee identifier with a fraud case confirmed by the cutoff. The first mobile match is shown separately and only the full chain triggers referral. Shared dealer office contact is context. If Neo4j errors, times out or exceeds the reviewable result limit, the assessment stays pending. A credit decline or missing information takes precedence and skips the graph check.
- **Time and retries** use fixed-width UTC values. Initial assessment records the submission cutoff. The late-confirmation fixture deliberately uses a simulated original cutoff in March 2025 and policy v1. The April 2025 case confirmation is excluded at that cutoff, even after it becomes visible in a fresh assessment. Replay preserves the original snapshot, policy, graph rule and cutoff and records a separate result without changing current application status. Retry also reuses the original snapshot, version and cutoff. Reassessment uses the current policy and a new cutoff once any open referral has been resolved.
- **Local operation** uses one Node process and a dedicated, small demonstration graph. SQLite is authoritative for submitted applications. The graph adapter uses idempotent writes to project recorded applications before graph assessment and can backfill after an outage. Duplicate submission or assessment requests reuse their idempotency key. An interrupted assessment can be resumed from the detail view. The app has no external data feeds and the results represent synthetic rule behavior.

### Shared API

Authenticated workspace sessions are issued by the standalone login or integration launch. Mutation requests from the workspace use same-origin JSON. Submission and new assessment requests take an `Idempotency-Key` header of 16–100 characters.

| Method and route | Purpose |
|---|---|
| `POST /api/login` | Open a standalone session with `username` and `password` |
| `GET /api/session`, `POST /api/logout` | Inspect or clear the current session |
| `GET /api/settings`, `GET /api/policies` | Read configuration and policy versions |
| `POST /api/policies` | Publish a new policy as the operator |
| `GET /api/applications`, `POST /api/applications` | List applications or submit a snapshot or scenario |
| `GET /api/applications/{id}` | Retrieve the application and assessment history |
| `GET /api/applications/{id}/assessments/{assessmentId}/evidence` | Retrieve a stored graph result |
| `POST /api/applications/{id}/{retry,reassess,replay,resume}` | Operate on the supplied `assessmentId` |
| `GET /api/reviews` | List open referrals within the authenticated scope |
| `POST /api/applications/{id}/review` | Record an authorised decision with `assessmentId`, `decision` and `reason` |

## eBuddy-side dependencies and local adapter

The TraceLane adapter is disabled by default. This project uses a local synthetic provider and requires no eBuddy connection. The provisional launch accepts a top-level form POST to **`/integration/ebuddy/launch`** with `Content-Type: application/x-www-form-urlencoded` and one parameter, `ticket`. The server rejects invalid or consumed tickets. A valid launch creates a staff session and returns a 303 redirect to `/applications/{applicationId}` for an application grant or `/` for a workspace-wide grant.

`createIntegration({ enabled, provider })` injects the verifier. The provider's `consume(ticket)` must atomically validate expiry, issuer, audience, one-time use, trusted staff identity and entitlement. It returns `{ subject, role, applicationId }` for an application grant or `{ subject, role, workspace: true }` for explicitly authorised workspace access, or `null` when verification fails. The launch request cannot supply a trusted identity, role, decision, or grant independently of the ticket.

| Provisional role | Access |
|---|---|
| `Loan.View` | Read the workspace and permitted application evidence |
| `Loan.Review` | Read and resolve permitted referrals |
| Standalone operator | Submit and assess, manage policy, and issue local mock tickets when enabled |
| Standalone reviewer | Inspect cases and resolve referrals |

To use the local mock, start the app with `$env:LOAN_INTEGRATION = 'mock'` in PowerShell. Load the confirmed fraud scenario as the operator. On its detail page, use **Launch as mock viewer** or **Launch as mock reviewer**. The launch replaces the session in that browser tab's profile. Sign back in as the operator or use a separate browser profile before issuing another mock launch. The mock launcher issues short-lived one-use tickets from fixed synthetic identities. The mock endpoints are absent when disabled.

Before connecting to eBuddy, confirm:

1. The supported app registration, navigation mode and launch exchange, including the approved app URL and any required redirect, origin or embedding rules. This build uses a local top-level redirect and blocks framing.
2. The identity provider, ticket or token format, issuer, audience, key discovery or secure introspection, expiry, one-use semantics, and credential rotation.
3. The stable staff identifier, reviewer role source and mapping, permitted lender or workspace, application ID namespace or mapping, and the source of per-application grants. The current workspace holds one fictional lender.
4. The approved private HTTPS hosting, the proxy and trusted host configuration, cookie behavior and logout or revocation requirements. The current server only accepts loopback hostnames and uses local sessions.
5. The authorised eBuddy test environment with app registration access, representative viewer and reviewer identities, and synthetic applications. Wire the verified provider into the app and run launch, scope, review, logout and session tests there after authorisation.

## Verification

```powershell
npm.cmd test
npm.cmd run test:neo4j
```

The default test suite exercises the real HTTP handler over in-memory streams with simulated graph results and checks how the graph adapter calls the official driver's Cypher interface. Use `$env:LOAN_TEST_TCP = '1'` to run the same workspace tests over loopback TCP. The live suite requires configured AuraDB credentials and drives the normal workspace entry point over TCP. It checks the graph path, confirmation and verification cutoffs, masks, retry and recovery, policy history, and role and application scope. It writes synthetic records to the configured demo graph.

To inspect the graph directly in Aura Console, open **Query** in your demo instance after running a scenario and run:

```cypher
MATCH (n)
RETURN labels(n) AS labels, count(*) AS nodes
ORDER BY nodes DESC
```

## Source map

| File | Purpose |
|---|---|
| `server.mjs`, `workflow.mjs` | HTTP entry points and SQLite workflow |
| `policy.mjs`, `fixtures.mjs` | Credit rules and synthetic scenario inputs |
| `graph.mjs`, `graph/*.cypher` | Neo4j transport, schema, writes and versioned relationship evidence |
| `integration.mjs` | TraceLane launch verifier boundary and local mock provider |
| `public/` | Shared web workspace and evidence graph |
| `test/` | Automated local and live verification |

See the [Neo4j JavaScript Driver connection guide](https://neo4j.com/docs/javascript-manual/current/connect/).
