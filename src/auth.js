const router = require('express').Router();
const { Issuer, generators } = require('openid-client');
const config = require('./config');
const db = require('./db');
const { asyncHandler } = require('./util');
const accounts = require('./accounts');

// Two OpenID Connect clients: the current sign-in (myHearth) and, optionally,
// the provider Meditrak used before, so people can bring their accounts over.
function makeClient(settings, redirectUri) {
  let promise = null;
  return () => {
    if (!promise) {
      promise = Issuer.discover(settings.issuer)
        .then(
          (issuer) =>
            new issuer.Client({
              client_id: settings.clientId,
              client_secret: settings.clientSecret,
              redirect_uris: [redirectUri],
              post_logout_redirect_uris: [`${config.baseUrl}/login`],
              response_types: ['code'],
              token_endpoint_auth_method: settings.clientSecret ? 'client_secret_basic' : 'none',
            })
        )
        .catch((e) => {
          promise = null; // retry discovery next time
          throw e;
        });
    }
    return promise;
  };
}

const oidcConfigured = !!(config.oidc.issuer && config.oidc.clientId);
const legacyConfigured = !!(config.legacyOidc.issuer && config.legacyOidc.clientId);
const redirectUri = `${config.baseUrl}/auth/callback`;
const legacyRedirectUri = `${config.baseUrl}/auth/migrate/callback`;
const getClient = makeClient(config.oidc, redirectUri);
const getLegacyClient = makeClient(config.legacyOidc, legacyRedirectUri);

function upsertUser(issuer, subject, email, name) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (issuer, subject, email, name, last_login_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (issuer, subject) DO UPDATE SET email = excluded.email, name = excluded.name, last_login_at = excluded.last_login_at`
  ).run(issuer, subject, email, name, now);
  return db.prepare('SELECT * FROM users WHERE issuer = ? AND subject = ?').get(issuer, subject);
}

function signIn(req, res, user) {
  req.session.userId = user.id;
  const hasProfile = db.prepare('SELECT 1 FROM profiles WHERE user_id = ?').get(user.id);
  const next = req.session.returnTo;
  req.session.returnTo = null;
  res.redirect(hasProfile ? next || '/' : '/profile/setup');
}

const identityFrom = (claims) => ({
  issuer: claims.iss,
  subject: claims.sub,
  email: claims.email || null,
  name: claims.name || claims.preferred_username || claims.email || null,
});

async function startFlow(req, res, client, settings, mode) {
  const code_verifier = generators.codeVerifier();
  const state = generators.state();
  const nonce = generators.nonce();
  req.session.oidc = { code_verifier, state, nonce, mode };
  res.redirect(
    client.authorizationUrl({
      scope: settings.scopes,
      code_challenge: generators.codeChallenge(code_verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    })
  );
}

async function finishFlow(req, client, uri) {
  const pending = req.session.oidc;
  if (!pending) return null;
  req.session.oidc = null;
  const tokenSet = await client.callback(uri, client.callbackParams(req), pending);
  return { tokenSet, claims: tokenSet.claims(), mode: pending.mode };
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', {
    title: 'Sign in',
    oidcConfigured,
    providerName: config.oidc.providerName,
    devLogin: config.devLogin,
  });
});

router.get(
  '/auth/login',
  asyncHandler(async (req, res) => {
    if (!oidcConfigured) return res.redirect('/login');
    await startFlow(req, res, await getClient(), config.oidc, 'login');
  })
);

// Signed in with an old account (e.g. a session from before the switch):
// sign in to myHearth once and this account moves onto that identity.
router.get(
  '/auth/move',
  asyncHandler(async (req, res) => {
    if (!oidcConfigured || !req.user) return res.redirect('/login');
    if (!accounts.isLegacy(req.user)) return res.redirect('/profile');
    await startFlow(req, res, await getClient(), config.oidc, 'move');
  })
);

router.get(
  '/auth/callback',
  asyncHandler(async (req, res) => {
    const client = await getClient();
    const done = await finishFlow(req, client, redirectUri);
    if (!done) return res.redirect('/login');
    req.session.idToken = done.tokenSet.id_token;
    const id = identityFrom(done.claims);

    if (done.mode === 'move' && req.user && accounts.isLegacy(req.user)) {
      try {
        const user = accounts.moveAccount(req.user.id, id);
        req.flash('success', `Your account now signs in with ${config.oidc.providerName}.`);
        req.session.userId = user.id;
        return res.redirect('/profile');
      } catch (e) {
        if (!(e instanceof accounts.MoveError)) throw e;
        req.flash('error', e.message);
        return res.redirect('/profile');
      }
    }

    // Optional automatic move by matching, verified e-mail address
    if (config.oidc.migrateByEmail && !accounts.findUser(id.issuer, id.subject) && done.claims.email_verified !== false) {
      const old = accounts.legacyAccountByEmail(id.issuer, id.email);
      if (old) {
        const user = accounts.moveAccount(old.id, id);
        req.flash('success', `Welcome back. Your Meditrak account now signs in with ${config.oidc.providerName}.`);
        return signIn(req, res, user);
      }
    }

    signIn(req, res, upsertUser(id.issuer, id.subject, id.email, id.name));
  })
);

// New, empty myHearth account: prove you own your old account by signing in
// with the previous provider once, and it is moved onto this identity.
router.get(
  '/auth/migrate',
  asyncHandler(async (req, res) => {
    if (!legacyConfigured || !req.user) return res.redirect('/login');
    if (accounts.isLegacy(req.user)) return res.redirect('/profile');
    if (!accounts.isEmptyAccount(req.user.id)) {
      req.flash('error', 'This account already has medicines or history, so another account cannot be moved into it.');
      return res.redirect('/profile');
    }
    await startFlow(req, res, await getLegacyClient(), config.legacyOidc, 'migrate');
  })
);

router.get(
  '/auth/migrate/callback',
  asyncHandler(async (req, res) => {
    if (!legacyConfigured || !req.user) return res.redirect('/login');
    const done = await finishFlow(req, await getLegacyClient(), legacyRedirectUri);
    if (!done) return res.redirect('/profile');
    const old = accounts.findUser(done.claims.iss, done.claims.sub);
    const back = db.prepare('SELECT 1 FROM profiles WHERE user_id = ?').get(req.user.id) ? '/profile' : '/profile/setup';
    if (!old || old.id === req.user.id || !db.prepare('SELECT 1 FROM profiles WHERE user_id = ?').get(old.id)) {
      req.flash('error', `There is no Meditrak account for that ${config.legacyOidc.providerName} sign-in.`);
      return res.redirect(back);
    }
    try {
      const current = req.user;
      const user = accounts.moveAccount(old.id, {
        issuer: current.issuer,
        subject: current.subject,
        email: current.email,
        name: current.name,
      });
      req.session.userId = user.id;
      req.flash('success', `Your Meditrak account has been moved. From now on, sign in with ${config.oidc.providerName}.`);
      res.redirect('/');
    } catch (e) {
      if (!(e instanceof accounts.MoveError)) throw e;
      req.flash('error', e.message);
      res.redirect(back);
    }
  })
);

router.post('/auth/dev', (req, res) => {
  if (!config.devLogin) return res.status(404).end();
  const name = String(req.body.name || 'Test User').trim().slice(0, 80) || 'Test User';
  const user = upsertUser('dev', name.toLowerCase(), null, name);
  signIn(req, res, user);
});

router.post(
  '/auth/logout',
  asyncHandler(async (req, res) => {
    const idToken = req.session.idToken;
    req.session = null;
    if (oidcConfigured && idToken) {
      try {
        const client = await getClient();
        if (client.issuer.metadata.end_session_endpoint) {
          return res.redirect(
            client.endSessionUrl({ id_token_hint: idToken, post_logout_redirect_uri: `${config.baseUrl}/login` })
          );
        }
      } catch (e) {
        console.warn('[auth] logout redirect failed', e.message);
      }
    }
    res.redirect('/login');
  })
);

router.legacyConfigured = legacyConfigured;
router.oidcConfigured = oidcConfigured;
module.exports = router;
