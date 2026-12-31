// Moving an account from one sign-in to another (e.g. to myHearth).
// A Meditrak account is keyed by the identity provider's (issuer, subject),
// so switching providers would otherwise leave everyone on a new, empty
// account. These helpers move the existing account onto the new identity.
const config = require('./config');
const db = require('./db');

const norm = (s) => String(s || '').replace(/\/+$/, '');

/** True when the account signs in with something other than the current provider (myHearth). */
function isLegacy(user) {
  if (!user || !config.oidc.issuer) return false;
  return norm(user.issuer) !== norm(config.oidc.issuer);
}

/** Nothing worth keeping: no medicines, supplies, blood tests or dose history. */
function isEmptyAccount(userId) {
  const n = (sql) => db.prepare(sql).get(userId).n;
  return (
    n('SELECT COUNT(*) AS n FROM medications WHERE user_id = ?') === 0 &&
    n('SELECT COUNT(*) AS n FROM disposables WHERE user_id = ?') === 0 &&
    n('SELECT COUNT(*) AS n FROM blood_tests WHERE user_id = ?') === 0 &&
    n('SELECT COUNT(*) AS n FROM dose_logs WHERE user_id = ?') === 0
  );
}

const findUser = (issuer, subject) => db.prepare('SELECT * FROM users WHERE issuer = ? AND subject = ?').get(issuer, subject);

class MoveError extends Error {}

/**
 * Re-key account `userId` to the identity { issuer, subject, email, name }.
 * If that identity already has an account, it must be empty; it is deleted
 * first (its profile, push subscriptions and API keys go with it).
 * Linked apps are revoked, because they were authorised for the old identity.
 */
const moveAccount = db.transaction((userId, identity) => {
  const other = findUser(identity.issuer, identity.subject);
  if (other && other.id !== userId) {
    if (!isEmptyAccount(other.id)) {
      throw new MoveError(
        'That account already has medicines or history in Meditrak, so it cannot be replaced. Ask your administrator to merge the two accounts.'
      );
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(other.id);
  }
  db.prepare(
    `UPDATE users SET issuer = ?, subject = ?, email = COALESCE(?, email), name = COALESCE(?, name),
       last_login_at = ? WHERE id = ?`
  ).run(identity.issuer, identity.subject, identity.email || null, identity.name || null, new Date().toISOString(), userId);
  db.prepare('DELETE FROM api_tokens WHERE user_id = ? AND client IS NOT NULL').run(userId);
  db.prepare('DELETE FROM claude_links WHERE user_id = ?').run(userId);
  console.log(`[accounts] user ${userId} moved to ${identity.issuer}`); // no personal data in logs
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
});

/**
 * The one account from another provider with this e-mail address, if exactly
 * one exists. Used only when OIDC_MIGRATE_BY_EMAIL=true.
 */
function legacyAccountByEmail(issuer, email) {
  if (!email) return null;
  const rows = db
    .prepare('SELECT * FROM users WHERE lower(email) = lower(?) AND issuer != ?')
    .all(email, issuer);
  return rows.length === 1 ? rows[0] : null;
}

module.exports = { isLegacy, isEmptyAccount, findUser, moveAccount, legacyAccountByEmail, MoveError, norm };
