// JSON API for other apps. Three parts:
//  * /api/v1/link/*: server-to-server endpoints of the account-linking flow,
//    authenticated with the linked app's secret (see src/links.js);
//  * /api/v1/scanner/*: the barcode scanner app, which needs a personal key
//    with the scanner:write scope (see src/routes/scanner.js);
//  * everything else: read-only data, authenticated with an API key
//    ("Authorization: Bearer mtk_..."), either a personal key or one issued to
//    a linked app. Each key sees only its owner's data.
// The session cookie is ignored here.
const router = require('express').Router();
const db = require('../db');
const { lookupToken, createToken, revokeLink, revokeByToken } = require('../apitokens');
const { medicationList } = require('../medlist');
const links = require('../links');
const { safeEqual } = require('../util');

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const bearer = (req) => {
  const auth = req.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
};

/** The linked app named by client_id, if the request carries its secret. */
function linkedApp(req) {
  const client = links.getClient(String(req.body?.client_id || ''));
  return client && safeEqual(bearer(req), client.secret) ? client : null;
}

router.post('/link/token', (req, res) => {
  const client = linkedApp(req);
  if (!client) return res.status(401).json({ error: 'invalid_client' });
  const b = req.body || {};
  if (b.grant_type !== 'authorization_code') return res.status(400).json({ error: 'unsupported_grant_type' });
  const grant = links.redeemCode(b.code, { client: client.id, redirectUri: b.redirect_uri, codeVerifier: b.code_verifier });
  if (!grant) return res.status(400).json({ error: 'invalid_grant' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(grant.userId);
  const profile = db.prepare('SELECT display_name FROM profiles WHERE user_id = ?').get(grant.userId);
  if (!user || !profile) return res.status(400).json({ error: 'invalid_grant' });
  // One link per app per person: linking again replaces the old key.
  revokeLink(user.id, client.id);
  const token = createToken(user.id, client.name, { client: client.id, scopes: grant.scopes });
  res.json({
    access_token: token,
    token_type: 'Bearer',
    scope: grant.scopes.join(' '),
    subject: user.subject,
    issuer: user.issuer,
    person: { name: profile.display_name },
  });
});

router.post('/link/revoke', (req, res) => {
  const client = linkedApp(req);
  if (!client) return res.status(401).json({ error: 'invalid_client' });
  revokeByToken(String(req.body?.token || ''), client.id);
  res.json({ ok: true }); // same answer whether or not the key still existed
});

// Everything below needs an API key
router.use((req, res, next) => {
  const key = lookupToken(bearer(req));
  if (!key) return res.status(401).json({ error: 'A valid API key is required.' });
  req.apiUserId = key.userId;
  req.apiScopes = key.scopes;
  next();
});

const needScope = (scope) => (req, res, next) =>
  req.apiScopes.includes(scope) ? next() : res.status(403).json({ error: `This key cannot ${scope.replace(':', ' ')}.` });

router.get('/medications', needScope('medications:read'), (req, res) => {
  const list = medicationList(req.apiUserId);
  if (!list) return res.status(404).json({ error: 'This account has no profile yet.' });
  res.json(list);
});

router.use('/scanner', needScope('scanner:write'), require('./scanner'));

router.use((req, res) => res.status(404).json({ error: 'Not found' }));

// Errors as JSON; error.code lets the scanner app tell "ask the user" from "failed"
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? 'Meditrak hit an unexpected error. Please try again.' : err.message,
    ...(err.code && status < 500 ? { code: err.code } : {}),
  });
});

module.exports = router;
