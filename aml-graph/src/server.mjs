import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './gen.mjs';
import { MemoryGraph } from './memory.mjs';
import { Neo4jGraph, auraConfig } from './neo4j.mjs';
import { P, DAY, TYPOLOGIES, OUTCOMES, alertId, runDetection } from './detect.mjs';
import * as Q from './cypher.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const httpError = (code, message) => Object.assign(new Error(message), { code });

export async function createApp({ forceMemory = false, quiet = false } = {}) {
  const ds = generate();
  const cfg = forceMemory ? null : auraConfig();
  const state = { engine: cfg ? 'neo4j' : 'memory', ready: false, job: { state: 'idle', message: '' }, error: null, lastRun: null };
  let graph;
  const log = (...a) => { if (!quiet) console.log(...a); };

  if (cfg) {
    try {
      graph = await Neo4jGraph.connect(cfg);
      log('Connected to Neo4j at', new URL(cfg.uri).hostname);
      state.ready = await graph.ready();
    } catch (e) { state.error = 'Could not connect to Neo4j: ' + e.message; log(state.error); graph = null; }
  } else { graph = await new MemoryGraph().load(ds); state.ready = true; }

  const needGraph = () => {
    if (!graph) throw httpError(503, state.error ?? 'Graph engine unavailable');
    if (!state.ready) throw httpError(409, 'The graph is empty. Load the demo data first.');
  };
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const body = req => new Promise((ok, no) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 1e5) no(httpError(413, 'Request too large')); });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(httpError(400, 'Invalid JSON')); } });
  });

  async function fullLoad() {
    try {
      state.job = { state: 'running', message: 'Starting…' };
      await graph.load(ds, m => { state.job.message = m; });
      state.ready = true; state.lastRun = null;
      state.job = { state: 'done', message: 'Ready' };
    } catch (e) { state.job = { state: 'error', message: e.message }; log('Load failed:', e); }
  }

  /** Compare what is in the graph with what the generator planted. */
  async function scorecard() {
    const found = new Set((await graph.listAlerts()).map(a => a.id));
    const planted = ds.truth.filter(t => !t.decoy), decoys = ds.truth.filter(t => t.decoy);
    const idOf = t => alertId(t.typology, t.key);
    const known = new Set(ds.truth.map(idOf));
    return {
      planted: planted.length, found: planted.filter(t => found.has(idOf(t))).length,
      missed: planted.filter(t => !found.has(idOf(t))).map(t => ({ typology: t.typology, key: t.key })),
      decoys: decoys.length, decoysFlagged: decoys.filter(t => found.has(idOf(t))).map(t => ({ typology: t.typology, key: t.key, note: t.note })),
      unexplained: [...found].filter(id => !known.has(id))
    };
  }

  const routes = {
    'GET /api/status': async () => ({
      engine: state.engine, ready: state.ready, error: state.error, job: state.job, lastRun: state.lastRun,
      counts: state.ready && graph ? await graph.counts() : null, asOf: ds.asOf,
      database: cfg ? new URL(cfg.uri).hostname : null
    }),
    'POST /api/admin/load': async () => {
      if (!graph) throw httpError(503, state.error ?? 'No graph engine');
      if (state.job.state === 'running') return state.job;
      fullLoad(); return { started: true };
    },
    'POST /api/detect': async req => {
      needGraph();
      const { daysBack = 0 } = await body(req);
      const back = Math.max(0, Math.min(400, Number(daysBack) || 0));
      const asOf = ds.asOf - back * DAY, t0 = performance.now();
      const alerts = await runDetection(graph, asOf);
      state.lastRun = { asOf, daysBack: back, ms: Math.round(performance.now() - t0), alerts: alerts.length, at: new Date().toISOString() };
      return state.lastRun;
    },
    'POST /api/reset': async () => { needGraph(); await graph.resetAlerts(); state.lastRun = null; return { ok: true }; },
    'GET /api/alerts': async (req, url) => { needGraph(); return { alerts: await graph.listAlerts(url.searchParams.get('status') || null) }; },
    'GET /api/truth': async () => { needGraph(); return scorecard(); },
    'GET /api/queries': async () => ({
      params: P,
      typologies: Object.entries(TYPOLOGIES).map(([id, t]) => ({ id, ...t, cypher: Q.DETECTIONS[id] }))
    })
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const key = req.method + ' ' + url.pathname;
      if (routes[key]) return json(res, 200, await routes[key](req, url));
      let m;
      if ((m = url.pathname.match(/^\/api\/alerts\/([^/]+)(\/decision)?$/))) {
        needGraph();
        const id = decodeURIComponent(m[1]);
        if (req.method === 'GET' && !m[2]) {
          const out = await graph.alert(id);
          return out ? json(res, 200, out) : json(res, 404, { error: 'Alert not found' });
        }
        if (req.method === 'POST' && m[2]) {
          const b = await body(req), outcome = String(b.outcome ?? ''), reason = String(b.reason ?? '').trim().slice(0, 500), by = String(b.by ?? '').trim().slice(0, 40);
          if (!OUTCOMES[outcome]) throw httpError(400, 'Outcome must be one of: ' + Object.keys(OUTCOMES).join(', '));
          if (reason.length < 5) throw httpError(400, 'Record a reason of at least 5 characters.');
          if (!by) throw httpError(400, 'Say who is making the decision.');
          if (!(await graph.decide(id, { outcome, reason, by }))) return json(res, 404, { error: 'Alert not found' });
          return json(res, 200, await graph.alert(id));
        }
      }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? '/index.html' : url.pathname;
        const path = normalize(join(root, 'public', file));
        if (!path.startsWith(join(root, 'public')) || !existsSync(path)) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path));
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { json(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message }); if (!e.code) log(e); }
  });
  return { server, graph: () => graph, ds, state, close: async () => { server.close(); await graph?.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp();
  const port = +process.env.PORT || 8700;
  app.server.listen(port, '127.0.0.1', () => console.log(`AML Graph on http://127.0.0.1:${port}  (engine: ${app.state.engine})`));
}
