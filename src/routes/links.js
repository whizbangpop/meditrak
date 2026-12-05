// Linked apps (approve / unlink) and label dispensing through the linked
// label printing service. See src/links.js for the flow.
const router = require('express').Router();
const config = require('../config');
const links = require('../links');
const accounts = require('../accounts');
const { hasLink, revokeLink } = require('../apitokens');
const { medicationList, labelRows, labelNotes } = require('../medlist');
const { asyncHandler, num } = require('../util');

// ---------- approving a link ----------

function readRequest(q) {
  const client = links.getClient(String(q.client_id || ''));
  if (!client) return { error: 'This app is not registered with Meditrak.' };
  if (q.redirect_uri !== client.redirectUri) return { error: 'This link request has the wrong return address, so it was refused.' };
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || ''))) {
    return { error: 'This link request is missing its security check, so it was refused.' };
  }
  const asked = String(q.scope || '').split(' ').filter(Boolean);
  const scopes = asked.filter((s) => client.scopes.includes(s));
  if (!scopes.length) return { error: 'This link request does not ask for anything Meditrak offers.' };
  return {
    client,
    scopes,
    params: {
      client_id: client.id,
      redirect_uri: client.redirectUri,
      state: String(q.state || '').slice(0, 200),
      code_challenge: String(q.code_challenge),
      code_challenge_method: 'S256',
      scope: scopes.join(' '),
      subject: String(q.subject || '').slice(0, 255),
      issuer: String(q.issuer || '').slice(0, 500),
    },
  };
}

function backTo(client, params, extra) {
  const url = new URL(client.redirectUri);
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  if (params.state) url.searchParams.set('state', params.state);
  return url.toString();
}

function linkProblem(req, request) {
  if (accounts.isLegacy(req.user)) {
    return {
      error: `Your Meditrak account still uses your old sign-in. Move it to ${config.oidc.providerName} on your Profile page first, then link again.`,
      action: { href: '/profile#account', text: 'Go to Profile' },
    };
  }
  if (!links.sameIdentity(req.user, request.params.subject, request.params.issuer)) {
    return {
      error: `You're signed in to Meditrak and ${request.client.name} as different ${config.oidc.providerName} users. Sign out of one and sign in as the same person on both, then try again.`,
    };
  }
  return null;
}

router.get('/link/authorize', (req, res) => {
  const request = readRequest(req.query);
  if (request.error) return res.status(400).render('error', { title: 'Link refused', message: request.error });
  const problem = linkProblem(req, request);
  res.set('Cache-Control', 'no-store');
  res.render('link_authorize', {
    title: `Link ${request.client.name}`,
    app: request.client,
    scopes: request.scopes.map((s) => links.SCOPES[s]),
    params: request.params,
    problem,
    ssoName: config.oidc.providerName,
  });
});

router.post('/link/authorize', (req, res) => {
  const request = readRequest(req.body);
  if (request.error) return res.status(400).render('error', { title: 'Link refused', message: request.error });
  if (req.body.decision !== 'allow') return res.redirect(backTo(request.client, request.params, { error: 'access_denied' }));
  if (linkProblem(req, request)) return res.redirect(`/link/authorize?${new URLSearchParams(request.params)}`);
  const code = links.issueCode({
    userId: req.user.id,
    client: request.client.id,
    redirectUri: request.client.redirectUri,
    codeChallenge: request.params.code_challenge,
    scopes: request.scopes,
  });
  res.redirect(backTo(request.client, request.params, { code }));
});

router.post(
  '/profile/links/:client/revoke',
  asyncHandler(async (req, res) => {
    const client = links.getClient(req.params.client);
    const ok = revokeLink(req.user.id, req.params.client);
    if (ok && client?.id === 'labels') {
      // Tell the label service too, so it stops showing the link. Best effort:
      // the key is already revoked, so it can't read anything either way.
      links.labelsFetch(req.user.subject, '/links/meditrak', { method: 'DELETE' }).catch(() => {});
    }
    req.flash(ok ? 'success' : 'error', ok ? `${client?.name || 'App'} unlinked. It can no longer read your medicines.` : 'That link was not found.');
    res.redirect('/profile#linked-apps');
  })
);

// ---------- dispensing a medication label ----------

const labels = () => links.CLIENTS.labels || null;
const isLinked = (req) => !!labels() && hasLink(req.user.id, 'labels');
const connectUrl = () => `${labels().url}/link/meditrak?return=meditrak`;

function rowsFor(req) {
  const list = medicationList(req.user.id);
  return list ? labelRows(list) : [];
}

/** The label payload for the chosen rows (keys) */
function labelData(req, keys) {
  const all = rowsFor(req);
  const chosen = all.filter((r) => keys.includes(r.key));
  return {
    chosen,
    data: {
      patient: req.profile.display_name,
      rows: chosen.map(({ time, medication, dose }) => ({ time, medication, dose })),
      notes: labelNotes(chosen),
    },
  };
}

const keysFrom = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(String);

router.get(
  '/labels',
  asyncHandler(async (req, res) => {
    const view = { title: 'Dispense label', configured: !!labels(), linked: false, rows: [], printers: [], template: null, error: null };
    if (!view.configured) return res.render('labels/dispense', view);
    view.linked = isLinked(req);
    view.connectUrl = connectUrl();
    view.labelsName = labels().name;
    if (!view.linked) return res.render('labels/dispense', view);
    view.rows = rowsFor(req);
    try {
      const [template, printers] = await Promise.all([
        links.labelsFetch(req.user.subject, `/templates/${encodeURIComponent(config.labels.template)}`),
        links.labelsFetch(req.user.subject, '/printers'),
      ]);
      view.template = template;
      view.printers = printers.printers || [];
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        // The label service no longer has this link (unlinked there).
        view.error = `${labels().name} no longer recognises the link. Connect it again.`;
        view.linked = false;
      } else view.error = e.message;
    }
    res.set('Cache-Control', 'no-store');
    res.render('labels/dispense', view);
  })
);

router.post(
  '/labels/preview',
  asyncHandler(async (req, res) => {
    if (!isLinked(req)) return res.status(409).json({ error: 'Link the label printing service first.' });
    const { data } = labelData(req, keysFrom(req.body.keys));
    try {
      const png = await links.labelsFetch(req.user.subject, '/preview', {
        method: 'POST',
        body: { template: config.labels.template, data },
        raw: true,
      });
      res.set('Cache-Control', 'no-store').json({ image: `data:image/png;base64,${png.toString('base64')}` });
    } catch (e) {
      res.status(e.status && e.status < 500 ? 400 : 502).json({ error: e.message });
    }
  })
);

router.post(
  '/labels/print',
  asyncHandler(async (req, res) => {
    if (!isLinked(req)) return res.redirect('/labels');
    const { chosen, data } = labelData(req, keysFrom(req.body.keys));
    if (!chosen.length) {
      req.flash('error', 'Tick at least one dose to put on the label.');
      return res.redirect('/labels');
    }
    const copies = Math.max(1, Math.min(20, Math.trunc(num(req.body.copies) || 1)));
    try {
      const job = await links.labelsFetch(req.user.subject, '/jobs', {
        method: 'POST',
        body: { template: config.labels.template, data, copies, printer: req.body.printer || undefined, source: 'meditrak' },
      });
      req.flash('success', `Label printed${copies > 1 ? ` (${copies} copies)` : ''} on ${job.printer?.name || 'the printer'}.`);
    } catch (e) {
      req.flash('error', `The label was not printed: ${e.message}`);
    }
    res.redirect('/labels');
  })
);

module.exports = router;
