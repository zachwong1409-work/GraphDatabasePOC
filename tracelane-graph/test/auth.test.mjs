import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth, hashPassword, verifyPassword, loadUsers } from '../src/auth.mjs';
import { describeTarget, auraConfig } from '../src/neo4j.mjs';
import { createApp } from '../src/server.mjs';

const PW = 'correct horse battery';
const users = [{ id: 'aisha', name: 'Aisha Rahman', role: 'analyst', hash: hashPassword(PW) }, { id: 'priya', name: 'Priya Nair', role: 'approver', hash: hashPassword(PW) }];

test('passwords are stored as salted scrypt hashes and short ones are refused', () => {
  const h = hashPassword(PW);
  assert.match(h, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/); assert.ok(!h.includes(PW));
  assert.notEqual(h, hashPassword(PW), 'each hash has its own salt');
  assert.equal(verifyPassword(PW, h), true); assert.equal(verifyPassword('wrong password!!', h), false); assert.equal(verifyPassword(PW, 'garbage'), false);
  assert.throws(() => hashPassword('short'), /at least 12/);
});

test('sign-in: wrong password, lock-out after repeated failures, expiry and sign-out', () => {
  let t = 1e12; const a = new Auth({ required: true, users, clock: () => t });
  assert.throws(() => a.login('aisha', 'nope nope nope'), /Wrong user or password/);
  assert.throws(() => a.login('ghost', PW), /Wrong user or password/, 'unknown user looks the same');
  const { token, user } = a.login('aisha', PW);
  assert.equal(user.role, 'analyst'); assert.ok(token.length >= 40);
  const req = { headers: { authorization: 'Bearer ' + token } };
  assert.equal(a.userOf(req).id, 'aisha');
  t += 9 * 3600e3; assert.equal(a.userOf(req), null, 'session expires');
  const b = new Auth({ required: true, users, clock: () => t });
  for (let i = 0; i < 5; i++) assert.throws(() => b.login('priya', 'wrong wrong wrong'), e => e.code === 401);
  assert.throws(() => b.login('priya', PW), e => e.code === 429, 'locked even with the right password');
  t += 16 * 60e3; assert.ok(b.login('priya', PW).token, 'lock-out ends');
  const c = new Auth({ required: true, users }), s = c.login('aisha', PW); c.logout(s.token);
  assert.equal(c.userOf({ headers: { authorization: 'Bearer ' + s.token } }), null);
});

test('required mode ignores the x-user header', () => {
  assert.equal(new Auth({ required: true, users }).userOf({ headers: { 'x-user': 'priya' } }), null);
  assert.equal(new Auth().userOf({ headers: { 'x-user': 'priya' } }).id, 'priya');
});

test('sign-in required with no users file refuses to start instead of falling back to demo mode', () => {
  assert.throws(() => Auth.fromEnv({ TRACELANE_AUTH: 'required' }, join(tmpdir(), 'does-not-exist.json')), /no users file/);
  const f = join(mkdtempSync(join(tmpdir(), 'u-')), 'users.json');
  writeFileSync(f, JSON.stringify([{ id: 'x', name: 'X', role: 'admin', hash: 'scrypt$a$b' }]));
  assert.throws(() => loadUsers(f), /Bad user record/);
  assert.equal(Auth.fromEnv({}, 'x').required, false);
});

test('database target is described without credentials; unencrypted self-hosted is called out', () => {
  assert.equal(describeTarget(null).kind, 'in-memory');
  const aura = describeTarget({ uri: 'neo4j+s://abc.databases.neo4j.io', database: 'neo4j' });
  assert.deepEqual([aura.kind, aura.encrypted], ['neo4j-aura', true]);
  const own = describeTarget({ uri: 'bolt://graph.bank.internal:7687', database: 'x', caFile: '/etc/ca.pem' });
  assert.deepEqual([own.kind, own.encrypted, own.customCa], ['self-hosted', true, true]);
  assert.match(describeTarget({ uri: 'bolt://10.0.0.5:7687', database: 'x' }).note, /WITHOUT transport encryption/);
  assert.equal(JSON.stringify(aura).includes('password'), false);
  assert.equal(auraConfig({ NEO4J_URI: 'bolt://h', NEO4J_USERNAME: 'u', NEO4J_PASSWORD: 'p', NEO4J_CA_FILE: ' /ca.pem ' }).caFile, '/ca.pem');
});

test('server: every API call needs a session, the header cannot be spoofed, and responses carry security headers', async () => {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl'), auth: new Auth({ required: true, users }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port, get = (p, h = {}) => fetch(base + p, { headers: h });
  try {
    assert.equal((await get('/api/status')).status, 401);
    assert.equal((await get('/api/cases', { 'x-user': 'priya' })).status, 401, 'x-user is not enough');
    assert.deepEqual(await (await get('/api/auth')).json(), { required: true, user: null });
    const bad = await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ id: 'aisha', password: 'wrong wrong wrong' }) });
    assert.equal(bad.status, 401);
    const ok = await (await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ id: 'aisha', password: PW }) })).json();
    const H = { authorization: 'Bearer ' + ok.token, 'x-user': 'priya' };
    assert.equal((await get('/api/status', H)).status, 200);
    const cs = await (await get('/api/cases', H)).json();
    assert.deepEqual(cs.users.map(u => u.id), ['aisha'], 'the spoofed header changes nothing');
    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY'); assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(base + '/api/logout', { method: 'POST', headers: H, body: '{}' })).status, 200);
    assert.equal((await get('/api/status', H)).status, 401, 'signed out');
    const html = await (await get('/')).text(); assert.ok(!/<script>/.test(html), 'no inline script, so the CSP can forbid it');
  } finally { await app.close(); }
});

test('suspicious-report pages are limited to analysts and the Compliance Officer when sign-in is required', async () => {
  const all = [...users, { id: 'huda', name: 'Nurul Huda', role: 'compliance_officer', hash: hashPassword(PW) }];
  assert.equal(loadUsers((() => { const f = join(mkdtempSync(join(tmpdir(), 'u-')), 'users.json'); writeFileSync(f, JSON.stringify(all)); return f; })()).length, 3, 'the role is accepted');
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl'), auth: new Auth({ required: true, users: all }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const as = async (id, path) => { const t = (await (await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ id, password: PW }) })).json()).token; return (await fetch(base + path, { headers: { authorization: 'Bearer ' + t } })).status; };
  try {
    for (const path of ['/api/aml', '/api/mule', '/api/reports-due']) {
      assert.equal(await as('priya', path), 403, 'approver: ' + path);
      assert.equal(await as('aisha', path), 200, 'analyst: ' + path);
      assert.equal(await as('huda', path), 200, 'compliance officer: ' + path);
    }
    assert.equal(await as('priya', '/api/status'), 200, 'loan pages are unaffected');
  } finally { await app.close(); }
});
