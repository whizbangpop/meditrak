// The medication tray (pill organiser). Compartments are filled from the
// scanner app and recorded as taken automatically once their time has passed,
// unless the person says otherwise.
//
// A tray dose is recorded against the scheduled dose(s) in the same half of
// the day, so the chart and reminders agree with it and nothing is counted
// twice. A medicine with no schedule then is recorded as an unscheduled dose.
const { DateTime } = require('luxon');
const db = require('./db');
const { occurrencesBetween, scheduleTimes } = require('./schedule');
const stock = require('./stock');
const u = require('./util');

const SLOTS = ['am', 'pm'];
const MAX_DAYS = 60;
const EPS = 1e-6;
const AUTO_NOTE = 'From the tray, recorded automatically';

const err = (status, message, code) => Object.assign(new u.HttpError(status, message), code ? { code } : {});

const getMed = (userId, id) => db.prepare('SELECT * FROM medications WHERE id = ? AND user_id = ?').get(Number(id) || 0, userId);
const getProfile = (userId) => db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId);
const activeSchedules = (medId) => db.prepare('SELECT * FROM schedules WHERE medication_id = ? AND active = 1 ORDER BY id').all(medId);

/** Scheduled doses in one half of a day (AM is before 12:00), earliest first */
function slotOccurrences(schedules, date, slot, tz) {
  const start = DateTime.fromISO(date, { zone: tz }).startOf('day');
  const noon = start.set({ hour: 12 });
  const [from, to] = slot === 'am' ? [start, noon] : [noon, start.plus({ days: 1 })];
  return schedules
    .flatMap((s) => occurrencesBetween(s, from, to, tz).map((at) => ({ schedule: s, at })))
    .sort((a, b) => a.at - b.at);
}

/** When a compartment counts as taken: the profile's AM/PM time, or its last scheduled dose if later */
function slotTime(profile, date, slot, occurrences) {
  const [hour, minute] = (slot === 'am' ? profile.tray_am_time : profile.tray_pm_time).split(':').map(Number);
  const at = DateTime.fromISO(date, { zone: profile.timezone }).startOf('day').set({ hour, minute });
  return DateTime.max(at, ...occurrences.map((o) => o.at));
}

const logFor = (scheduleId, scheduledFor) =>
  db.prepare('SELECT * FROM dose_logs WHERE schedule_id = ? AND scheduled_for = ?').get(scheduleId, scheduledFor);

/** The current log entry for a part, even if it was cleared and recorded again on the website */
function partLog(p) {
  if (p.dose_log_id) return db.prepare('SELECT * FROM dose_logs WHERE id = ?').get(p.dose_log_id);
  return p.schedule_id ? logFor(p.schedule_id, p.scheduled_for) : undefined;
}
const partsOf = (row) => db.prepare('SELECT * FROM tray_dose_parts WHERE tray_dose_id = ? ORDER BY id').all(row.id);
const linkPart = (p, logId) => db.prepare('UPDATE tray_dose_parts SET dose_log_id = ? WHERE id = ?').run(logId, p.id);

/** Work out which doses a compartment covers, and stop treating it as waiting in the tray */
function settle(row, med, profile) {
  if (row.settled) return partsOf(row);
  const occ = slotOccurrences(activeSchedules(med.id), row.date, row.slot, profile.timezone);
  const parts = [];
  let left = row.units * med.strength;
  if (!occ.length) {
    parts.push({ schedule_id: null, scheduled_for: slotTime(profile, row.date, row.slot, occ).toUTC().toISO(), dose: left });
  }
  occ.forEach((o, i) => {
    const dose = i === occ.length - 1 ? left : Math.min(o.schedule.dose, left);
    left -= dose;
    if (dose > EPS) parts.push({ schedule_id: o.schedule.id, scheduled_for: o.at.toUTC().toISO(), dose });
  });
  const ins = db.prepare(
    'INSERT INTO tray_dose_parts (tray_dose_id, schedule_id, scheduled_for, dose, dose_log_id) VALUES (?, ?, ?, ?, ?)'
  );
  for (const p of parts) {
    ins.run(row.id, p.schedule_id, p.scheduled_for, p.dose, (p.schedule_id && logFor(p.schedule_id, p.scheduled_for)?.id) || null);
  }
  db.prepare('UPDATE tray_doses SET settled = 1 WHERE id = ?').run(row.id);
  return partsOf(row);
}

function recordPart(row, med, part, notes) {
  const now = new Date().toISOString();
  const { logId, shortfall } = stock.recordDose({
    userId: row.user_id,
    med,
    scheduleId: part.schedule_id,
    scheduledFor: part.scheduled_for,
    dose: part.dose,
    takenAt: part.scheduled_for < now ? part.scheduled_for : now,
    stockItemId: row.stock_item_id,
    disposables: stock.linkedDisposables(med.id).map((d) => ({ id: d.id, quantity: d.quantity_per_dose })),
    notes,
    today: row.date,
  });
  linkPart(part, logId);
  return shortfall;
}

/** Record every compartment whose time has passed. Safe to run as often as you like. */
const deplete = db.transaction((userId, now = DateTime.now()) => {
  const profile = getProfile(userId);
  if (!profile) return 0;
  const today = now.setZone(profile.timezone).toISODate();
  const rows = db.prepare('SELECT * FROM tray_doses WHERE user_id = ? AND settled = 0 AND date <= ? ORDER BY date, slot, id').all(userId, today);
  let n = 0;
  for (const row of rows) {
    const med = getMed(userId, row.medication_id);
    const occ = slotOccurrences(activeSchedules(med.id), row.date, row.slot, profile.timezone);
    const due = slotTime(profile, row.date, row.slot, occ) <= now;
    if (med.archived) {
      // Stopped medicines are never recorded as taken
      if (due) db.prepare('DELETE FROM tray_doses WHERE id = ?').run(row.id);
      continue;
    }
    // Already recorded on the website or from a notification: just catch up
    const allLogged = occ.length > 0 && occ.every((o) => logFor(o.schedule.id, o.at.toUTC().toISO()));
    if (!due && !allLogged) continue;
    for (const p of settle(row, med, profile)) if (!partLog(p)) recordPart(row, med, p, AUTO_NOTE);
    n++;
  }
  return n;
});

function ownRow(userId, id) {
  const row = db.prepare('SELECT * FROM tray_doses WHERE id = ? AND user_id = ?').get(Number(id) || 0, userId);
  if (!row) throw err(404, 'That tray dose no longer exists. Refresh the tray.');
  return row;
}

/** Correct a compartment: status is 'taken' or 'skipped'. Returns the stock shortfall, if any. */
const setStatus = db.transaction((userId, id, status, reason = null) => {
  const row = ownRow(userId, id);
  const profile = getProfile(userId);
  const med = getMed(userId, row.medication_id);
  if (row.date > u.today(profile.timezone)) throw err(400, 'That dose is on a future day. Take it out of the tray instead.');
  if (status === 'skipped' && !stock.SKIP_REASONS.includes(reason)) throw err(400, 'Choose a reason the dose was not taken.');
  let shortfall = 0;
  for (const p of settle(row, med, profile)) {
    const log = partLog(p);
    if (log?.status === status && (status === 'taken' || log.reason === reason)) continue;
    if (log) stock.undoDose(log.id, userId);
    if (status === 'taken') shortfall += recordPart(row, med, p, 'From the tray');
    else
      linkPart(
        p,
        stock.recordSkip({ userId, med, scheduleId: p.schedule_id, scheduledFor: p.scheduled_for, reason, notes: 'From the tray' })
      );
  }
  return shortfall;
});

const remove = db.transaction((userId, id) => {
  const row = ownRow(userId, id);
  if (row.settled) throw err(409, 'That dose has already been recorded. Mark it as not taken instead.');
  db.prepare('DELETE FROM tray_doses WHERE id = ?').run(row.id);
});

/** Tablets in stock that will still be in date on `date` and aren't already in the tray */
function freeUnits(med, date, ignoring = []) {
  const inStock = stock
    .activeItems(med.id)
    .filter((i) => !stock.isExpired(i, date))
    .reduce((a, i) => a + i.remaining, 0);
  const inTray = db
    .prepare('SELECT id, units FROM tray_doses WHERE medication_id = ? AND settled = 0')
    .all(med.id)
    .filter((r) => !ignoring.includes(r.id))
    .reduce((a, r) => a + r.units, 0);
  return Math.max(0, inStock - inTray);
}

/** entries: [{ date, slot, units }]. Replaces compartments rather than adding to them. */
const fill = db.transaction((userId, { medicationId, stockItemId = null, entries, replace = false, allowShort = false }) => {
  const profile = getProfile(userId);
  const tz = profile.timezone;
  const med = getMed(userId, medicationId);
  if (!med) throw err(404, 'Medication not found.');
  if (med.archived) throw err(400, `${med.name} is stopped in Meditrak. Restart it there before putting it in the tray.`);
  if (med.form === 'vial') throw err(400, 'Vials cannot go in the tray.');
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_DAYS * 2) throw err(400, 'Choose at least one day and how many to put in.');

  const now = DateTime.now().setZone(tz);
  const today = now.toISODate();
  const lastAllowed = now.plus({ days: MAX_DAYS }).toISODate();
  const schedules = activeSchedules(med.id);
  const seen = new Set();
  const existing = [];
  for (const e of entries) {
    if (!e || !u.isDate(e.date) || !SLOTS.includes(e.slot) || typeof e.units !== 'number' || !(e.units > 0 && e.units <= 50))
      throw err(400, 'Each day needs a date, AM or PM, and an amount between 0 and 50.');
    const label = `${u.fmtDate(e.date)} ${e.slot.toUpperCase()}`;
    if (seen.has(label)) throw err(400, `${label} is listed twice.`);
    seen.add(label);
    if (e.date < today || e.date > lastAllowed) throw err(400, `${label} is outside the next ${MAX_DAYS} days.`);
    const row = db.prepare('SELECT * FROM tray_doses WHERE medication_id = ? AND date = ? AND slot = ?').get(med.id, e.date, e.slot);
    if (row?.settled) throw err(400, `${med.name} for ${label} has already been recorded.`);
    if (slotTime(profile, e.date, e.slot, slotOccurrences(schedules, e.date, e.slot, tz)) <= now)
      throw err(400, `${label} has already passed. Untick it, and record that dose in Meditrak.`);
    if (row) existing.push({ ...row, label });
  }
  if (existing.length && !replace)
    throw err(409, `${med.name} is already in the tray for ${existing.map((r) => r.label).join(', ')}. Replace what is there?`, 'already_filled');

  const lastDate = entries.map((e) => e.date).sort().at(-1);
  let item = null;
  if (stockItemId) {
    item = stock.activeItems(med.id).find((i) => i.id === Number(stockItemId));
    if (!item) throw err(400, 'That box is no longer in use. Scan it again.');
    if (stock.isExpired(item, lastDate))
      throw err(400, `That box expires on ${u.fmtDate(item.expiry_date)}, before the last day you chose.`);
  }
  const total = entries.reduce((a, e) => a + e.units, 0);
  const free = freeUnits(med, lastDate, existing.map((r) => r.id));
  if (total > free + EPS && !allowShort)
    throw err(
      409,
      `That needs ${u.fmtNum(total)} ${u.stockUnit(med)}, but Meditrak has ${u.fmtNum(free)} in date and not already in the tray. Fill it anyway?`,
      'short_stock'
    );

  const up = db.prepare(
    `INSERT INTO tray_doses (user_id, medication_id, stock_item_id, date, slot, units) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (medication_id, date, slot) DO UPDATE SET units = excluded.units, stock_item_id = excluded.stock_item_id`
  );
  for (const e of entries) up.run(userId, med.id, item?.id ?? null, e.date, e.slot, e.units);
  return { filled: entries.length, units: total, name: med.name };
});

function rowStatus(row) {
  if (!row.settled) return { status: 'in_tray', reason: null };
  const logs = partsOf(row).map(partLog);
  const taken = logs.filter((l) => l?.status === 'taken').length;
  const skipped = logs.filter((l) => l?.status === 'skipped');
  const reason = skipped[0]?.reason ?? null;
  if (logs.length && taken === logs.length) return { status: 'taken', reason: null };
  if (logs.length && skipped.length === logs.length) return { status: 'not_taken', reason };
  // Entries can also be cleared on the website
  return { status: taken || skipped.length ? 'partly_taken' : 'not_recorded', reason };
}

/** The tray from `from`, one entry per day, each with its AM and PM contents */
function view(userId, from, days) {
  const start = DateTime.fromISO(from, { zone: 'utc' });
  const dates = Array.from({ length: days }, (_, i) => start.plus({ days: i }).toISODate());
  const rows = db
    .prepare(
      `SELECT t.*, m.name, m.form, m.strength, m.strength_unit, m.archived FROM tray_doses t JOIN medications m ON m.id = t.medication_id
       WHERE t.user_id = ? AND t.date BETWEEN ? AND ? ORDER BY m.name COLLATE NOCASE`
    )
    .all(userId, dates[0], dates.at(-1));
  const slot = (date, s) =>
    rows
      .filter((r) => r.date === date && r.slot === s && !(r.archived && !r.settled))
      .map((r) => ({
        id: r.id,
        medication_id: r.medication_id,
        name: r.name,
        strength: `${u.fmtNum(r.strength, 3)} ${r.strength_unit}`,
        units: r.units,
        amount: `${u.fmtNum(r.units)} ${u.formName(r, r.units)}`,
        ...rowStatus(r),
      }));
  return dates.map((date) => ({ date, am: slot(date, 'am'), pm: slot(date, 'pm') }));
}

/** What the schedule says should go in each compartment, and what is already there */
function plan(med, profile, days = 28) {
  const now = DateTime.now().setZone(profile.timezone);
  const schedules = activeSchedules(med.id).filter((s) => scheduleTimes(s).length);
  const filled = new Map(
    db
      .prepare('SELECT * FROM tray_doses WHERE medication_id = ? AND date >= ?')
      .all(med.id, now.toISODate())
      .map((r) => [`${r.date}|${r.slot}`, r])
  );
  return Array.from({ length: days }, (_, i) => {
    const date = now.plus({ days: i }).toISODate();
    const day = { date };
    for (const slot of SLOTS) {
      const occ = slotOccurrences(schedules, date, slot, profile.timezone);
      const row = filled.get(`${date}|${slot}`);
      day[slot] = {
        scheduled: Number((occ.reduce((a, o) => a + o.schedule.dose, 0) / med.strength).toFixed(3)),
        in_tray: row && !row.settled ? row.units : 0,
        open: !row?.settled && slotTime(profile, date, slot, occ) > now,
      };
    }
    return day;
  });
}

function startScheduler() {
  const run = () => {
    for (const { user_id } of db.prepare('SELECT DISTINCT user_id FROM tray_doses WHERE settled = 0').all()) {
      try {
        deplete(user_id);
      } catch (e) {
        console.error('[tray] could not update the tray', e);
      }
    }
  };
  setInterval(run, 60 * 1000);
  run();
}

module.exports = { deplete, setStatus, remove, fill, view, plan, freeUnits, startScheduler };
