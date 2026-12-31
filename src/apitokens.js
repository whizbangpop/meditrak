// API keys. A key looks like "mtk_" + 43 url-safe characters (256 random
// bits). Only its SHA-256 hash is stored, so a leaked database doesn't leak
// working keys; the key is shown to the user (or handed to a linked app) once.
//
// Two kinds share this table:
//  * personal keys, created by hand on the Profile page (client IS NULL),
//    which can read medicines, or for the scanner app also add stock,
//    medicines and tray doses (scanner:write);
//  * linked-app keys, issued when someone links an app such as the label
//    printing service through their myHearth account (client = the app's id),
//    with the scopes they approved.
const crypto = require('crypto');
const db = require('./db');

const PREFIX = 'mtk_';
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const DEFAULT_SCOPES = ['medications:read'];
const SCANNER_SCOPES = ['medications:read', 'scanner:write'];

function createToken(userId, name, { client = null, scopes = DEFAULT_SCOPES } = {}) {
  const token = PREFIX + crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO api_tokens (user_id, name, token_hash, client, scopes) VALUES (?, ?, ?, ?, ?)').run(
    userId,
    name,
    hash(token),
    client,
    scopes.join(' ')
  );
  return token;
}

function listTokens(userId) {
  return db
    .prepare(
      'SELECT id, name, scopes, created_at, last_used_at FROM api_tokens WHERE user_id = ? AND client IS NULL ORDER BY created_at DESC'
    )
    .all(userId);
}

function listLinks(userId) {
  return db
    .prepare(
      'SELECT id, client, name, scopes, created_at, last_used_at FROM api_tokens WHERE user_id = ? AND client IS NOT NULL ORDER BY created_at DESC'
    )
    .all(userId);
}

function hasLink(userId, client) {
  return !!db.prepare('SELECT 1 FROM api_tokens WHERE user_id = ? AND client = ?').get(userId, client);
}

function revokeToken(userId, id) {
  return db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

function revokeLink(userId, client) {
  return db.prepare('DELETE FROM api_tokens WHERE user_id = ? AND client = ?').run(userId, client).changes > 0;
}

/** Revoke a linked app's key, presented by that app. */
function revokeByToken(token, client) {
  if (typeof token !== 'string') return false;
  return db.prepare('DELETE FROM api_tokens WHERE token_hash = ? AND client = ?').run(hash(token), client).changes > 0;
}

/** { userId, client, scopes } for a valid key, or null. Records when it was last used. */
function lookupToken(token) {
  if (typeof token !== 'string' || !token.startsWith(PREFIX) || token.length > 100) return null;
  const row = db.prepare('SELECT id, user_id, client, scopes FROM api_tokens WHERE token_hash = ?').get(hash(token));
  if (!row) return null;
  db.prepare("UPDATE api_tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(row.id);
  const scopes = row.scopes ? row.scopes.split(' ').filter(Boolean) : DEFAULT_SCOPES;
  return { userId: row.user_id, client: row.client, scopes };
}

/** Returns the user id the key belongs to, or null. */
function userForToken(token) {
  return lookupToken(token)?.userId ?? null;
}

module.exports = {
  SCANNER_SCOPES,
  createToken,
  listTokens,
  listLinks,
  hasLink,
  revokeToken,
  revokeLink,
  revokeByToken,
  lookupToken,
  userForToken,
};
