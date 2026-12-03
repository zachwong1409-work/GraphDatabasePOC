import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { Duplex } from 'node:stream';
import { createLoanServer } from '../server.mjs';
import { Workflow } from '../workflow.mjs';

const usernames = { operator: 'A1', reviewer: 'A2' };

export async function workspace(t, graph, integration, { tcp = process.env.LOAN_TEST_TCP === '1' } = {}) {
  const workflow = new Workflow(':memory:', graph, { onGraphError: () => {} });
  const server = createLoanServer({ workflow, integration });
  if (tcp) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  const base = tcp
    ? { url: 'http://127.0.0.1:' + server.address().port, fetcher: fetch }
    : { url: 'http://127.0.0.1:8484', fetcher: (url, options) => memoryRequest(server, url, options) };
  t.after(async () => {
    if (tcp) await new Promise(resolve => server.close(resolve));
    workflow.db.close();
  });
  return { base, workflow };
}

// Use Node's actual HTTP client, server, and parser over paired in-memory streams.
function memoryRequest(server, url, options) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: options.method, headers: { ...options.headers, Connection: 'close' },
      createConnection() {
        let clientSocket;
        let serverSocket;
        const endpoint = peer => new Duplex({
          read() {},
          write(chunk, _encoding, done) { peer().push(Buffer.from(chunk)); done(); },
          final(done) { peer().push(null); done(); }
        });
        clientSocket = endpoint(() => serverSocket);
        serverSocket = endpoint(() => clientSocket);
        server.emit('connection', serverSocket);
        return clientSocket;
      }
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers }));
      } catch (error) { reject(error); }
    });
    req.once('error', reject);
    req.end(options.body?.toString());
  });
}

export function client(base) {
  let cookie;
  const http = async (path, body, requestKey = randomUUID(), form = false) => {
    const response = await base.fetcher(base.url + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
      headers: {
        Origin: base.url, ...(cookie && { Cookie: cookie }),
        ...(body !== undefined && {
          'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', 'Idempotency-Key': requestKey
        })
      },
      ...(body !== undefined && { body: form ? new URLSearchParams(body) : JSON.stringify(body) })
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    const text = await response.text();
    return { status: response.status, headers: response.headers, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const api = (route, data, key) => http('/api' + route, data, key);
  return {
    http, api, login: role => api('/login', { username: usernames[role], password: '123' }),
    submit: (scenario, key) => api('/applications', { scenario }, key),
    detail: id => api('/applications/' + id),
    assess: (app, kind, id = app.currentAssessment, key) => api('/applications/' + app.id + '/' + kind, { assessmentId: id }, key),
    review: (app, fields = {}) => api('/applications/' + app.id + '/review', {
      assessmentId: app.currentAssessment, decision: 'decline', reason: 'Confirmed synthetic evidence', ...fields
    }),
    launch: ticket => http('/integration/ebuddy/launch', { ticket }, undefined, true)
  };
}
