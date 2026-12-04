// AI-assisted AML work, built so the model is never the authority:
//   1. narrative: a case note and a draft suspicious transaction report, from facts only. A fixed template writes it unless a model is
//      connected; model text is accepted only if every number and identifier in it is in the facts, otherwise the template is used.
//   2. triage: a suggested review order. The model may reorder and explain; it cannot add, drop or close anything. If its answer is
//      unusable the order is computed by fixed rules.
//   3. ask: a question in plain words becomes ONE read-only Cypher query, which is shown, checked and run with a time limit.
// Nothing here decides, files or dismisses. People do that, and the case log records who.
import { createHash } from 'node:crypto';
import { groundedIn, parseJson, checkCypher } from '../ai/guard.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const myr = n => n == null ? null : 'MYR ' + Math.round(n).toLocaleString('en-MY');
const day = ms => new Date(ms).toISOString().slice(0, 10);
export const SYSTEM = 'You assist a bank compliance team. Use ONLY the facts given. Never add numbers, names, identifiers or dates that are not in the facts. '
  + 'State what the data shows; do not conclude intent or guilt. Do not use numbered lists. Plain text only.';

// ---------------------------------------------------------------- 1. narrative
/** What a writer may say about one case (or one alert standing alone). Everything is already formatted, so a model has nothing to calculate. */
export function caseFacts(c, listed, asOfMs) {
  const alerts = c.alerts.map(id => listed.get(id)).filter(Boolean);
  return {
    id: c.id, asOf: day(asOfMs), alertCount: alerts.length, scoreOutOf: 100, score: c.score, severity: c.severity, customers: c.customers ?? [], typologies: c.typologyLabels ?? c.typologies,
    largestAmount: myr(c.largestAmount), status: c.status ?? 'open',
    alerts: alerts.map(a => ({ id: a.id, pattern: a.typologyLabel ?? a.typology, score: a.score, what: a.summary, amount: myr(a.total), people: a.owners ?? [] })),
    sharedBetweenAlerts: (c.why ?? []).map(w => ({ kind: w.kind, what: w.text, alerts: w.alerts.length })),
    counterpartyContext: (c.weak ?? []).map(w => w.text)
  };
}

export function strTemplate(f) {
  const subjects = f.customers.length ? f.customers.join(', ') : [...new Set(f.alerts.flatMap(a => a.people))].join(', ') || 'not identified';
  return [
    'DRAFT SUSPICIOUS TRANSACTION REPORT. For review by the Compliance Officer. Not filed. The system never submits to BNM.',
    `Case ${f.id}, reviewed as at ${f.asOf}. Subject${subjects.includes(',') ? 's' : ''}: ${subjects}.`,
    '',
    `Summary: ${f.alertCount} alert${f.alertCount === 1 ? '' : 's'} (${f.typologies.join(', ')}) with a combined score of ${f.score} of ${f.scoreOutOf}${f.largestAmount ? `; the largest amount involved is ${f.largestAmount}` : ''}.`,
    '',
    'Grounds for suspicion:', ...f.alerts.map(a => `- ${a.id} (${a.pattern}, score ${a.score}): ${a.what}`),
    ...(f.sharedBetweenAlerts.length ? ['', 'What links these alerts:', ...f.sharedBetweenAlerts.map(s => `- ${s.what} (${s.kind}, in ${s.alerts} alerts)`)] : []),
    ...(f.counterpartyContext.length ? ['', `Counterparties appearing in more than one alert, shown as context only: ${f.counterpartyContext.join(', ')}.`] : []),
    '',
    'This draft states what the data shows and does not conclude intent. Customer contact and any further enquiries are for the Compliance Officer.'
  ].join('\n');
}
export function noteTemplate(f) {
  return [`Case ${f.id} as at ${f.asOf}: score ${f.score} of ${f.scoreOutOf} (${f.severity}), ${f.alertCount} alert${f.alertCount === 1 ? '' : 's'}.`,
    ...f.alerts.map(a => `- ${a.pattern}, score ${a.score}: ${a.what}`),
    ...(f.sharedBetweenAlerts.length ? [`Linked by: ${f.sharedBetweenAlerts.map(s => s.what).join('; ')}.`] : ['No link between alerts; this one stands alone.'])].join('\n');
}

const prompts = {
  str: f => `Write the narrative section of a draft suspicious transaction report for a compliance officer, as two or three short paragraphs. Do not add headings.\n\nFACTS:\n${JSON.stringify(f)}`,
  note: f => `Write a short internal case note (three to five sentences) for an AML analyst.\n\nFACTS:\n${JSON.stringify(f)}`
};

/** kind: 'str' or 'note'. generate: the model's async (prompt, {system}) => text, or null for the fixed template. */
export async function narrate(f, kind, { generate = null } = {}) {
  const base = kind === 'str' ? strTemplate(f) : noteTemplate(f);
  let text = base, provider = 'template', grounding = groundedIn(base, f);
  if (generate) {
    try {
      const out = String(await generate(prompts[kind](f), { system: SYSTEM })).trim(), g = groundedIn(out, f);
      if (g.ok && out.length > 60) {
        provider = 'model'; grounding = g;
        // an STR draft keeps its fixed header and the evidence list; the model writes the narrative that goes between
        text = kind === 'str' ? [base.split('\n').slice(0, 2).join('\n'), '', out, '', 'Evidence:', ...f.alerts.map(a => `- ${a.id} (${a.pattern}, score ${a.score}): ${a.what}`), '', 'This is an AI-assisted draft. The Compliance Officer decides whether it is accurate and whether to file.'].join('\n') : out;
        grounding = groundedIn(text, f);
      } else { provider = 'template (model output rejected)'; grounding = g; }
    } catch { provider = 'template (model unavailable)'; }
  }
  return { kind, text, provider, grounding, factsHash: sha(JSON.stringify(f)) };
}

// ---------------------------------------------------------------- 2. triage
const URGENCY = { overdue: 0, due_today: 1, on_track: 2, no_policy: 3 };
/** items: [{ id, kind: 'case'|'alert', score, patterns: [label], amount, open, clock: state string|null, status }] */
export function triageOrder(items) {
  return items.filter(i => i.open).slice().sort((a, b) => (URGENCY[a.clock] ?? 4) - (URGENCY[b.clock] ?? 4) || b.score - a.score || (b.amount ?? 0) - (a.amount ?? 0) || a.id.localeCompare(b.id));
}
const reasonFor = i => [i.clock === 'overdue' ? 'report clock overdue' : i.clock === 'due_today' ? 'report due today' : null, `score ${i.score}`, i.patterns.join(', ')].filter(Boolean).join('; ');

export async function triage(items, { generate = null } = {}) {
  const open = triageOrder(items), byId = new Map(open.map(i => [i.id, i]));
  const facts = open.map(i => ({ id: i.id, kind: i.kind, score: i.score, patterns: i.patterns, amount: myr(i.amount), reportClock: i.clock ?? 'none', status: i.status }));
  const det = () => open.map(i => ({ id: i.id, kind: i.kind, score: i.score, reason: reasonFor(i) }));
  let order = det(), provider = 'rules', grounding = { ok: true, unsupported: [] };
  if (generate && open.length > 1) {
    try {
      const out = await generate(`Order these open AML items from most to least urgent to review, with a one-sentence reason each. Reply with JSON only: an array of {"id": "...", "reason": "..."}. Use every id exactly once and no other id. Put overdue or due-today report clocks first, then higher scores.\n\nFACTS:\n${JSON.stringify(facts)}`, { system: SYSTEM });
      const arr = parseJson(out), seen = new Set();
      const good = Array.isArray(arr) && arr.every(x => x && typeof x.id === 'string' && byId.has(x.id) && typeof x.reason === 'string' && x.reason.length < 300);
      const clean = good ? arr.filter(x => !seen.has(x.id) && seen.add(x.id)) : [];
      const g = groundedIn(clean.map(x => x.reason).join(' '), facts);
      if (good && clean.length && g.ok) {
        provider = 'model'; grounding = g;
        order = [...clean.map(x => ({ id: x.id, kind: byId.get(x.id).kind, score: byId.get(x.id).score, reason: x.reason })), ...det().filter(x => !seen.has(x.id))];
      } else { provider = 'rules (model output rejected)'; grounding = g; }
    } catch { provider = 'rules (model unavailable)'; }
  }
  return { provider, grounding, items: order, factsHash: sha(JSON.stringify(facts)), note: 'A suggestion only. Nothing has been closed, dismissed or escalated.' };
}

// ---------------------------------------------------------------- 3. ask the graph
export const SCHEMA_TEXT = `Neo4j graph of a synthetic bank. Node labels and properties:
(:AmlCustomer {id, name, country, risk, pep, type})
(:AmlAccount {id, kind, openedAt})   kind 'cash' is the single cash node
(:AmlIdentifier {id, kind, value})   kind is 'phone', 'device' or similar
(:AmlListed {id, name, list, country, listedAt})   a synthetic watchlist
(:AmlAlert {id, typology, score})
Relationships:
(:AmlCustomer)-[:AML_OWNS]->(:AmlAccount)
(:AmlAccount)-[:AML_SENT {id, amount, at}]->(:AmlAccount)   amount in MYR, at is epoch milliseconds
(:AmlCustomer)-[:AML_HOLDS {pct, since}]->(:AmlCustomer)   ownership percentage
(:AmlCustomer)-[:AML_HAS_IDENTIFIER {since}]->(:AmlIdentifier)
(:AmlAlert)-[:AML_INVOLVES]->(:AmlCustomer)   (:AmlAlert)-[:AML_SUBJECT]->(:AmlAccount)`;

export const askPrompt = q => `Write ONE read-only Cypher query that answers the question, using only the schema below. Rules: start with MATCH; no CREATE, MERGE, DELETE, SET, REMOVE or CALL; no comments; no parameters; include a LIMIT of 50 or less; return readable columns (names, ids, amounts). Reply with the Cypher only, no explanation.\n\nSCHEMA:\n${SCHEMA_TEXT}\n\nQUESTION: ${q}`;

/** read(query) => { rows } | { timedOut }. Returns the checked query and its rows, or says why not. Never runs a query that failed the check. */
export async function ask(question, { generate, read, timeoutMs = 20000 }) {
  const q = String(question ?? '').trim();
  if (q.length < 5 || q.length > 500) throw Object.assign(new Error('Ask a question of 5 to 500 characters.'), { code: 400 });
  let raw;
  try { raw = String(await generate(askPrompt(q), { system: 'You write Neo4j Cypher for a read-only analytics tool.', maxTokens: 600 })); }
  catch (e) { throw Object.assign(new Error('The AI service did not answer: ' + e.message), { code: 502 }); }
  const chk = checkCypher(raw);
  if (!chk.ok) return { question: q, ran: false, cypher: raw.trim().slice(0, 1500), reason: chk.reason, rows: [], columns: [] };
  const r = await read(chk.query, timeoutMs);
  if (r.timedOut) return { question: q, ran: false, cypher: chk.query, reason: `The query did not finish within ${timeoutMs / 1000} seconds.`, rows: [], columns: [] };
  const rows = r.rows.slice(0, 100);
  return { question: q, ran: true, cypher: chk.query, rows, columns: rows.length ? Object.keys(rows[0]) : [], truncated: r.rows.length > rows.length, note: 'The query was written by an AI service, checked to be read-only, and run with a time limit. Check that it answers your question.' };
}
