// The model behind every AI feature: OpenAI or Amazon Bedrock, chosen by TRACELANE_AI (off | openai | bedrock). Default off.
// Both are external services: prompts leave this process. The data in this build is synthetic. Before real data, use a bank-approved
// endpoint (OPENAI_BASE_URL for an approved gateway, or Bedrock in an approved region) and get the confidentiality question answered:
// STR content is confidential (BNM/RH/PD 030-14 paras 22.2.9 and 23.1). With sign-in required, an external model is refused
// unless TRACELANE_AI_ALLOW_EXTERNAL=yes says someone decided that on purpose.
//
//   openai:  OPENAI_API_KEY, OPENAI_MODEL (required, no default so a retired name cannot be used by accident), optional OPENAI_BASE_URL
//   bedrock: AWS_REGION, BEDROCK_MODEL_ID (required), and either AWS_BEARER_TOKEN_BEDROCK or AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY
//            (+ AWS_SESSION_TOKEN). Uses the Converse API, so any Bedrock text model that supports it works.
// Keys are read from the environment only. They are never logged, returned by the API or put in an error message.
import { createHash, createHmac } from 'node:crypto';

const sha256 = d => createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
export const signingKey = (secret, date, region, service) => hmac(hmac(hmac(hmac('AWS4' + secret, date), region), service), 'aws4_request');

/** AWS Signature Version 4 for a JSON POST. Returns the headers to send. `path` is the path as sent (already percent-encoded once). */
export function sigv4({ host, path, body, region, service = 'bedrock', accessKey, secretKey, token = null, now = new Date() }) {
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), date = amz.slice(0, 8);
  const canonPath = path.split('/').map(s => encodeURIComponent(s)).join('/');   // non-S3 services encode the path twice
  const headers = { 'content-type': 'application/json', host, 'x-amz-date': amz, ...(token ? { 'x-amz-security-token': token } : {}) };
  const names = Object.keys(headers).sort(), signed = names.join(';');
  const canonical = ['POST', canonPath, '', ...names.map(n => `${n}:${headers[n]}`), '', signed, sha256(body)].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`, sts = ['AWS4-HMAC-SHA256', amz, scope, sha256(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(secretKey, date, region, service)).update(sts).digest('hex');
  const { host: _h, ...send } = headers;
  return { ...send, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}

const fail = (what, r, text) => new Error(`${what} returned ${r.status}${text ? ': ' + String(text).replace(/\s+/g, ' ').slice(0, 200) : ''}`);
const TIMEOUT_MS = 45000;

export function openaiProvider(env, fetchFn = fetch) {
  const key = env.OPENAI_API_KEY, model = env.OPENAI_MODEL?.trim();
  if (!key) throw new Error('TRACELANE_AI=openai needs OPENAI_API_KEY.');
  if (!model) throw new Error('TRACELANE_AI=openai needs OPENAI_MODEL (a model your account can use). There is no default.');
  const base = (env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  return {
    name: 'openai', model, host: new URL(base).hostname,
    async generate(prompt, { system = '', maxTokens = 1200 } = {}) {
      const r = await fetchFn(base + '/chat/completions', { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model, max_completion_tokens: maxTokens, messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }] }) });
      if (!r.ok) throw fail('OpenAI', r, await r.text().catch(() => ''));
      const j = await r.json(), t = j.choices?.[0]?.message?.content;
      if (typeof t !== 'string' || !t.trim()) throw new Error('OpenAI returned no text');
      return t;
    }
  };
}

export function bedrockProvider(env, fetchFn = fetch, clock = () => new Date()) {
  const region = env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim(), model = env.BEDROCK_MODEL_ID?.trim(), bearer = env.AWS_BEARER_TOKEN_BEDROCK;
  if (!region) throw new Error('TRACELANE_AI=bedrock needs AWS_REGION.');
  if (!model) throw new Error('TRACELANE_AI=bedrock needs BEDROCK_MODEL_ID. There is no default.');
  const ak = env.AWS_ACCESS_KEY_ID, sk = env.AWS_SECRET_ACCESS_KEY;
  if (!bearer && !(ak && sk)) throw new Error('TRACELANE_AI=bedrock needs AWS_BEARER_TOKEN_BEDROCK, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.');
  const host = `bedrock-runtime.${region}.amazonaws.com`, path = `/model/${encodeURIComponent(model)}/converse`;
  return {
    name: 'bedrock', model, host,
    async generate(prompt, { system = '', maxTokens = 1200 } = {}) {
      const body = JSON.stringify({ messages: [{ role: 'user', content: [{ text: prompt }] }], ...(system ? { system: [{ text: system }] } : {}), inferenceConfig: { maxTokens, temperature: 0 } });
      const headers = bearer ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer } : sigv4({ host, path, body, region, accessKey: ak, secretKey: sk, token: env.AWS_SESSION_TOKEN || null, now: clock() });
      const r = await fetchFn('https://' + host + path, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), headers, body });
      if (!r.ok) throw fail('Bedrock', r, await r.text().catch(() => ''));
      const j = await r.json(), t = (j.output?.message?.content ?? []).map(c => c.text ?? '').join('');
      if (!t.trim()) throw new Error('Bedrock returned no text');
      return t;
    }
  };
}

/** Reads TRACELANE_AI. Returns null when off. A bad or incomplete setting throws, so a mistake never looks like "AI off". */
export function aiFromEnv(env = process.env, { authRequired = false, fetchFn = fetch } = {}) {
  const which = (env.TRACELANE_AI?.trim().toLowerCase() || 'off');
  if (which === 'off') return null;
  if (!['openai', 'bedrock'].includes(which)) throw new Error(`TRACELANE_AI=${which} is not valid. Use one of: off, openai, bedrock.`);
  if (authRequired && env.TRACELANE_AI_ALLOW_EXTERNAL?.trim().toLowerCase() !== 'yes')
    throw new Error('Sign-in is required, so this looks like real use, and an external AI service would receive case details. Set TRACELANE_AI_ALLOW_EXTERNAL=yes only if that has been approved.');
  return which === 'openai' ? openaiProvider(env, fetchFn) : bedrockProvider(env, fetchFn);
}
