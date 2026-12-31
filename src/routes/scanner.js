// API for the barcode scanner app (scanner-app/): receiving stock by barcode,
// filling the medication tray, and correcting what was taken.
// Mounted at /api/v1/scanner; req.apiUserId comes from the API key.
const crypto = require('crypto');
const router = require('express').Router();
const db = require('../db');
const stock = require('../stock');
const tray = require('../tray');
const u = require('../util');
const { medLabel } = require('../medlist');
const { parseMed, parseStock } = require('../medforms');
const { parseBarcode } = require('../barcode');

const fail = (status, message, code) => {
  throw Object.assign(new u.HttpError(status, message), code ? { code } : {});
};

router.use((req, res, next) => {
  req.profile = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(req.apiUserId);
  if (!req.profile) return next(new u.HttpError(404, 'Set up your profile on the Meditrak website first.'));
  req.tz = req.profile.timezone;
  next();
});

/** Run a save once per request_id, so the app can safely retry when a reply gets lost */
const once = db.transaction((req, fn) => {
  const id = u.str(req.body?.request_id);
  if (!id || id.length > 100) fail(400, 'request_id is required.');
  const hash = crypto.createHash('sha256').update(req.path).update(JSON.stringify(req.body)).digest('hex');
  const seen = db.prepare('SELECT * FROM api_requests WHERE user_id = ? AND request_id = ?').get(req.apiUserId, id);
  if (seen) {
    if (seen.body_hash !== hash)
      fail(409, 'This was already saved, before your last changes. Check it on the Meditrak website.', 'already_saved');
    return JSON.parse(seen.response);
  }
  const out = fn();
  const now = new Date();
  db.prepare('DELETE FROM api_requests WHERE created_at < ?').run(new Date(now - 7 * 86400000).toISOString());
  db.prepare('INSERT INTO api_requests (user_id, request_id, body_hash, response, created_at) VALUES (?, ?, ?, ?, ?)').run(
    req.apiUserId, id, hash, JSON.stringify(out), now.toISOString()
  );
  return out;
});

const getMed = (req, id) =>
  db.prepare('SELECT * FROM medications WHERE id = ? AND user_id = ?').get(Number(id) || 0, req.apiUserId) || fail(404, 'Medication not found.');

const brief = (m) => ({ id: m.id, name: m.name, label: medLabel(m), form: m.form, strength: m.strength, strength_unit: m.strength_unit, stopped: !!m.archived });

function detail(req, med) {
  const today = u.today(req.tz);
  return {
    ...brief(med),
    boxes: stock
      .activeItems(med.id)
      .filter((i) => i.remaining > 0 && !stock.isExpired(i, today))
      .map((i) => ({ id: i.id, lot: i.batch, expiry: i.expiry_date, remaining: i.remaining })),
    free: med.form === 'vial' ? null : tray.freeUnits(med, today),
    plan: med.form === 'vial' ? [] : tray.plan(med, req.profile),
  };
}

router.get('/status', (req, res) => {
  res.json({
    person: req.profile.display_name,
    today: u.today(req.tz),
    tray_am_time: req.profile.tray_am_time,
    tray_pm_time: req.profile.tray_pm_time,
    strength_units: u.STRENGTH_UNITS,
    reasons: stock.SKIP_REASONS,
    medications: db
      .prepare('SELECT * FROM medications WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE')
      .all(req.apiUserId)
      .map(brief),
  });
});

router.post('/settings', (req, res) => {
  const { tray_am_time: am, tray_pm_time: pm } = req.body || {};
  if (!/^(0\d|1[01]):[0-5]\d$/.test(am || '')) fail(400, 'The AM time must be between 00:00 and 11:59.');
  if (!/^(1[2-9]|2[0-3]):[0-5]\d$/.test(pm || '')) fail(400, 'The PM time must be between 12:00 and 23:59.');
  db.prepare('UPDATE profiles SET tray_am_time = ?, tray_pm_time = ? WHERE user_id = ?').run(am, pm, req.apiUserId);
  res.json({ ok: true });
});

// ---- Barcodes and receiving stock ----------------------------------------
const findBarcode = (req, code) => db.prepare('SELECT * FROM medication_barcodes WHERE user_id = ? AND code = ?').get(req.apiUserId, code);

router.post('/lookup', (req, res) => {
  const scan = parseBarcode(req.body?.barcode);
  if (!scan) fail(400, 'That barcode could not be read. Try again.');
  const known = findBarcode(req, scan.code);
  tray.deplete(req.apiUserId);
  res.json({
    ...scan,
    medication: known ? detail(req, getMed(req, known.medication_id)) : null,
    pack_quantity: known?.pack_quantity ?? null,
  });
});

router.get('/medications/:id', (req, res) => {
  tray.deplete(req.apiUserId);
  res.json(detail(req, getMed(req, req.params.id)));
});

router.post('/received', (req, res) => {
  const b = req.body || {};
  const out = once(req, () => {
    const scan = parseBarcode(b.barcode);
    if (!scan) fail(400, 'Scan a barcode first.');

    let med;
    let created = false;
    if (b.new_medication) {
      const { v, errors } = parseMed(b.new_medication);
      if (errors.length) fail(400, errors.join(' '));
      const same = db
        .prepare(
          `SELECT * FROM medications WHERE user_id = ? AND name = ? COLLATE NOCASE AND form = ? AND strength = ? AND strength_unit = ?`
        )
        .get(req.apiUserId, v.name, v.form, v.strength, v.strength_unit);
      if (same)
        fail(409, `${medLabel(same)} is already in Meditrak${same.archived ? ', but stopped. Restart it there first.' : '. Choose it from the list instead.'}`, 'medication_exists');
      const id = db
        .prepare(
          `INSERT INTO medications (user_id, name, form, strength, strength_unit, default_dose, low_stock_threshold, instructions)
           VALUES (@user_id, @name, @form, @strength, @strength_unit, @default_dose, @low_stock_threshold, @instructions)`
        )
        .run({ ...v, user_id: req.apiUserId }).lastInsertRowid;
      med = getMed(req, id);
      created = true;
    } else med = getMed(req, b.medication_id);

    const { v, errors } = parseStock(med, { ...b, batch: b.lot, received_date: u.today(req.tz) }, true);
    if (errors.length) fail(400, errors.join(' '));

    const known = findBarcode(req, scan.code);
    if (known && known.medication_id !== med.id && !b.reassign)
      fail(409, `This barcode belongs to ${medLabel(getMed(req, known.medication_id))}. Move it to ${medLabel(med)}?`, 'barcode_taken');
    db.prepare(
      `INSERT INTO medication_barcodes (user_id, code, medication_id, pack_quantity) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, code) DO UPDATE SET medication_id = excluded.medication_id, pack_quantity = excluded.pack_quantity`
    ).run(req.apiUserId, scan.code, med.id, med.form === 'vial' ? v.volume_ml : v.quantity);

    const ins = db.prepare(
      `INSERT INTO stock_items (medication_id, batch, expiry_date, received_date, quantity, concentration, volume_ml, remaining, notes)
       VALUES (@medication_id, @batch, @expiry_date, @received_date, @quantity, @concentration, @volume_ml, @remaining, @notes)`
    );
    for (let i = 0; i < v.count; i++) ins.run({ ...v, medication_id: med.id });
    return { medication: brief(med), created, count: v.count };
  });
  res.json(out);
});

// ---- Tray -----------------------------------------------------------------
router.get('/tray', (req, res) => {
  tray.deplete(req.apiUserId);
  const today = u.today(req.tz);
  const from = u.isDate(req.query.from) ? req.query.from : today;
  const days = Math.min(31, Math.max(1, Math.floor(Number(req.query.days)) || 7));
  res.json({ today, days: tray.view(req.apiUserId, from, days) });
});

router.post('/tray/fill', (req, res) => {
  const b = req.body || {};
  tray.deplete(req.apiUserId);
  res.json(
    once(req, () =>
      tray.fill(req.apiUserId, {
        medicationId: b.medication_id,
        stockItemId: b.stock_item_id,
        entries: b.entries,
        replace: b.replace === true,
        allowShort: b.allow_short === true,
      })
    )
  );
});

router.post('/tray/:id/taken', (req, res) => {
  res.json({ ok: true, shortfall: tray.setStatus(req.apiUserId, req.params.id, 'taken') });
});
router.post('/tray/:id/not-taken', (req, res) => {
  tray.setStatus(req.apiUserId, req.params.id, 'skipped', req.body?.reason);
  res.json({ ok: true });
});
router.post('/tray/:id/remove', (req, res) => {
  tray.remove(req.apiUserId, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
