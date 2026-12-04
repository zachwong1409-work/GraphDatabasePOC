// AI features: provider adapters (stubbed network), guardrails, the three AML helpers, and the server routes with a stub model.
// Nothing here calls OpenAI, Bedrock or Aura. A live check needs real keys, which are the user's to supply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiFromEnv, openaiProvider, bedrockProvider, sigv4, signingKey } from '../src/ai/provider.mjs';
import { groundedIn, parseJson, checkCypher } from '../src/ai/guard.mjs';
import { narrate, triage, triageOrder, ask, caseFacts } from '../src/aml/ai.mjs';
import { createApp } from '../src/server.mjs';

const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

// ---------------------------------------------------------------- providers
test('openai: request shape, text out, key only in the header, errors never carry the key', async () => {
  let seen;
  const p = openaiProvider({ OPENAI_API_KEY: 'sk-secret-1', OPENAI_MODEL: 'm1' }, async (u, o) => { seen = { u, o }; return reply({ choices: [{ message: { content: 'hello' } }] }); });
  assert.equal(await p.generate('hi', { system: 'sys' }), 'hello');
  assert.equal(seen.u, 'https://api.openai.com/v1/chat/completions');
  const b = JSON.parse(seen.o.body);
  assert.equal(b.model, 'm1'); assert.deepEqual(b.messages.map(m => m.role), ['system', 'user']); assert.equal(seen.o.headers.Authorization, 'Bearer sk-secret-1'); assert.ok(!seen.o.body.includes('sk-secret-1'));
  const bad = openaiProvider({ OPENAI_API_KEY: 'sk-secret-1', OPENAI_MODEL: 'm1' }, async () => reply({ error: 'nope' }, 401));
  await assert.rejects(bad.generate('x'), e => /401/.test(e.message) && !e.message.includes('sk-secret-1'));
  assert.throws(() => openaiProvider({ OPENAI_API_KEY: 'k' }), /OPENAI_MODEL/);
  assert.throws(() => openaiProvider({ OPENAI_MODEL: 'm' }), /OPENAI_API_KEY/);
});

test('bedrock: Converse request with a bearer token, and with SigV4 headers; configuration errors say what is missing', async () => {
  const seen = [], f = async (u, o) => { seen.push({ u, o }); return reply({ output: { message: { content: [{ text: 'ok' }] } } }); };
  const base = { AWS_REGION: 'ap-southeast-1', BEDROCK_MODEL_ID: 'vendor.model-v1:0' };
  assert.equal(await bedrockProvider({ ...base, AWS_BEARER_TOKEN_BEDROCK: 'tok' }, f).generate('hi', { system: 's' }), 'ok');
  assert.equal(seen[0].u, 'https://bedrock-runtime.ap-southeast-1.amazonaws.com/model/vendor.model-v1%3A0/converse');
  assert.equal(seen[0].o.headers.Authorization, 'Bearer tok');
  assert.equal(JSON.parse(seen[0].o.body).inferenceConfig.temperature, 0);
  await bedrockProvider({ ...base, AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'secret', AWS_SESSION_TOKEN: 'sess' }, f, () => new Date('2026-12-04T02:00:00Z')).generate('hi');
  const h = seen[1].o.headers;
  assert.match(h.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261204\/ap-southeast-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
  assert.equal(h['x-amz-date'], '20261204T020000Z'); assert.equal(h['x-amz-security-token'], 'sess'); assert.ok(!JSON.stringify(h).includes('"secret"'));
  assert.throws(() => bedrockProvider({ BEDROCK_MODEL_ID: 'm', AWS_BEARER_TOKEN_BEDROCK: 't' }), /AWS_REGION/);
  assert.throws(() => bedrockProvider({ AWS_REGION: 'r', AWS_BEARER_TOKEN_BEDROCK: 't' }), /BEDROCK_MODEL_ID/);
  assert.throws(() => bedrockProvider({ AWS_REGION: 'r', BEDROCK_MODEL_ID: 'm' }), /AWS_BEARER_TOKEN_BEDROCK/);
});

test('SigV4 key derivation matches the worked example in the AWS documentation, and signing is deterministic', () => {
  assert.equal(signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20120215', 'us-east-1', 'iam').toString('hex'), 'f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d');
  const a = { host: 'h', path: '/model/x/converse', body: '{}', region: 'r', accessKey: 'A', secretKey: 'S', now: new Date('2026-01-01T00:00:00Z') };
  assert.deepEqual(sigv4(a), sigv4(a)); assert.notEqual(sigv4(a).Authorization, sigv4({ ...a, body: '{"a":1}' }).Authorization);
});

test('TRACELANE_AI: off by default, bad values refused, external service refused when sign-in is required unless explicitly allowed', () => {
  assert.equal(aiFromEnv({}), null); assert.equal(aiFromEnv({ TRACELANE_AI: 'off' }), null);
  assert.throws(() => aiFromEnv({ TRACELANE_AI: 'gemini' }), /not valid/);
  assert.throws(() => aiFromEnv({ TRACELANE_AI: 'openai' }), /OPENAI_API_KEY/);
  const env = { TRACELANE_AI: 'openai', OPENAI_API_KEY: 'k', OPENAI_MODEL: 'm' };
  assert.throws(() => aiFromEnv(env, { authRequired: true }), /ALLOW_EXTERNAL/);
  assert.equal(aiFromEnv({ ...env, TRACELANE_AI_ALLOW_EXTERNAL: 'yes' }, { authRequired: true }).name, 'openai');
  assert.equal(aiFromEnv(env).name, 'openai');
});

// ---------------------------------------------------------------- guardrails
test('groundedIn: numbers and identifiers must come from the facts; commas and decimals are handled', () => {
  const f = { id: 'CS-AL-x-CU-0465', total: 'MYR 12,345', score: 88 };
  assert.equal(groundedIn('Case CS-AL-x-CU-0465 moved MYR 12,345 with score 88.', f).ok, true);
  const r = groundedIn('Case CU-0999 moved MYR 99,000 with score 88.', f);
  assert.equal(r.ok, false); assert.deepEqual(r.unsupported.sort(), ['99,000', 'CU-0999'].sort());
});

test('checkCypher accepts one read-only query, adds a LIMIT, and refuses writes, procedures, other labels, comments and big limits', () => {
  const ok = checkCypher('```cypher\nMATCH (c:AmlCustomer)-[:AML_OWNS]->(a:AmlAccount) RETURN c.name, a.id\n```');
  assert.equal(ok.ok, true); assert.match(ok.query, /LIMIT 50$/);
  assert.match(checkCypher('MATCH (c:AmlCustomer) RETURN c.name LIMIT 5').query, /LIMIT 5$/);
  assert.equal(checkCypher("MATCH (c:AmlCustomer {name: 'Set Delete'}) RETURN c LIMIT 5").ok, true, 'keywords inside a string value are fine');
  for (const [q, why] of [['MATCH (n) DETACH DELETE n', /DETACH|DELETE/], ['MATCH (c:AmlCustomer) SET c.risk = 1 RETURN c', /SET/], ['CALL dbms.components()', /MATCH|CALL/], ['MATCH (c:AmlCustomer) RETURN c; MATCH (n) RETURN n', /one statement/],
    ['MATCH (c:LoanApp) RETURN c', /not an AML label/], ['MATCH (c:AmlCustomer) RETURN c // hi', /Comments/], ['MATCH (c:AmlCustomer) RETURN c LIMIT 100000', /LIMIT/], ['MATCH (c:AmlCustomer) WITH c', /RETURN/], ['', /no query/],
    ['MATCH (c:AmlCustomer) CREATE (x:AmlAlert) RETURN c', /CREATE/], ['LOAD CSV FROM "x" AS r RETURN r', /MATCH|LOAD/], ['MATCH (c:AmlCustomer) RETURN apoc.text.join(["a"], ",")', /APOC/]]) {
    const r = checkCypher(q); assert.equal(r.ok, false, q); assert.match(r.reason, why, q);
  }
});

test('parseJson finds an array in a fenced or chatty reply and returns null otherwise', () => {
  assert.deepEqual(parseJson('Sure!\n```json\n[{"id":"a"}]\n```'), [{ id: 'a' }]);
  assert.equal(parseJson('no json here'), null);
});

// ---------------------------------------------------------------- narrative, triage, ask
const listed = new Map([['AL-1', { id: 'AL-1', typologyLabel: 'Structuring', score: 90, summary: 'Cash deposits just under the limit totalling MYR 120,000 over 5 days.', total: 120000, owners: ['Aziz'] }],
  ['AL-2', { id: 'AL-2', typologyLabel: 'Layering chain', score: 70, summary: 'Money passed through 4 accounts in 2 days.', total: 50000, owners: ['Aziz'] }]]);
const f = caseFacts({ id: 'CS-AL-1', alerts: ['AL-1', 'AL-2'], score: 95, severity: 'high', customers: ['Aziz'], typologies: ['structuring', 'layering'], typologyLabels: ['Structuring', 'Layering chain'], largestAmount: 120000,
  why: [{ kind: 'customer', text: 'Aziz', alerts: ['AL-1', 'AL-2'] }], weak: [] }, listed, Date.parse('2026-12-01'));

test('narrative: template without a model; a grounded model text is used; an ungrounded one is rejected and the template used', async () => {
  const t = await narrate(f, 'str'); assert.equal(t.provider, 'template'); assert.match(t.text, /DRAFT SUSPICIOUS TRANSACTION REPORT/); assert.match(t.text, /Not filed/); assert.equal(t.grounding.ok, true);
  const good = await narrate(f, 'str', { generate: async () => 'Aziz made cash deposits totalling MYR 120,000 and then moved MYR 50,000 through several accounts. The data shows the pattern and does not show intent.' });
  assert.equal(good.provider, 'model'); assert.match(good.text, /^DRAFT SUSPICIOUS TRANSACTION REPORT/); assert.match(good.text, /Evidence:/); assert.match(good.text, /AI-assisted draft/);
  const bad = await narrate(f, 'str', { generate: async () => 'Aziz laundered MYR 999,999 through accounts AC-0000 over a long period of time.' });
  assert.equal(bad.provider, 'template (model output rejected)'); assert.match(bad.text, /MYR 120,000/); assert.ok(bad.grounding.unsupported.includes('999,999'));
  assert.equal((await narrate(f, 'note', { generate: async () => { throw new Error('boom'); } })).provider, 'template (model unavailable)');
  assert.equal((await narrate(f, 'str', { generate: async () => 'too short' })).provider, 'template (model output rejected)');
});

const items = [{ id: 'A', kind: 'alert', score: 70, patterns: ['Mule account'], amount: 10, open: true, clock: null, status: 'open' }, { id: 'B', kind: 'case', score: 90, patterns: ['Structuring'], amount: 99, open: true, clock: null, status: 'open' },
  { id: 'C', kind: 'alert', score: 60, patterns: ['Sanctions exposure'], amount: 5, open: true, clock: 'overdue', status: 'escalated' }, { id: 'D', kind: 'alert', score: 99, patterns: ['Cycle'], amount: 1, open: false, clock: null, status: 'dismissed' }];

test('triage: rules order overdue first then score; a model can reorder with reasons but cannot add, drop or reopen items', async () => {
  assert.deepEqual(triageOrder(items).map(i => i.id), ['C', 'B', 'A']);
  const base = await triage(items); assert.equal(base.provider, 'rules'); assert.deepEqual(base.items.map(i => i.id), ['C', 'B', 'A']); assert.match(base.note, /Nothing has been closed/);
  const m = await triage(items, { generate: async () => '```json\n[{"id":"B","reason":"Highest score of 90."},{"id":"C","reason":"Overdue report clock."}]\n```' });
  assert.equal(m.provider, 'model'); assert.deepEqual(m.items.map(i => i.id), ['B', 'C', 'A'], 'the item the model left out is kept, after the ones it ordered');
  for (const reply of ['[{"id":"Z","reason":"x"}]', 'not json', '[{"id":"B","reason":"Score 12345 is high"}]', '[{"id":"D","reason":"closed one"}]']) {
    const r = await triage(items, { generate: async () => reply }); assert.match(r.provider, /rejected/, reply); assert.deepEqual(r.items.map(i => i.id), ['C', 'B', 'A'], reply);
  }
  assert.equal((await triage(items, { generate: async () => { throw new Error('x'); } })).provider, 'rules (model unavailable)');
});

test('ask: a checked query runs with the limit; a query that fails the check is shown but never run; time-outs and short questions are reported', async () => {
  const ran = [], read = async q => { ran.push(q); return { rows: [{ name: 'Aziz', accounts: 2 }] }; };
  const ok = await ask('Which customers own more than one account?', { generate: async () => 'MATCH (c:AmlCustomer)-[:AML_OWNS]->(a:AmlAccount) RETURN c.name AS name, count(a) AS accounts', read });
  assert.equal(ok.ran, true); assert.deepEqual(ok.columns, ['name', 'accounts']); assert.match(ran[0], /LIMIT 50$/);
  const blocked = await ask('delete everything please', { generate: async () => 'MATCH (n) DETACH DELETE n', read });
  assert.equal(blocked.ran, false); assert.match(blocked.reason, /read-only/); assert.equal(ran.length, 1, 'the refused query was not run');
  const slow = await ask('Which customers are slow to answer?', { generate: async () => 'MATCH (c:AmlCustomer) RETURN c.name', read: async () => ({ timedOut: true }) });
  assert.equal(slow.ran, false); assert.match(slow.reason, /did not finish/);
  await assert.rejects(ask('hi', { generate: async () => '', read }), e => e.code === 400);
  await assert.rejects(ask('A proper question here', { generate: async () => { throw new Error('down'); }, read }), e => e.code === 502);
});

// ---------------------------------------------------------------- server
async function serve(opts) {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl'), ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  return { app, call: (p, body, u = 'aisha') => fetch(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-user': u }, body: body === undefined ? undefined : JSON.stringify(body) }), close: () => new Promise(r => app.server.close(r)) };
}

test('server: drafts for a case and an alert, template without a model, model text when grounded, each logged without the text', async () => {
  const calls = [], model = { name: 'stub', model: 's1', host: 'stub.local', generate: async p => { calls.push(p); return 'The data shows activity consistent with the alert summaries and does not show intent or the reasons for it.'; } };
  const plain = await serve({}), withAi = await serve({ aiProvider: model });
  try {
    const list = await (await plain.call('/api/aml')).json(), cs = await (await plain.call('/api/aml/cases')).json(), caseId = encodeURIComponent(cs.cases[0].id), alertId = encodeURIComponent(cs.standalone[0]);
    for (const [path] of [[`/api/aml/cases/${caseId}/narrative`], [`/api/aml/${alertId}/narrative`]]) {
      const t = await (await plain.call(path, { kind: 'str' })).json(); assert.equal(t.provider, 'template'); assert.match(t.text, /DRAFT SUSPICIOUS/); assert.equal(t.ai, null);
      assert.equal((await plain.call(path, { kind: 'note' }, '')).status, 401);
    }
    assert.ok(list.alerts.length > 0);
    await withAi.call('/api/aml'); await withAi.call('/api/aml/cases');
    const m = await (await withAi.call(`/api/aml/cases/${caseId}/narrative`, { kind: 'note' })).json();
    assert.equal(m.ai.provider, 'stub'); assert.match(m.provider, /model|rejected/);
    assert.ok(calls.length >= 1 && calls[0].includes('FACTS'));
    const ev = (await (await withAi.call(`/api/aml/cases/${caseId}`)).json()).events.filter(e => e.type === 'summary');
    assert.ok(ev.length >= 1); assert.ok(!JSON.stringify(ev).includes('consistent with the alert summaries'), 'the generated text is not stored in the log, only who, which writer and a hash');
    assert.equal((await (await withAi.call('/api/status')).json()).ai.provider, 'stub'); assert.equal((await (await plain.call('/api/status')).json()).ai, null);
  } finally { await plain.close(); await withAi.close(); }
});

test('server: triage suggests an order and changes nothing; ask is refused in memory mode and without a model', async () => {
  const model = { name: 'stub', model: 's1', host: 'h', generate: async () => 'MATCH (c:AmlCustomer) RETURN c.name' };
  const s = await serve({ aiProvider: model });
  try {
    const t = await (await s.call('/api/aml/triage', {})).json();
    assert.equal(t.provider, 'rules (model output rejected)'); assert.ok(t.items.length >= 1); assert.equal((await s.call('/api/aml/triage', {}, '')).status, 401);
    const a = await s.call('/api/aml/ask', { question: 'Which customers exist?' }); assert.equal(a.status, 409); assert.match((await a.json()).error, /needs the AML pages on Neo4j/);
  } finally { await s.close(); }
  const n = await serve({});
  try { const a = await n.call('/api/aml/ask', { question: 'Which customers exist?' }); assert.equal(a.status, 409); assert.match((await a.json()).error, /No AI service/); } finally { await n.close(); }
});

test('server: ask on Neo4j mode runs the checked query read-only and logs the query, but refuses a write the model proposes', async () => {
  const seen = [], client = { async verifyDataset(d) { return { ok: true, found: {}, expected: {} }; }, async read(q) { seen.push(q); return { rows: [{ name: 'Aziz' }] }; } };
  let next = 'MATCH (c:AmlCustomer) RETURN c.name AS name';
  const model = { name: 'stub', model: 's1', host: 'h', generate: async () => next };
  const s = await serve({ aiProvider: model, amlEngine: 'neo4j', amlScale: 1, amlClient: client });
  try {
    const ok = await (await s.call('/api/aml/ask', { question: 'List the customers please' })).json();
    assert.equal(ok.ran, true); assert.deepEqual(ok.rows, [{ name: 'Aziz' }]); assert.equal(seen.length, 1);
    next = 'MATCH (c:AmlCustomer) SET c.risk = 0 RETURN c';
    const bad = await (await s.call('/api/aml/ask', { question: 'Please lower everyone risk' })).json();
    assert.equal(bad.ran, false); assert.equal(seen.length, 1, 'the write was never sent to Neo4j');
  } finally { await s.close(); }
});
