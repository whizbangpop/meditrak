// Linking Claude: the how-to page, approving the link, and unlinking.
// See src/claude.js for how the link works.
const router = require('express').Router();
const claude = require('../claude');
const links = require('../links');

router.get('/bloods/claude', (req, res) =>
  res.render('bloods/claude', { title: 'Analyse with Claude', link: claude.getLink(req.user.id), connectorUrl: claude.RESOURCE })
);

router.post('/bloods/claude/unlink', (req, res) => {
  const ok = claude.unlink(req.user.id);
  req.flash(ok ? 'success' : 'error', ok ? 'Claude unlinked. It can no longer read your results.' : 'Claude was not linked.');
  res.redirect('/bloods/claude');
});

function readRequest(q) {
  if (q.client_id !== claude.CLIENT_ID) return { error: 'This app is not registered with Meditrak.' };
  if (q.redirect_uri !== claude.REDIRECT_URI) return { error: 'This link request has the wrong return address, so it was refused.' };
  if (q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(String(q.code_challenge || ''))) {
    return { error: 'This link request is missing its security check, so it was refused.' };
  }
  if (q.resource && q.resource !== claude.RESOURCE) return { error: 'This link request is for a different service, so it was refused.' };
  return {
    params: {
      response_type: 'code',
      client_id: claude.CLIENT_ID,
      redirect_uri: claude.REDIRECT_URI,
      code_challenge: q.code_challenge,
      code_challenge_method: 'S256',
      state: String(q.state || ''),
    },
  };
}

function backToClaude(params, extra) {
  const url = new URL(claude.REDIRECT_URI);
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
  if (params.state) url.searchParams.set('state', params.state);
  return url.toString();
}

router.get('/oauth/authorize', (req, res) => {
  const request = readRequest(req.query);
  if (request.error) return res.status(400).render('error', { title: 'Link refused', message: request.error });
  res.set('Cache-Control', 'no-store');
  res.render('claude_authorize', { title: 'Link Claude', params: request.params, scopes: claude.SCOPES, returnHost: new URL(claude.REDIRECT_URI).host });
});

router.post('/oauth/authorize', (req, res) => {
  const request = readRequest(req.body);
  if (request.error) return res.status(400).render('error', { title: 'Link refused', message: request.error });
  if (req.body.decision !== 'allow') return res.redirect(backToClaude(request.params, { error: 'access_denied' }));
  const scopes = ['bloods:read'];
  if (req.body.medicines === '1') scopes.push('medications:read');
  const code = links.issueCode({
    userId: req.user.id,
    client: claude.CLIENT_ID,
    redirectUri: claude.REDIRECT_URI,
    codeChallenge: request.params.code_challenge,
    scopes,
  });
  res.redirect(backToClaude(request.params, { code }));
});

module.exports = router;
