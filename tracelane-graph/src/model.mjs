// The "model card": a plain description of what TraceLane decides, from what data, with which limits, and under which controls.
// It is built from the same constants the scorer uses, so it cannot drift from the code. The wording on limits and validation
// is deliberately blunt: a bank's model-risk team needs to see what has NOT been proven.
import { REVIEW_AT, HUB_LIMIT, MAX_FRAUD_HOPS, CLUSTER_HOPS, STRONG_REL, WEAK_REL, REL_LABEL, policy } from './decision.mjs';
import { PARAMS as MULE } from './mule.mjs';
import { DEALER_PARAMS as DEALER } from './dealers.mjs';
import { P as AML_P, TYPOLOGIES as AML_TYPES } from './aml/detect.mjs';
import { BNM_MAP, BNM_DOC } from './aml/bnm.mjs';

export function describeModel({ ai = null, mode = null, target, auth, llm, messy, chain, version = '2.0.0' }) {
  return {
    version,
    purpose: 'Decision support for loan officers and AML investigators. It recommends and explains; people decide. Nothing is approved, declined, reported or filed automatically.',
    loan: {
      stages: ['Credit policy rules decide approve or decline on affordability.', 'For applications that pass, the graph looks for relationships to confirmed fraud and refers those that score ' + REVIEW_AT + ' or more.', 'A person records the decision. Overriding a recommendation to approve needs a reason and a second approver.'],
      scoring: [
        { key: 'fraud_path', rule: 'Route to a confirmed fraud case', detail: `Up to ${MAX_FRAUD_HOPS} application-to-application hops. 70 points at 1 hop, 55 at 2, 40 at 3, 28 at 4. 20 points are taken off for each address or employer link on the route.` },
        { key: 'multi_fraud', rule: 'Several confirmed fraud cases in the network', detail: '5 points for each additional confirmed case, up to 15.' },
        { key: 'dense_ring', rule: 'Tight network', detail: `Within ${CLUSTER_HOPS} hops: at least 3 other applications linked through at least 3 shared phones, devices or bank accounts. 25 points, plus 10 for each further application, up to 60.` },
        { key: 'shared_id', rule: 'Reused strong identifier', detail: '4 points for each phone, device or bank account already seen on another application, up to 12.' }
      ],
      referAt: REVIEW_AT, strongLinks: STRONG_REL.map(r => REL_LABEL[r]), weakLinks: WEAK_REL.map(r => REL_LABEL[r]), hubLimit: HUB_LIMIT, policy
    },
    mule: { params: MULE, note: 'Each account is scored on how money moves through it. Accounts that pass money to each other, or share a device or phone, are grouped into one network case.' },
    aml: { types: Object.entries(AML_TYPES).map(([id, t]) => ({ id, label: t.label, blurb: t.blurb, bnm: BNM_MAP[id] })), bnmDoc: BNM_DOC, params: AML_P, note: 'Seven rules run on a separate synthetic bank. Each alert shows the transfers or relationships behind it and a score from stated points. People review every alert; nothing is reported automatically. By default they run in memory. With TRACELANE_AML_ENGINE=neo4j (or TRACELANE_GRAPH=neo4j) the same rules run as read-only Cypher against the AML data loaded into Neo4j, Aura or self-hosted (scripts/aml-large.mjs); if Aura is unreachable or holds a different dataset the pages say so instead of falling back.' },
    dealer: { params: DEALER, note: 'Compares each dealer with all other dealers. A prompt for a relationship review, not proof of wrongdoing.' },
    data: {
      used: ['Application fields (income, commitments, price, deposit, term)', 'Phone, device, bank account, address and employer identifiers, after entity resolution', 'Confirmed fraud outcomes with the date they were confirmed', 'For AML: account profiles and transfers'],
      notUsed: ['Name, race, religion, gender or age are not used in any score', 'Postcode or neighbourhood is not used on its own', 'Free text from applicants is not read by any scoring rule'],
      timeRule: 'Scores use only what was known on the day. A fraud case confirmed later never counts against an earlier application. Retries and replays reuse the original inputs and cutoff.',
      identityMatching: messy ? 'Active. Differently written phones, devices, accounts, addresses and employers are merged before scoring, with a confidence on every merge and a way to flag a wrong one.' : 'Not needed for this dataset.'
    },
    ai: {
      role: 'Drafts case notes and suspicious transaction reports, suggests a review order, and turns questions into read-only graph queries. It never changes a score, closes or files anything, or makes a decision.',
      engine: ai ? `${ai.provider} (model ${ai.model}, ${ai.host}) is connected. Case facts are sent to that service when someone asks for a draft, an order or a graph question. Nothing is sent until a person asks. Synthetic data only so far; real use needs the bank to approve the service.` : llm ? 'An approved language model is connected.' : 'A fixed template writes the text. No language model is connected, so nothing leaves this process.',
      guard: 'Graph questions run only if the query is one read-only statement over the AML labels, with a limit and a time limit, and the query is shown. A suggested review order is used only if it lists known items. Any generated text is rejected unless every account number, amount and score in it already appears in the facts. Applicant letters never mention fraud links.'
    },
    controls: [
      { name: 'Sign-in', status: auth.required ? 'Password sign-in, sessions expire after 8 hours, lock-out after 5 failed attempts.' : 'DEMO MODE: anyone can pick any identity. Set TRACELANE_AUTH=required before sharing this with anyone.', ok: auth.required },
      { name: 'Roles', status: 'Analysts propose. Only an approver can approve a loan override, and never on their own proposal. For suspicious transaction reports the Compliance Officer alone decides whether there is suspicion and marks the report submitted, as BNM para 22.2.7 gives the officer sole discretion. Every step is logged by name.', ok: true },
      { name: 'Case consolidation', status: 'Alerts are grouped into one case when they share a customer, a subject account, or a phone or device used by six customers or fewer. Shared counterparties are context only, and an entity touching more than eight alerts is ignored. The limits are starting values on synthetic data. A case is computed on request, gets a stable identity when first reviewed, and an analyst can split an alert out (with a reason, not undoable). It runs in memory, not on Aura, and has not been tested on real alerts or measured for analyst time.', ok: false },
      { name: 'Report clocks', status: 'Submission is due by the end of the next working day after the officer establishes suspicion (para 22.2.6; this reading is unconfirmed). The review deadline is set by the bank (para 22.2.2); the demo default is labelled. Public holidays come from a bank-supplied calendar and none are built in. The system records and flags; it never submits to BNM.', ok: true },
      { name: 'Confidential reports', status: 'With sign-in required, typology alerts, mule networks and the reports-due list are limited to analysts and the Compliance Officer (paras 22.2.9, 23.1). Audit log entries are not yet restricted the same way.', ok: false },
      { name: 'Audit log', status: `Append-only and hash-chained. ${chain.ok ? `Verified, ${chain.count} records.` : `BROKEN at record ${chain.brokenAt}.`}`, ok: chain.ok },
      { name: 'Graph mode', status: mode ? `Set by TRACELANE_GRAPH (memory, neo4j or auto). Now: loan pages on ${mode.graph === 'neo4j' ? 'Neo4j' : 'the in-memory engine'}, AML pages on ${mode.aml === 'neo4j' ? 'Neo4j' : 'the in-memory engine'}. Asking for Neo4j without credentials stops the app at startup; there is no quiet switch to memory.` : 'Not reported.', ok: true },
      { name: 'Data location', status: target.note, ok: target.kind !== 'neo4j-aura' && target.kind !== 'in-memory' ? target.encrypted : false },
      { name: 'Data', status: 'Synthetic only. No real customer data has been used anywhere in this build.', ok: true }
    ],
    target,
    limits: [
      'Built and tested on synthetic data that we wrote. Results show the mechanics work, not how accurate they would be on a real portfolio.',
      'The graph only learns from confirmed fraud. A ring with no confirmed case yet is seen through its shared identifiers, not through a label.',
      'Lone fraudsters who share nothing with anyone are invisible to a graph.',
      'Thresholds and weights are starting values chosen by hand. They need tuning and independent validation on the lender’s own data before any real use.',
      'Weak links (address, employer) are discounted, and busy shared addresses and employers are ignored above ' + HUB_LIMIT + ' applications, to avoid flagging relatives and colleagues. This trade-off has not been measured on real data.',
      'No fairness testing across customer groups has been done. It is required before real use.',
      'The structuring rule uses BNM’s RM25,000 daily cash threshold (policy document para 21.3.1, issued 5 February 2024), which should be confirmed as current before use. Every other threshold is a starting value chosen by us and must be set from the bank’s own policy.',
      'Sanctions and PEP screening here matches names on a synthetic list. It is not a screening product: no real watchlist, no transliteration or fuzzy matching, and a name match alone is not proof.',
      'Not yet independently reviewed or approved by a model-risk function.'
    ],
    notDone: ['Typology alerts run on the in-memory engine unless TRACELANE_AML_ENGINE=neo4j is set, when the same seven rules run as read-only Cypher against Neo4j (verified equal on the Free tier at scale 20). The Cypher shown beside each alert is the reference version', 'Single sign-on with the bank’s identity provider', 'Login and logout events in the audit log', 'Backup, retention and restore procedures for the case log', 'Penetration test', 'Load test at production volume', 'Live test of a self-hosted Neo4j with a private certificate authority']
  };
}
