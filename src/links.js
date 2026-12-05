// Linked apps: other myHearth services a person can connect to their Meditrak
// account, such as the label printing service.
//
// Linking is a small OAuth 2 authorization-code flow (with PKCE) where
// Meditrak is the authorization server:
//
//   1. The app sends the person to GET /link/authorize?client_id=…&redirect_uri=…
//      &state=…&code_challenge=…&scope=…&subject=<their myHearth subject>.
//   2. Meditrak signs them in (myHearth single sign-on), checks that they are
//      the same myHearth user on both sides, and asks them to approve.
//   3. Meditrak redirects back with a one-time code; the app swaps it at
//      POST /api/v1/link/token (authenticated with the app's link secret) for a
//      key that reads only this person's data, with the scopes they approved.
//
// The same link lets Meditrak call the app for that person (e.g. to print a
// label): the app only accepts Meditrak's calls for people who have linked.
const crypto = require('crypto');
const config = require('./config');
const { norm } = require('./accounts');

const SCOPES = {
  'medications:read': 'See your medicines, doses and schedules',
  'labels:print': 'Print labels when you ask from Meditrak',
};

/** Registered apps. Only the label printing service for now. */
const CLIENTS = {};
if (config.labels.url && config.labels.secret.length >= 32) {
  CLIENTS.labels = {
    id: 'labels',
    name: 'Label printing',
    url: config.labels.url,
    redirectUri: `${config.labels.url}/link/meditrak/callback`,
    secret: config.labels.secret,
    scopes: ['medications:read', 'labels:print'],
  };
} else if (config.labels.url) {
  console.warn('[links] LABELS_URL is set but LABELS_LINK_SECRET is missing or shorter than 32 characters; label linking is off.');
}

const getClient = (id) => (Object.hasOwn(CLIENTS, id) ? CLIENTS[id] : null);

const CODE_TTL_MS = 2 * 60 * 1000;
const codes = new Map(); // one-time codes, in memory (Meditrak runs as one instance)

function sweep() {
  const now = Date.now();
  for (const [k, v] of codes) if (v.expires < now) codes.delete(k);
}

function issueCode({ userId, client, redirectUri, codeChallenge, scopes }) {
  sweep();
  const code = crypto.randomBytes(32).toString('base64url');
  codes.set(code, { userId, client, redirectUri, codeChallenge, scopes, expires: Date.now() + CODE_TTL_MS });
  return code;
}

/** Returns the code's grant once, or null. */
function redeemCode(code, { client, redirectUri, codeVerifier }) {
  sweep();
  const grant = typeof code === 'string' ? codes.get(code) : null;
  if (!grant) return null;
  codes.delete(code);
  if (grant.client !== client || grant.redirectUri !== redirectUri) return null;
  const challenge = crypto.createHash('sha256').update(String(codeVerifier || '')).digest('base64url');
  if (challenge !== grant.codeChallenge) return null;
  return grant;
}

/**
 * Both sides must be the same myHearth user: same subject, and the issuers
 * on the same host (each app has its own provider in authentik, so the
 * issuer paths differ). Keep the providers' "Subject mode" the same.
 */
function sameIdentity(user, subject, issuer) {
  if (!user || !subject || user.subject !== subject) return false;
  if (!issuer) return false;
  try {
    return new URL(norm(user.issuer)).host === new URL(norm(issuer)).host;
  } catch {
    return false;
  }
}

// ---------- calling the label service for a linked person ----------

class LabelsError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function labelsFetch(subject, path, { method = 'GET', body, raw = false } = {}) {
  const c = CLIENTS.labels;
  if (!c) throw new LabelsError('The label printing service is not set up.', 503);
  const headers = {
    Authorization: `Bearer ${c.secret}`,
    'X-Linked-App': 'meditrak',
    'X-On-Behalf-Of': subject,
    Accept: raw ? 'image/png, application/json' : 'application/json',
  };
  if (body) headers['Content-Type'] = 'application/json';
  if (config.labels.cfAccessClientId) {
    headers['CF-Access-Client-Id'] = config.labels.cfAccessClientId;
    headers['CF-Access-Client-Secret'] = config.labels.cfAccessClientSecret;
  }
  let res;
  try {
    res = await fetch(`${c.url}/api/v1${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(75_000),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError') throw new LabelsError('The label printing service did not respond in time.', 504);
    throw new LabelsError('Could not reach the label printing service.', 502);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new LabelsError('Cloudflare Access sent the request to a login page. Check LABELS_CF_ACCESS_CLIENT_ID and _SECRET.', 502);
  }
  const type = res.headers.get('content-type') || '';
  if (!res.ok) {
    let msg = `The label printing service responded with HTTP ${res.status}.`;
    if (type.includes('application/json')) {
      const j = await res.json().catch(() => null);
      if (j?.error) msg = typeof j.error === 'string' ? j.error : j.error.message || msg;
    }
    throw new LabelsError(msg, res.status);
  }
  if (raw) return Buffer.from(await res.arrayBuffer());
  if (!type.includes('application/json')) throw new LabelsError('The label printing service returned something unexpected.', 502);
  return res.json();
}

module.exports = { SCOPES, CLIENTS, getClient, issueCode, redeemCode, sameIdentity, labelsFetch, LabelsError };
