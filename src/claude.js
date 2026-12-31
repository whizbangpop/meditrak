// Claude connector: lets a person link Meditrak to their own Claude account,
// so Claude can analyse their blood results on their own Claude plan.
//
// Anthropic doesn't allow other apps to sign people in to Claude or to spend
// their subscription, so the link runs the other way round: the person adds
// Meditrak to Claude as a custom connector (a remote MCP server), Claude sends
// them here to approve, and gets a read-only token for this person's data.
// Meditrak never sees any Claude credentials.
//
// Access tokens last an hour. Refresh tokens are replaced on every use. Only
// SHA-256 hashes are stored, one link per person.
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

const CLIENT_ID = 'claude';
// Codes are only ever sent here, whoever registers or starts the flow
const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = `${config.baseUrl}/mcp`;
const SCOPES = {
  'bloods:read': 'See your blood test results, dates, ranges and notes',
  'medications:read': 'See your current medicines, doses and schedules',
};

const ACCESS_MS = 60 * 60 * 1000;
const REFRESH_MS = 90 * 24 * 60 * 60 * 1000;
// A refresh whose response got lost may be retried with the old token
const REUSE_GRACE_MS = 60 * 1000;

const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');
const newToken = (prefix) => prefix + crypto.randomBytes(32).toString('base64url');

function tokenPair(scopes) {
  const access = newToken('mca_');
  const refresh = newToken('mcr_');
  const now = Date.now();
  return {
    row: { access_hash: hash(access), access_expires: now + ACCESS_MS, refresh_hash: hash(refresh), refresh_expires: now + REFRESH_MS },
    response: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: scopes },
  };
}

/** Create the person's link, replacing any earlier one. Returns the token response. */
function createLink(userId, scopes) {
  const list = scopes.join(' ');
  const { row, response } = tokenPair(list);
  db.prepare(
    `INSERT OR REPLACE INTO claude_links (user_id, scopes, access_hash, access_expires, refresh_hash, refresh_expires)
     VALUES (@user_id, @scopes, @access_hash, @access_expires, @refresh_hash, @refresh_expires)`
  ).run({ ...row, user_id: userId, scopes: list });
  return response;
}

/** Swap a refresh token for new tokens, or null. Replaying an old one ends the link. */
const refreshLink = db.transaction((token) => {
  if (typeof token !== 'string') return null;
  const h = hash(token);
  const now = Date.now();
  const link = db.prepare('SELECT * FROM claude_links WHERE refresh_hash = @h OR prev_refresh_hash = @h').get({ h });
  if (!link) return null;
  const replayed = link.refresh_hash !== h && now - link.rotated_at > REUSE_GRACE_MS;
  if (replayed || link.refresh_expires < now) {
    unlink(link.user_id);
    return null;
  }
  const { row, response } = tokenPair(link.scopes);
  const retry = link.refresh_hash !== h;
  db.prepare(
    `UPDATE claude_links SET access_hash = @access_hash, access_expires = @access_expires, refresh_hash = @refresh_hash,
       refresh_expires = @refresh_expires, prev_refresh_hash = @prev, rotated_at = @rotated WHERE user_id = @user_id`
  ).run({ ...row, user_id: link.user_id, prev: h, rotated: retry ? link.rotated_at : now });
  return response;
});

/** { userId, scopes } for a valid access token, or null */
function lookupAccess(token) {
  if (typeof token !== 'string') return null;
  const link = db.prepare('SELECT user_id, scopes FROM claude_links WHERE access_hash = ? AND access_expires > ?').get(hash(token), Date.now());
  if (!link) return null;
  db.prepare('UPDATE claude_links SET last_used_at = ? WHERE user_id = ?').run(new Date().toISOString(), link.user_id);
  return { userId: link.user_id, scopes: link.scopes.split(' ') };
}

function getLink(userId) {
  const l = db
    .prepare('SELECT scopes, created_at, last_used_at FROM claude_links WHERE user_id = ? AND refresh_expires > ?')
    .get(userId, Date.now());
  return l ? { ...l, scopeText: l.scopes.split(' ').map((s) => SCOPES[s]).filter(Boolean) } : null;
}

function unlink(userId) {
  return db.prepare('DELETE FROM claude_links WHERE user_id = ?').run(userId).changes > 0;
}

module.exports = { CLIENT_ID, REDIRECT_URI, RESOURCE, SCOPES, createLink, refreshLink, lookupAccess, getLink, unlink };
