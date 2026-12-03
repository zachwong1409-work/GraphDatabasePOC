import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './gen.mjs';
import { MemoryGraph } from './memory.mjs';
import { Neo4jGraph, auraConfig } from './neo4j.mjs';
import { SqlBaseline, SQL_TEXT } from './sqlbaseline.mjs';
import { assess, runAnalysis } from './analysis.mjs';
import { REVIEW_AT, HUB_LIMIT, policy } from './decision.mjs';
import * as Q from './cypher.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cachePath = join(root, 'data', 'analysis.json');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export async function createApp({ forceMemory = false, quiet = false } = {}) {
  const ds = generate();
  const byId = new Map(ds.apps.map(a => [a.id, a]));
  const sql = new SqlBaseline().load(ds);
  const cfg = forceMemory ? null : auraConfig();
  const state = { engine: cfg ? 'neo4j' : 'memory', ready: false, job: { state: 'idle', message: '' }, analysis: null, error: null, liveIds: new Set() };
  let graph;
  const log = (...a) => { if (!quiet) console.log(...a); };

  async function readCache() { try { return JSON.parse(await readFile(cachePath, 'utf8')); } catch { return null; } }
  async function analyse() {
    state.job = { state: 'running', message: 'Scoring connected applications…' };
    const out = await runAnalysis(graph, ds, { onProgress: (n, total) => { state.job.message = `Scoring connected applications ${n}/${total}`; } });
    state.analysis = { backtest: out.backtest, rings: out.rings, generatedAt: new Date().toISOString() };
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
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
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

  const entityOf = (kind, value, label) => ({ id: kind + ':' + value, label });
  function liveApp(b) {
    const num = (v, d) => Number.isFinite(+v) && v !== '' && v !== null ? +v : d;
    const tag = Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1296).toString(36).toUpperCase();
    const id = 'LIVE-' + tag;
    const val = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback);
    const p = val(b.phone, '019' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0'));
    const d = val(b.device, 'DV-LIVE' + tag);
    const k = val(b.bank, 'MYLIVE' + tag);
    const addr = val(b.address, 'Unlisted address ' + tag);
    const emp = val(b.employer, 'Self-declared employer ' + tag);
    const price = num(b.price, 80000), down = num(b.down, 16000);
    return { id, name: val(b.name, 'New Applicant').slice(0, 40), income: num(b.income, 6000), commitments: num(b.commitments, 500), price, down, amount: price - down,
      term: num(b.term, 60), submittedAt: now(), fraud: false, fraudConfirmedAt: null,
      phone: { id: 'phone:' + p, label: 'Phone •••• ' + p.slice(-4) }, device: { id: 'device:' + d, label: 'Device ' + d }, bank: { id: 'bank:' + k, label: 'Acct •••• ' + k.slice(-4) },
      address: { id: 'addr:' + addr, label: addr }, employer: { id: 'emp:' + emp, label: emp }, dealer: ds.dealers[0] };
  }

  const routes = {
    'GET /api/status': async () => ({ engine: state.engine, ready: state.ready, error: state.error, job: state.job, analysis: state.analysis,
      counts: state.ready ? await graph.counts() : null, asOf: ds.asOf, reviewAt: REVIEW_AT, hubLimit: HUB_LIMIT, policy, showcase: ds.showcase,
      database: cfg ? new URL(cfg.uri).hostname : null, employers: ds.dealers.map(d => ({ id: d.id, label: d.label })) }),
    'POST /api/admin/load': async () => {
      if (!graph) throw Object.assign(new Error(state.error ?? 'No graph engine'), { code: 503 });
      if (state.job.state === 'running') return state.job;
      fullLoad(); return { started: true };
    },
    'GET /api/overview': async () => {
      needGraph(); const ov = await graph.overview(); const detail = new Map((state.analysis?.rings ?? []).map(r => [r.id, r]));
      return { ...ov, backtest: state.analysis?.backtest ?? null, rings: ov.rings.map(r => { const { members, ...d } = detail.get(r.id) ?? {}; return { ...r, ...d }; }) };
    },
    'GET /api/applications': async (req, url) => {
      needGraph(); const q = url.searchParams;
      return graph.list({ filter: q.get('filter') ?? 'flagged', q: q.get('q') ?? '', ring: q.get('ring'), limit: Math.min(100, +q.get('limit') || 50), offset: +q.get('offset') || 0 });
    },
    'POST /api/live': async req => {
      needGraph(); const a = liveApp(await body(req));
      await graph.addLive(a); sql.add(a); state.liveIds.add(a.id);
      return applicationDetail(a.id);
    },
    'POST /api/live/reset': async () => { needGraph(); await graph.resetLive(); sql.removeLive([...state.liveIds]); state.liveIds.clear(); return { ok: true }; }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const key = req.method + ' ' + url.pathname;
      if (routes[key]) return json(res, 200, await routes[key](req, url));
      let m;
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
        if (!path.startsWith(join(root, 'public')) || !existsSync(path)) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path));
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { json(res, e.code === 503 || e.code === 409 ? e.code : 500, { error: e.message }); if (!e.code) log(e); }
  });
  return { server, graph: () => graph, ds, state, close: async () => { server.close(); await graph?.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const port = +process.env.PORT || 8600;
  app.server.listen(port, '127.0.0.1', () => console.log(`TraceLane Graph on http://127.0.0.1:${port}  (engine: ${app.state.engine})`));
}
