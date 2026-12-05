// Read-only JSON API, authenticated with a personal API key
// ("Authorization: Bearer mtk_..."). The session cookie is ignored here.
// Each key sees only its owner's data.
const router = require('express').Router();
const db = require('../db');
const { userForToken } = require('../apitokens');
const { scheduleTimes, scheduleDays, describeSchedule, DAY_NAMES } = require('../schedule');
const { fmtNum, formName, concUnit, doseText, today } = require('../util');

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  const userId = userForToken(token);
  if (!userId) return res.status(401).json({ error: 'A valid API key is required.' });
  req.apiUserId = userId;
  next();
});

/** "Paracetamol 500 mg" for tablets/capsules, "Testosterone 250 mg/ml" for vials */
function medLabel(m) {
  return m.form === 'vial'
    ? `${m.name} ${fmtNum(m.strength, 3)} ${concUnit(m)}`
    : `${m.name} ${fmtNum(m.strength, 3)} ${m.strength_unit}`;
}

/** "2 tablets", "0.5 capsules", or "25 mg (0.5 ml)" for vials */
function shortDose(m, dose) {
  if (m.form === 'vial') {
    const ml = m.strength > 0 ? ` (${fmtNum(dose / m.strength, 3)} ml)` : '';
    return `${fmtNum(dose, 3)} ${m.strength_unit}${ml}`;
  }
  const n = dose / m.strength;
  return `${fmtNum(n, 2)} ${formName(m, n)}`;
}

router.get('/medications', (req, res) => {
  const profile = db.prepare('SELECT display_name, timezone FROM profiles WHERE user_id = ?').get(req.apiUserId);
  if (!profile) return res.status(404).json({ error: 'This account has no profile yet.' });
  const day = today(profile.timezone);

  const meds = db
    .prepare('SELECT * FROM medications WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE')
    .all(req.apiUserId);
  const schedulesFor = db.prepare(
    `SELECT * FROM schedules WHERE medication_id = ? AND active = 1
       AND start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY id`
  );

  res.json({
    person: { name: profile.display_name, timezone: profile.timezone },
    generated_at: new Date().toISOString(),
    medications: meds.map((m) => ({
      id: m.id,
      name: m.name,
      label: medLabel(m),
      form: m.form,
      strength: m.strength,
      strength_unit: m.strength_unit,
      instructions: m.instructions || null,
      default_dose: m.default_dose,
      default_dose_short: shortDose(m, m.default_dose),
      schedules: schedulesFor.all(m.id, day, day).map((s) => ({
        id: s.id,
        frequency: s.frequency,
        description: describeSchedule(s),
        times: s.frequency === 'as_needed' ? [] : scheduleTimes(s),
        days: s.frequency === 'weekly' ? scheduleDays(s).map((d) => DAY_NAMES[d - 1]) : [],
        interval_days: s.frequency === 'every_n_days' ? s.interval_days || 1 : null,
        dose: s.dose,
        dose_unit: m.strength_unit,
        dose_text: doseText(m, s.dose),
        dose_short: shortDose(m, s.dose),
        notes: s.notes || null,
      })),
    })),
  });
});

router.use((req, res) => res.status(404).json({ error: 'Not found' }));

module.exports = router;
