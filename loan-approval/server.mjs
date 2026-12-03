import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Workflow, Problem } from './workflow.mjs';
import { openAuraGraph } from './graph.mjs';
import { createIntegration, MockIdentityProvider } from './integration.mjs';
import { outlets, scenarios } from './fixtures.mjs';

const files = new Map([
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']]
]);
const appPage = ['/application.html', 'text/html'];
const requestSecurity = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
  'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'
};
const randomToken = () => randomBytes(24).toString('base64url');

const standalonePrincipals = {
  A1: { username: 'A1', subject: 'standalone:demo-operator', permissions: ['read', 'submit', 'assess', 'policy', 'mock'], scope: null, entry: 'standalone' },
  A2: { username: 'A2', subject: 'standalone:demo-reviewer', permissions: ['read', 'review'], scope: null, entry: 'standalone' }
};
const demoPasswords = { A1: '123', A2: '123' };

function respond(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readInput(req, form = false) {
  const type = req.headers['content-type']?.split(';')[0];
  if (type !== (form ? 'application/x-www-form-urlencoded' : 'application/json')) {
    throw new Problem(415, 'Unsupported request content type');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 16_384) throw new Problem(413, 'Request is too large');
    chunks.push(chunk);
  }
  try {
    const content = Buffer.concat(chunks).toString();
    if (form) return Object.fromEntries(new URLSearchParams(content));
    const input = JSON.parse(content);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    return input;
  } catch { throw new Problem(400, 'Malformed request'); }
}

function requirePermission(principal, permission, appId) {
  if (!principal) throw new Problem(401, 'Sign in to TraceLane');
  if (!principal.permissions.includes(permission)) throw new Problem(403, 'This staff role lacks permission');
  if (appId && principal.scope && principal.scope !== appId) throw new Problem(403, 'This launch is scoped to another application');
}

function key(req) {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !/^[\w-]{16,100}$/.test(value)) throw new Problem(400, 'Supply an Idempotency-Key (16–100 characters)');
  return value;
}

function constantMatch(input, expected) {
  if (typeof input !== 'string') return false;
  const value = Buffer.from(input);
  const secret = Buffer.from(expected);
  return value.length === secret.length && timingSafeEqual(value, secret);
}

export function createLoanServer({ workflow, integration = createIntegration(), passwords = demoPasswords, secureCookies = false, log = console.error }) {
  const sessions = new Map();
  const ttl = 4 * 60 * 60;
  function newSession(req, res, principal) {
    const now = Date.now();
    for (const [id, entry] of sessions) if (entry.expires <= now) sessions.delete(id);
    sessions.delete(sessionCookie(req));
    const session = randomToken();
    sessions.set(session, { principal, expires: now + ttl * 1000 });
    res.setHeader('Set-Cookie', 'loan_session=' + session + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + ttl +
      (secureCookies ? '; Secure' : ''));
  }

  return createServer(async (req, res) => {
    for (const [name, value] of Object.entries(requestSecurity)) res.setHeader(name, value);
    try {
      const host = req.headers.host ?? '';
      if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)) throw new Problem(403, 'Use the local workspace address');
      const origin = 'http://' + host;
      const { pathname } = new URL(req.url, origin);
      const session = sessions.get(sessionCookie(req));
      const principal = session?.expires > Date.now() ? session.principal : null;
      const method = req.method;
      if (method === 'POST' && pathname !== '/integration/ebuddy/launch' && req.headers.origin !== origin) {
        throw new Problem(403, 'A same-origin workspace request is required');
      }
      if (method === 'POST' && pathname === '/integration/ebuddy/launch') {
        if (!integration.enabled) throw new Problem(404, 'Integration is disabled');
        const { ticket } = await readInput(req, true);
        const staff = await integration.launch(ticket);
        if (staff.scope) workflow.app(staff.scope);
        newSession(req, res, staff);
        res.writeHead(303, { Location: staff.scope ? '/applications/' + staff.scope : '/' });
        return res.end();
      }
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const page = files.get(pathname) ?? (/^\/(?:review|policy|applications\/(?:new|LA-[a-f0-9-]+))?$/.test(pathname) ? appPage : null);
        if (!page) throw new Problem(404, 'Page not found');
        res.writeHead(200, { 'Content-Type': page[1] + '; charset=utf-8' });
        return res.end(readFileSync(new URL('./public/' + page[0].replace(/^\//, ''), import.meta.url)));
      }
      if (method === 'POST' && pathname === '/api/login') {
        const { username, password } = await readInput(req);
        const account = typeof username === 'string' ? username.trim().toUpperCase() : '';
        if (!Object.hasOwn(standalonePrincipals, account) || !constantMatch(password, passwords[account])) {
          throw new Problem(401, 'Incorrect username or password');
        }
        const staff = standalonePrincipals[account];
        newSession(req, res, staff);
        return respond(res, 200, { principal: staff });
      }
      if (method === 'POST' && pathname === '/api/logout') {
        sessions.delete(sessionCookie(req));
        res.setHeader('Set-Cookie', 'loan_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' +
          (secureCookies ? '; Secure' : ''));
        return respond(res, 200, {});
      }
      if (method === 'GET' && pathname === '/api/session') {
        return respond(res, 200, { principal, mock: Boolean(integration.mock) && Boolean(principal?.permissions.includes('mock')) });
      }
      requirePermission(principal, 'read');
      if (method === 'GET' && pathname === '/api/settings') {
        return respond(res, 200, { policy: workflow.policy(), outlets, scenarios: Object.fromEntries(
          Object.entries(scenarios).map(([id, { label, expected }]) => [id, { label, expected }])) });
      }
      if (method === 'GET' && pathname === '/api/applications') return respond(res, 200, workflow.list(principal.scope));
      if (method === 'GET' && pathname === '/api/reviews') return respond(res, 200,
        workflow.list(principal.scope).filter(app => app.status === 'refer'));
      if (method === 'GET' && pathname === '/api/policies') return respond(res, 200, workflow.policies());
      if (method === 'POST' && pathname === '/api/applications') {
        requirePermission(principal, 'submit');
        return respond(res, 201, await workflow.submit(principal.subject, key(req), await readInput(req)));
      }
      if (method === 'POST' && pathname === '/api/policies') {
        requirePermission(principal, 'policy');
        return respond(res, 201, workflow.publish(principal.subject, await readInput(req)));
      }
      if (method === 'POST' && pathname === '/api/integration/mock-ticket') {
        if (!integration.mock) throw new Problem(404, 'Mock launcher is disabled');
        requirePermission(principal, 'mock');
        const { applicationId, role } = await readInput(req);
        if (applicationId != null && typeof applicationId !== 'string') throw new Problem(400, 'Invalid application ID');
        if (applicationId != null) workflow.app(applicationId);
        return respond(res, 201, { ticket: integration.mock.issue(role, applicationId ?? null) });
      }
      const appRoute = /^\/api\/applications\/(LA-[a-f0-9-]+)(?:\/(.*))?$/.exec(pathname);
      if (appRoute) {
        const [, id, action] = appRoute;
        requirePermission(principal, 'read', id);
        if (method === 'GET' && !action) return respond(res, 200, workflow.detail(id));
        const evidence = /^assessments\/([a-f0-9-]+)\/evidence$/.exec(action ?? '');
        if (method === 'GET' && evidence) {
          const assessment = workflow.displayAssessment(workflow.assessment(evidence[1], id));
          return respond(res, 200, assessment.graph);
        }
        if (method === 'POST' && ['retry', 'reassess', 'replay', 'resume'].includes(action)) {
          requirePermission(principal, 'assess', id);
          const { assessmentId } = await readInput(req);
          const result = action === 'resume' ? await workflow.resume(id, assessmentId) :
            await workflow.assess(id, key(req), action, assessmentId);
          return respond(res, 200, result);
        }
        if (method === 'POST' && action === 'review') {
          requirePermission(principal, 'review', id);
          const { assessmentId, decision, reason } = await readInput(req);
          return respond(res, 201, workflow.review(id, assessmentId, principal.subject, decision, reason));
        }
      }
      throw new Problem(404, 'Endpoint not found');
    } catch (error) {
      if (!(error instanceof Problem)) log(error);
      if (!res.headersSent) respond(res, error instanceof Problem ? error.status : 500,
        { error: error instanceof Problem ? error.message : 'The workspace could not complete the request.' });
      else res.end();
    }
  });
}

function sessionCookie(req) {
  return /(?:^|; )loan_session=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const graph = await openAuraGraph();
  const port = Number(process.env.PORT ?? 8484);
  const path = resolve(process.env.LOAN_DB ?? './data/loan.sqlite');
  mkdirSync(dirname(path), { recursive: true });
  const workflow = new Workflow(path, graph);
  const mode = process.env.LOAN_INTEGRATION ?? 'disabled';
  if (!['disabled', 'mock'].includes(mode)) throw new Error('LOAN_INTEGRATION must be disabled or mock');
  const integration = createIntegration({ enabled: mode === 'mock', provider: mode === 'mock' ? new MockIdentityProvider() : null });
  const passwords = {
    A1: process.env.LOAN_OPERATOR_PASSWORD || demoPasswords.A1,
    A2: process.env.LOAN_REVIEWER_PASSWORD || demoPasswords.A2
  };
  const server = createLoanServer({ workflow, integration, passwords }).listen(port, '127.0.0.1', () => {
    console.log('TraceLane workspace http://127.0.0.1:' + port);
    console.log('Integration adapter: ' + mode);
    console.log('Graph configured for AuraDB via the Neo4j JavaScript driver');
  });
  const stop = () => server.close(async () => {
    await graph.close();
    workflow.db.close();
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
