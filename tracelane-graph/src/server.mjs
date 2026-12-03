import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './gen.mjs';
import { MemoryGraph } from './memory.mjs';
import { Neo4jGraph, auraConfig, describeTarget } from './neo4j.mjs';
import { Auth } from './auth.mjs';
import { describeModel } from './model.mjs';
import { SqlBaseline, SQL_TEXT } from './sqlbaseline.mjs';
import { assess, runAnalysis, sweep } from './analysis.mjs';
import { REVIEW_AT, HUB_LIMIT, policy } from './decision.mjs';
import { CaseLog } from './cases.mjs';
import { addNoise } from './noise.mjs';
import { resolveDataset, mkEntity } from './resolve.mjs';
import { factsFor, narrate } from './narrative.mjs';
import { analyseDealers } from './dealers.mjs';
import { generateMule, analyseMule, mulefacts, narrateMule } from './mule.mjs';
import * as Q from './cypher.mjs';
import { generate as generateAml } from './aml/gen.mjs';
import { MemoryGraph as AmlGraph } from './aml/memory.mjs';
import { P as AML_P, DAY as AML_DAY, TYPOLOGIES as AML_TYPES, alertId as amlAlertId, runDetection as runAml } from './aml/detect.mjs';
import * as AQ from './aml/cypher.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cachePath = join(root, 'data', 'analysis.json');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export async function createApp({ forceMemory = false, quiet = false, messy = true, casesPath = join(root, 'data', 'cases.jsonl'), auth = Auth.fromEnv(process.env, join(root, 'data', 'users.json')) } = {}) {
  // The portfolio is written the way a real lender's data is (mixed formats, abbreviations, typos); entity resolution
  // cleans it before it reaches the graph and the SQL baseline.
  const generated = generate(), { ds, report: resolution, resolve } = resolveDataset(messy ? addNoise(generated) : generated);
  const byId = new Map(ds.apps.map(a => [a.id, a]));
  const sql = new SqlBaseline().load(ds);
  const cfg = forceMemory ? null : auraConfig();
  const cases = new CaseLog(casesPath);
  const muleData = generateMule(ds.asOf), mule = analyseMule(muleData), netById = new Map(mule.nets.map(n => [n.id, n]));
  // Typology alerts (structuring, circular flow, layering, mule account, sanctions exposure, hidden ownership, shared identifier ring),
  // ported from the earlier aml-graph build. Runs on the in-memory engine, computed on first use and cached per replay date.
  // Alert status and decisions live in the case log, not here.
  const AML_DAYS = [0, 30, 60, 90]; let amlDs; const amlRuns = new Map();
  async function amlRun(days) {
    if (!AML_DAYS.includes(days)) throw Object.assign(new Error('Replay date must be one of ' + AML_DAYS.join(', ') + ' days back'), { code: 400 });
    amlDs ??= generateAml();
    if (!amlRuns.has(days)) { const t0 = performance.now(), g = await new AmlGraph().load(amlDs), alerts = await runAml(g, amlDs.asOf - days * AML_DAY); amlRuns.set(days, { g, alerts, days, ms: Math.round(performance.now() - t0) }); }
    return amlRuns.get(days);
  }
  // what the generator planted against what was found: misses and false alarms stay visible
  function amlScore(run) {
    const found = new Set(run.alerts.map(a => a.id)), idOf = t => amlAlertId(t.typology, t.key), truth = amlDs.truth, planted = truth.filter(t => !t.decoy), decoys = truth.filter(t => t.decoy), known = new Set(truth.map(idOf));
    return { planted: planted.length, found: planted.filter(t => found.has(idOf(t))).length, missed: planted.filter(t => !found.has(idOf(t))).map(t => ({ typology: t.typology, note: t.note })),
      decoys: decoys.length, decoysFlagged: decoys.filter(t => found.has(idOf(t))).map(t => ({ typology: t.typology, note: t.note })), unexplained: [...found].filter(id => !known.has(id)) };
  }
  const llm = null;   // plug in an approved model here: async prompt => text. Output is rejected unless grounded in the facts.
  const state = { engine: cfg ? 'neo4j' : 'memory', ready: false, job: { state: 'idle', message: '' }, analysis: null, error: null, liveIds: new Set() };
  let graph;
  const log = (...a) => { if (!quiet) console.log(...a); };

  async function readCache() { try { return JSON.parse(await readFile(cachePath, 'utf8')); } catch { return null; } }
  async function analyse() {
    state.job = { state: 'running', message: 'Scoring connected applications…' };
    const out = await runAnalysis(graph, ds, { onProgress: (n, total) => { state.job.message = `Scoring connected applications ${n}/${total}`; } });
    state.analysis = { backtest: out.backtest, rings: out.rings, generatedAt: new Date().toISOString() };
    state.sweep = null; state.dealers = null;
    if (state.engine === 'neo4j') { await mkdir(join(root, 'data'), { recursive: true }); await writeFile(cachePath, JSON.stringify(state.analysis)); }
    state.job = { state: 'done', message: 'Ready' };
  }
  async function fullLoad() {
    try {
      state.job = { state: 'running', message: 'Starting…' };
      await graph.load(ds, m => { state.job.message = m; });
      await analyse();
      state.ready = true;
    } catch (e) { state.job = { state: 'error', message: e.message }; log('Load failed:', e); }
  }

  if (cfg) {
    try {
      graph = await Neo4jGraph.connect(cfg);
      log('Connected to Neo4j at', new URL(cfg.uri).hostname);
      if (await graph.ready()) {
        state.ready = true; state.analysis = await readCache();
        if (!state.analysis) analyse().catch(e => { state.job = { state: 'error', message: e.message }; });
      }
    } catch (e) { state.error = 'Could not connect to Neo4j: ' + e.message; log(state.error); graph = null; }
  } else {
    graph = new MemoryGraph(); await graph.load(ds); await analyse(); state.ready = true;
  }

  const now = () => new Date().toISOString();
  // Browser protections on every response: no inline script, no framing, no sniffing, no referrer leakage.
  const SEC = { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin' };
  const json = (res, code, body) => { res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const body = req => new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) no(new Error('Request too large')); }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error('Invalid JSON')); } }); });
  const needGraph = () => { if (!graph) throw Object.assign(new Error(state.error ?? 'Graph engine unavailable'), { code: 503 }); if (!state.ready) throw Object.assign(new Error('The graph is empty. Load the demo data first.'), { code: 409 }); };

  const view = (a, r) => ({
    score: r.graph.score, parts: r.graph.parts, rules: r.rules, decision: r.decision, story: r.story, asOf: r.asOf,
    nearestFraudHops: r.nearestFraudHops, cluster: { size: r.signals.cluster.size, confirmedOthers: r.signals.cluster.confirmed, denseEntities: r.signals.dense.entities },
    fraudPaths: r.signals.fraud.slice(0, 5).map(f => ({ id: f.id, name: f.name, hops: f.hops, weak: f.weak, path: f.path })),
    shared: r.signals.own.map(o => ({ rel: o.rel, entity: o.entity, label: o.label, others: o.others, sample: o.sample }))
  });
  const asOfFor = (a, mode) => mode === 'submission' || a.live ? a.submittedAt : ds.asOf;

  async function applicationDetail(id) {
    const a = await graph.getApp(id); if (!a) return null;
    const [today, then] = await Promise.all([assess(graph, a, asOfFor(a, 'today')), assess(graph, a, a.submittedAt)]);
    const { phone, device, bank, address, employer, dealer, ...rest } = a;
    return { app: { ...rest, entities: { phone, device, bank, address, employer, dealer } }, today: view(a, today), atSubmission: view(a, then) };
  }

  async function compare(id, mode) {
    const a = await graph.getApp(id); if (!a) return null;
    const asOf = asOfFor(a, mode);
    const t0 = performance.now(); const paths = await graph.fraudPaths(id, asOf); const neoMs = performance.now() - t0;
    const s = sql.fraudWithin(id, asOf);
    const neo = paths.map(p => ({ id: p.id, hops: p.hops })).sort((x, y) => x.hops - y.hops || x.id.localeCompare(y.id));
    const key = l => l.map(x => x.id + ':' + x.hops).join(',');
    return { asOf, same: key(neo) === key(s.found), neo4j: { ms: neoMs, found: neo, engine: graph.kind, query: Q.FRAUD_PATHS, lines: Q.FRAUD_PATHS.split('\n').length },
      sql: { ms: s.ms, found: s.found, query: SQL_TEXT, lines: SQL_TEXT.split('\n').length } };
  }

  function liveApp(b) {
    const num = (v, d) => Number.isFinite(+v) && v !== '' && v !== null ? +v : d;
    const tag = Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1296).toString(36).toUpperCase();
    const id = 'LIVE-' + tag;
    const val = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback);
    const matches = [];
    // anything the user typed is matched against every identifier already known; blanks become new unshared identifiers
    const ent = (field, v, fresh) => {
      const raw = val(v, null); if (raw === null) return fresh;
      const r = resolve(field, raw);
      matches.push({ field, raw, label: r.entity.label, method: r.method, confidence: r.confidence, matched: r.matched });
      return r.entity;
    };
    const price = num(b.price, 80000), down = num(b.down, 16000);
    const p = '019' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
    const app = { id, name: val(b.name, 'New Applicant').slice(0, 40), income: num(b.income, 6000), commitments: num(b.commitments, 500), price, down, amount: price - down,
      term: num(b.term, 60), submittedAt: now(), fraud: false, fraudConfirmedAt: null,
      phone: ent('phone', b.phone, mkEntity('phone', p)), device: ent('device', b.device, mkEntity('device', 'DV-LIVE' + tag)), bank: ent('bank', b.bank, mkEntity('bank', 'MYLIVE' + tag)),
      address: ent('address', b.address, mkEntity('address', 'Unlisted address ' + tag)), employer: ent('employer', b.employer, mkEntity('employer', 'Self-declared employer ' + tag)), dealer: ds.dealers[0] };
    return { app, matches };
  }

  const routes = {
    'GET /api/status': async () => ({ engine: state.engine, ready: state.ready, error: state.error, job: state.job, analysis: state.analysis,
      counts: state.ready ? await graph.counts() : null, asOf: ds.asOf, reviewAt: REVIEW_AT, hubLimit: HUB_LIMIT, policy, showcase: ds.showcase,
      database: cfg ? new URL(cfg.uri).hostname : null, target: describeTarget(cfg), employers: ds.dealers.map(d => ({ id: d.id, label: d.label })) }),
    'POST /api/admin/load': async () => {
      if (!graph) throw Object.assign(new Error(state.error ?? 'No graph engine'), { code: 503 });
      if (state.job.state === 'running') return state.job;
      fullLoad(); return { started: true };
    },
    'GET /api/overview': async () => {
      needGraph(); const ov = await graph.overview(); const detail = new Map((state.analysis?.rings ?? []).map(r => [r.id, r]));
      return { ...ov, backtest: state.analysis?.backtest ?? null, rings: ov.rings.map(r => { const { members, ...d } = detail.get(r.id) ?? {}; return { ...r, ...d }; }) };
    },
    'GET /api/report/sweep': async () => {
      needGraph(); state.sweep ??= sweep(ds, await graph.pitScores());
      return { ...state.sweep, generatedAt: state.analysis?.generatedAt ?? null, apps: ds.apps.length, asOf: ds.asOf };
    },
    'GET /api/dealers': async () => { needGraph(); state.dealers ??= analyseDealers(ds, new Map((await graph.pitScores()).map(r => [r.id, r.pit])), REVIEW_AT); return { ...state.dealers, asOf: ds.asOf }; },
    'GET /api/model': async () => describeModel({ target: describeTarget(cfg), auth, llm, messy, chain: cases.verify() }),
    'GET /api/aml': async (req, url) => {
      const run = await amlRun(+url.searchParams.get('days') || 0), states = cases.amlSummary();
      return { days: run.days, ms: run.ms, asOf: amlDs.asOf - run.days * AML_DAY, replayDays: AML_DAYS, params: AML_P, chain: cases.verify(),
        types: Object.entries(AML_TYPES).map(([id, t]) => ({ id, ...t })), stats: { customers: amlDs.customers.length, accounts: amlDs.accounts.length, transfers: amlDs.transfers.length },
        alerts: (await run.g.listAlerts()).map(a => ({ ...a, status: states[a.id]?.status ?? 'open' })), score: amlScore(run) };
    },
    'GET /api/mule': async () => ({ stats: mule.stats, params: mule.params, asOf: muleData.asOf, states: cases.muleSummary(), chain: cases.verify(),
      nets: mule.nets.map(n => ({ id: n.id, size: n.size, maxScore: n.maxScore, inboundTotal: n.inboundTotal, outboundTotal: n.outboundTotal, inboundSources: n.inboundSources, outboundDestinations: n.outboundDestinations, retainedPct: n.retainedPct, firstAt: n.firstAt, lastAt: n.lastAt, spanDays: n.spanDays, signals: [...new Set(n.accounts.flatMap(a => a.signals.filter(x => x.points > 0).map(x => x.key)))] })) }),
    'GET /api/identity': async () => ({ stats: resolution.stats, total: resolution.clusters.length, clusters: resolution.clusters.slice(0, 400), flagged: cases.flaggedClusters(), messy }),
    'POST /api/identity/flag': async req => { const b = await body(req); if (!resolution.clusters.some(c => c.id === b.clusterId)) throw Object.assign(new Error('Unknown match'), { code: 400 }); cases.flag(b.clusterId, auth.userOf(req), b.reason); return { flagged: cases.flaggedClusters() }; },
    'GET /api/applications': async (req, url) => {
      needGraph(); const q = url.searchParams;
      return graph.list({ filter: q.get('filter') ?? 'flagged', q: q.get('q') ?? '', ring: q.get('ring'), limit: Math.min(100, +q.get('limit') || 50), offset: +q.get('offset') || 0 });
    },
    'POST /api/live': async req => {
      needGraph(); const { app: a, matches } = liveApp(await body(req));
      await graph.addLive(a); sql.add(a); state.liveIds.add(a.id);
      return { ...(await applicationDetail(a.id)), resolution: matches };
    },
    'POST /api/live/reset': async () => { needGraph(); await graph.resetLive(); sql.removeLive([...state.liveIds]); state.liveIds.clear(); return { ok: true }; }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const key = req.method + ' ' + url.pathname;
      if (url.pathname.startsWith('/api/')) {
        if (key === 'GET /api/auth') return json(res, 200, { required: auth.required, user: auth.userOf(req) });
        if (key === 'POST /api/login') { if (!auth.required) return json(res, 400, { error: 'Sign-in is not enabled' }); const b = await body(req); return json(res, 200, auth.login(b.id, b.password)); }
        if (key === 'POST /api/logout') { auth.logout(auth.tokenOf(req)); return json(res, 200, { ok: true }); }
        if (auth.required && !auth.userOf(req)) return json(res, 401, { error: 'Sign in to continue' });
      }
      if (routes[key]) return json(res, 200, await routes[key](req, url));
      let m;
      if (url.pathname === '/api/cases' && req.method === 'GET') return json(res, 200, { users: auth.required ? [auth.userOf(req)] : auth.list(), cases: cases.summary(), chain: cases.verify() });
      if ((m = url.pathname.match(/^\/api\/mule\/(NET-\d+)(\/review|\/str)?$/))) {
        const n = netById.get(m[1]); if (!n) return json(res, 404, { error: 'Network not found' });
        const user = auth.userOf(req), cid = 'MULE:' + n.id;
        if (!m[2] && req.method === 'GET') return json(res, 200, { net: n, state: cases.muleState(n.id), events: cases.forCase(cid), chain: cases.verify(), asOf: muleData.asOf, params: mule.params });
        if (m[2] === '/review' && req.method === 'POST') {
          const b = await body(req);
          cases.muleReview(n.id, user, b.action, b.reason, { maxScore: n.maxScore, accounts: n.accounts.map(a => a.id), inboundTotal: n.inboundTotal, outboundTotal: n.outboundTotal });
          return json(res, 200, { state: cases.muleState(n.id), events: cases.forCase(cid), chain: cases.verify() });
        }
        if (m[2] === '/str' && req.method === 'POST') {
          if (!user) return json(res, 401, { error: 'Choose who you are acting as' });
          const out = await narrateMule(mulefacts(n, muleData.asOf), { generate: llm });
          cases.logSummary(cid, user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok, kind: 'str_draft' });
          return json(res, 200, out);
        }
      }
      if ((m = url.pathname.match(/^\/api\/aml\/([^/]+)(\/review)?$/))) {
        let id; try { id = decodeURIComponent(m[1]); } catch { return json(res, 400, { error: 'Bad alert id' }); }
        const days = +url.searchParams.get('days') || 0, run = await amlRun(days), d = await run.g.alert(id);
        if (!d) return json(res, 404, { error: 'Alert not found' });
        const cid = 'AML:' + id, now_ = () => ({ state: cases.amlState(id), events: cases.forCase(cid), chain: cases.verify() });
        if (!m[2] && req.method === 'GET') return json(res, 200, { ...d, ...now_(), cypher: AQ.DETECTIONS[d.alert.typology], params: AML_P, days });
        if (m[2] && req.method === 'POST') {
          const b = await body(req);
          cases.amlReview(id, auth.userOf(req), b.action, b.reason, { typology: d.alert.typology, score: d.alert.score, total: d.alert.total ?? null });
          return json(res, 200, now_());
        }
      }
      if (url.pathname === '/api/audit' && req.method === 'GET') {
        const n = Math.min(500, +url.searchParams.get('limit') || 100);
        return json(res, 200, { chain: cases.verify(), total: cases.events.length, events: cases.events.slice(-n).reverse() });
      }
      if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/cases\/([\w-]+)\/summary$/))) {
        needGraph(); const d = await applicationDetail(m[1]); if (!d) return json(res, 404, { error: 'Application not found' });
        const user = auth.userOf(req), f = factsFor(d.app, d.today), out = await narrate(f, { generate: llm });
        cases.logSummary(m[1], user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok });
        return json(res, 200, { ...out, facts: undefined });
      }
      if ((m = url.pathname.match(/^\/api\/cases\/([\w-]+)(\/decision|\/approval|\/reopen)?$/))) {
        needGraph();
        const [, id, act] = m, user = auth.userOf(req);
        if (!act && req.method === 'GET') {
          const d = await applicationDetail(id); if (!d) return json(res, 404, { error: 'Application not found' });
          return json(res, 200, { app: d.app, today: d.today, state: cases.state(id), events: cases.forCase(id), chain: cases.verify(), generatedAt: now() });
        }
        if (act && req.method === 'POST') {
          const b = await body(req);
          if (act === '/decision') {
            const d = await applicationDetail(id); if (!d) return json(res, 404, { error: 'Application not found' });
            const t = d.today, snapshot = { recommended: t.decision.decision, summary: t.decision.summary, score: t.score, reviewAt: REVIEW_AT, ruleDecision: t.rules.decision, parts: t.parts, story: t.story, asOf: t.asOf, nearestFraudHops: t.nearestFraudHops, cluster: t.cluster, checks: t.rules.checks };
            cases.decide(id, user, b.decision, b.reason, snapshot);
          } else if (act === '/approval') cases.approve(id, user, !!b.approved, b.reason);
          else cases.reopen(id, user, b.reason);
          return json(res, 200, { state: cases.state(id), events: cases.forCase(id), chain: cases.verify() });
        }
      }
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/applications\/([\w-]+)(\/graph|\/compare)?$/))) {
        needGraph();
        const [, id, sub] = m, mode = url.searchParams.get('asOf') === 'submission' ? 'submission' : 'today';
        let out;
        if (!sub) out = await applicationDetail(id);
        else if (sub === '/compare') out = await compare(id, mode);
        else { const a = await graph.getApp(id); out = a && await graph.subgraph(id, asOfFor(a, mode)); }
        return out ? json(res, 200, out) : json(res, 404, { error: 'Application not found' });
      }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? '/index.html' : url.pathname;
        const path = normalize(join(root, 'public', file));
        if (!path.startsWith(join(root, 'public')) || !existsSync(path)) { res.writeHead(404, SEC); return res.end('Not found'); }
        res.writeHead(200, { ...SEC, 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path));
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { json(res, [400, 401, 403, 409, 429, 503].includes(e.code) ? e.code : 500, { error: e.message }); if (!e.code) log(e); }
  });
  return { server, graph: () => graph, ds, state, cases, auth, close: async () => { server.close(); await graph?.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const port = +process.env.PORT || 8600;
  const host = process.env.HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && !app.auth.required) { console.error('Refusing to listen on ' + host + ' in demo mode. Set TRACELANE_AUTH=required first.'); process.exit(1); }
  app.server.listen(port, host, () => console.log(`TraceLane Graph on http://${host}:${port}  (engine: ${app.state.engine}, sign-in: ${app.auth.required ? 'required' : 'demo'})`));
}
