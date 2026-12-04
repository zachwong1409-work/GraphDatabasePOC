// Adds or replaces a user in the users file used when TRACELANE_AUTH=required.
//   node scripts/add-user.mjs <id> "<Full name>" <analyst|approver|compliance_officer>
// The password is read from the TRACELANE_NEW_PASSWORD environment variable (not from the command line, so it does not end up
// in shell history or process listings), and only a scrypt hash is written. The file defaults to data/users.json, which is
// kept out of Git.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../src/auth.mjs';

const [id, name, role] = process.argv.slice(2), file = process.env.TRACELANE_USERS_FILE || join(fileURLToPath(new URL('..', import.meta.url)), 'data', 'users.json');
if (!id || !name || !['analyst', 'approver', 'compliance_officer'].includes(role)) { console.error('Usage: node scripts/add-user.mjs <id> "<Full name>" <analyst|approver|compliance_officer>   (password in TRACELANE_NEW_PASSWORD)'); process.exit(2); }
let hash; try { hash = hashPassword(process.env.TRACELANE_NEW_PASSWORD); } catch (e) { console.error(e.message); process.exit(2); }
const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
const next = [...list.filter(u => u.id !== id), { id, name, role, hash }];
mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
console.log(`${list.some(u => u.id === id) ? 'Updated' : 'Added'} ${id} (${role}). ${next.length} user${next.length === 1 ? '' : 's'} in ${file}`);
