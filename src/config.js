require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

// Use SESSION_SECRET if given, otherwise generate one and keep it in the data folder
function persistentSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(dataDir, 'session-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

const port = Number(process.env.PORT || 3000);
const baseUrl = (process.env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, '');
const isProd = process.env.NODE_ENV === 'production';

module.exports = {
  port,
  baseUrl,
  dataDir,
  isProd,
  secureCookies: baseUrl.startsWith('https://'),
  sessionSecret: persistentSecret(),
  oidc: {
    issuer: process.env.OIDC_ISSUER,
    clientId: process.env.OIDC_CLIENT_ID,
    clientSecret: process.env.OIDC_CLIENT_SECRET,
    scopes: process.env.OIDC_SCOPES || 'openid profile email',
    providerName: process.env.OIDC_PROVIDER_NAME || 'myHearth',
    // Move an existing account to a new myHearth sign-in automatically when the
    // e-mail addresses match. Off by default: only turn it on if every address
    // in the old provider was verified.
    migrateByEmail: process.env.OIDC_MIGRATE_BY_EMAIL === 'true',
  },
  // The sign-in Meditrak used before myHearth. Optional: when set, people who
  // land on a new, empty account can prove they own their old one by signing in
  // there once, and Meditrak moves it over.
  legacyOidc: {
    issuer: process.env.LEGACY_OIDC_ISSUER,
    clientId: process.env.LEGACY_OIDC_CLIENT_ID,
    clientSecret: process.env.LEGACY_OIDC_CLIENT_SECRET,
    scopes: process.env.LEGACY_OIDC_SCOPES || 'openid profile email',
    providerName: process.env.LEGACY_OIDC_PROVIDER_NAME || 'your previous sign-in',
  },
  // Label printing service, linked per person through their myHearth account
  labels: {
    url: (process.env.LABELS_URL || '').trim().replace(/\/+$/, ''),
    secret: (process.env.LABELS_LINK_SECRET || '').trim(),
    template: process.env.LABELS_TEMPLATE || 'meditrak-medications',
    cfAccessClientId: (process.env.LABELS_CF_ACCESS_CLIENT_ID || '').trim(),
    cfAccessClientSecret: (process.env.LABELS_CF_ACCESS_CLIENT_SECRET || '').trim(),
  },
  // Included in the scanner app's pairing QR code when /api/v1 is behind Cloudflare Access
  scanner: {
    cfAccessClientId: (process.env.SCANNER_CF_ACCESS_CLIENT_ID || '').trim(),
    cfAccessClientSecret: (process.env.SCANNER_CF_ACCESS_CLIENT_SECRET || '').trim(),
  },
  // Local testing only: never enabled when NODE_ENV=production
  devLogin: process.env.DEV_LOGIN === 'true' && !isProd,
  vapidSubject:
    process.env.VAPID_SUBJECT ||
    (baseUrl.startsWith('https://') ? baseUrl : 'mailto:admin@example.com'),
};
