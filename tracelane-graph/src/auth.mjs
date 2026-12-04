// Sign-in for deployments that must not trust a browser header. Two modes:
//  - demo (default): the "acting as" selector sends an x-user header. Fine on a laptop, never for a shared server.
//  - required (TRACELANE_AUTH=required): people sign in with a password, get a short-lived session token, and every /api call
//    needs it. The x-user header is ignored. Passwords are stored only as scrypt hashes in a users file that stays out of Git.
// Real deployments replace this with the bank's SSO (OIDC or SAML); the roles and the four-eyes rules stay the same.
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { USERS, userOf as demoUser } from './cases.mjs';

const ROLES = new Set(['analyst', 'approver', 'compliance_officer']);
export const MIN_PASSWORD = 12;
const err = (code, msg) => Object.assign(new Error(msg), { code });

export function hashPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored ?? '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'hex'), got = scryptSync(String(pw ?? ''), Buffer.from(salt, 'hex'), want.length);
  return want.length === got.length && timingSafeEqual(want, got);
}
const DUMMY = hashPassword('not-a-real-password-just-for-timing');

export function loadUsers(path) {
  if (!path || !existsSync(path)) throw new Error('Sign-in is required but no users file was found. Create one with scripts/add-user.mjs.');
  const list = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(list) || !list.length) throw new Error('The users file is empty.');
  for (const u of list) if (!u.id || !u.name || !ROLES.has(u.role) || !String(u.hash).startsWith('scrypt$')) throw new Error(`Bad user record: ${u.id ?? '(no id)'}`);
  return list;
}

export class Auth {
  constructor({ required = false, users = [], ttlMs = 8 * 3600e3, maxFails = 5, lockMs = 15 * 60e3, clock = Date.now } = {}) {
    Object.assign(this, { required, users, ttlMs, maxFails, lockMs, clock }); this.sessions = new Map(); this.fails = new Map();
  }
  static fromEnv(env, usersPath) {
    const required = env.TRACELANE_AUTH === 'required';
    return new Auth({ required, users: required ? loadUsers(env.TRACELANE_USERS_FILE || usersPath) : [] });
  }
  list() { return this.required ? [] : USERS; }
  login(id, password) {
    const key = String(id ?? '').toLowerCase().slice(0, 64), f = this.fails.get(key), now = this.clock();
    if (f && f.until > now) throw err(429, 'Too many failed attempts. Try again later.');
    const u = this.users.find(x => x.id.toLowerCase() === key), ok = verifyPassword(password, u ? u.hash : DUMMY) && !!u;
    if (!ok) {
      const n = (f && f.until === 0 ? f.n : 0) + 1;
      this.fails.set(key, { n, until: n >= this.maxFails ? now + this.lockMs : 0 });
      throw err(401, 'Wrong user or password');
    }
    this.fails.delete(key);
    const token = randomBytes(32).toString('base64url'), user = { id: u.id, name: u.name, role: u.role };
    this.sessions.set(token, { user, exp: now + this.ttlMs });
    return { token, user };
  }
  logout(token) { this.sessions.delete(token); }
  // the signed-in person for this request, or null
  userOf(req) {
    if (!this.required) return demoUser(req.headers['x-user']);
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? ''), s = m && this.sessions.get(m[1]);
    if (!s) return null;
    if (s.exp <= this.clock()) { this.sessions.delete(m[1]); return null; }
    return s.user;
  }
  tokenOf(req) { return /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null; }
}
