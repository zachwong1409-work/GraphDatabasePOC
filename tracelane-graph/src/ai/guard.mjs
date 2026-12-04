// Guardrails for model output. Text is accepted only if the numbers and identifiers in it appear in the facts the model was given;
// Cypher is accepted only if it is a single read-only query over the AML labels. Neither check proves the output is right:
// the text check does not look at names or claims, and the query check does not prove the query answers the question.
const ID = /[A-Za-z]{2,}-[\w-]*\d[\w-]*/g, NUM = /\d[\d,]*(?:\.\d+)?/g;

export function groundedIn(text, facts) {
  const allowed = new Set(), add = s => { for (const m of String(s).match(ID) ?? []) allowed.add(m); for (const m of String(s).match(NUM) ?? []) allowed.add(m.replace(/,/g, '')); };
  add(JSON.stringify(facts));
  const bad = [];
  for (const m of text.match(ID) ?? []) if (!allowed.has(m)) bad.push(m);
  for (const m of text.replace(ID, ' ').match(NUM) ?? []) if (!allowed.has(m.replace(/,/g, ''))) bad.push(m);
  return { ok: bad.length === 0, unsupported: [...new Set(bad)] };
}

/** Pulls the first JSON array or object out of a model reply (it may be wrapped in a code fence or prose). */
export function parseJson(text) {
  const t = String(text).replace(/```(?:json)?/gi, '');
  for (const [o, c] of [['[', ']'], ['{', '}']]) {
    const a = t.indexOf(o), b = t.lastIndexOf(c);
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* try the next shape */ } }
  }
  return null;
}

const ALLOWED_LABEL = /^(Aml\w+|AML_\w+)$/, MAX_LIMIT = 100, DEFAULT_LIMIT = 50, MAX_LEN = 1500;
const FORBIDDEN = /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|CALL|LOAD|FOREACH|APOC|DBMS|USING|GRANT|DENY|SHOW|TERMINATE|START|STOP|ALTER|RENAME|INDEX|CONSTRAINT|PERIODIC)\b/i;

/** { ok, query } with a LIMIT guaranteed, or { ok: false, reason }. */
export function checkCypher(raw) {
  let q = String(raw ?? '').replace(/```(?:cypher)?/gi, '').trim().replace(/;\s*$/, '').trim();
  if (!q) return { ok: false, reason: 'The model returned no query.' };
  if (q.length > MAX_LEN) return { ok: false, reason: 'The query is too long.' };
  if (/;/.test(q)) return { ok: false, reason: 'Only one statement is allowed.' };
  if (/\/\/|\/\*/.test(q)) return { ok: false, reason: 'Comments are not allowed.' };
  const bare = q.replace(/'[^']*'|"[^"]*"/g, "''");      // keywords inside string values are fine
  if (!/^(MATCH|OPTIONAL\s+MATCH|WITH|UNWIND|RETURN)\b/i.test(bare)) return { ok: false, reason: 'The query must start with MATCH, WITH, UNWIND or RETURN.' };
  const bad = bare.match(FORBIDDEN); if (bad) return { ok: false, reason: `${bad[1].toUpperCase()} is not allowed. Queries are read-only.` };
  if (!/\bRETURN\b/i.test(bare)) return { ok: false, reason: 'The query must RETURN something.' };
  for (const m of bare.matchAll(/[(\[]\s*\w*\s*:\s*([A-Za-z_]\w*)/g)) if (!ALLOWED_LABEL.test(m[1])) return { ok: false, reason: `${m[1]} is not an AML label or relationship (they start with Aml or AML_).` };
  const lim = bare.match(/\bLIMIT\s+(\d+)\s*$/i);
  if (lim) { if (+lim[1] > MAX_LIMIT) return { ok: false, reason: `LIMIT must be ${MAX_LIMIT} or less.` }; }
  else q += ` LIMIT ${DEFAULT_LIMIT}`;
  return { ok: true, query: q };
}
