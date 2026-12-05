// A person's current medicines and schedules as plain data. Used by the
// read-only API and by the label dispensing page.
const db = require('./db');
const { scheduleTimes, scheduleDays, describeSchedule, DAY_NAMES } = require('./schedule');
const { fmtNum, formName, concUnit, doseText, today } = require('./util');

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

/** null when the user has no profile yet */
function medicationList(userId) {
  const profile = db.prepare('SELECT display_name, timezone FROM profiles WHERE user_id = ?').get(userId);
  if (!profile) return null;
  const day = today(profile.timezone);

  const meds = db
    .prepare('SELECT * FROM medications WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE')
    .all(userId);
  const schedulesFor = db.prepare(
    `SELECT * FROM schedules WHERE medication_id = ? AND active = 1
       AND start_date <= ? AND (end_date IS NULL OR end_date >= ?) ORDER BY id`
  );

  return {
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
  };
}

// ---------- label rows ----------
// One row per scheduled time, formatted for a medication label (24-hour HHMM
// times, "1000 mg (2 tablets)" doses). Matches the label printing service's
// own "Load from Meditrak" import.
const NB = ' ';
const num = (n) => String(Number(Number(n).toFixed(3)));
const hhmm = (t) => String(t).replace(':', '').padStart(4, '0');

function qualifier(s) {
  if (s.frequency === 'weekly' && s.days?.length) return ` (${s.days.join(`,${NB}`)})`;
  if (s.frequency === 'every_n_days' && s.interval_days > 1) return ` (every${NB}${s.interval_days}${NB}days)`;
  if (s.frequency === 'as_needed') return ` (as${NB}needed)`;
  return '';
}

function doseLabel(m, dose) {
  if (dose === null || dose === undefined) return '';
  const amount = `${num(dose)}${NB}${m.strength_unit}`;
  if (!(m.strength > 0)) return amount;
  if (m.form === 'vial') return `${amount} (${num(dose / m.strength)}${NB}ml)`;
  const count = dose / m.strength;
  return `${amount} (${num(count)}${NB}${m.form}${count === 1 ? '' : 's'})`;
}

function labelRows(list) {
  const rows = [];
  for (const m of list.medications) {
    if (!m.schedules.length) {
      rows.push({ time: '', medication: m.name, dose: doseLabel(m, m.default_dose), schedule: 'No schedule', notes: [m.instructions].filter(Boolean), medName: m.name, timed: false });
      continue;
    }
    for (const s of m.schedules) {
      const notes = [m.instructions, s.notes].filter(Boolean);
      for (const t of s.times.length ? s.times : ['']) {
        rows.push({
          time: t ? hhmm(t) : '',
          medication: m.name + qualifier(s),
          dose: doseLabel(m, s.dose),
          schedule: s.description,
          notes,
          medName: m.name,
          timed: Boolean(t),
        });
      }
    }
  }
  rows.sort((a, b) => (a.timed !== b.timed ? (a.timed ? -1 : 1) : a.time.localeCompare(b.time) || a.medication.localeCompare(b.medication)));
  return rows.map((r, i) => ({ ...r, key: String(i) }));
}

/** Instructions and schedule notes for the chosen rows, once each: "Name: note; …" */
function labelNotes(rows) {
  const seen = new Set();
  for (const r of rows) for (const n of r.notes) seen.add(`${r.medName}: ${n}`);
  return [...seen].join('; ');
}

module.exports = { medicationList, labelRows, labelNotes, medLabel, shortDose };
