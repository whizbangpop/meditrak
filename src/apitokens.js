// Read-only API keys. A key looks like "mtk_" + 43 url-safe characters
// (256 random bits). Only its SHA-256 hash is stored, so a leaked database
// doesn't leak working keys; the key is shown to the user once.
const crypto = require('crypto');
const db = require('./db');

const PREFIX = 'mtk_';
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

function createToken(userId, name) {
  const token = PREFIX + crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO api_tokens (user_id, name, token_hash) VALUES (?, ?, ?)').run(userId, name, hash(token));
  return token;
}

function listTokens(userId) {
  return db
    .prepare('SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId);
}

function revokeToken(userId, id) {
  return db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

/** Returns the user id the key belongs to, or null. Records when it was last used. */
function userForToken(token) {
  if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 100) return null;
  const row = db.prepare('SELECT id, user_id FROM api_tokens WHERE token_hash = ?').get(hash(token));
  if (!row) return null;
  db.prepare("UPDATE api_tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(row.id);
  return row.user_id;
}

module.exports = { createToken, listTokens, revokeToken, userForToken };
