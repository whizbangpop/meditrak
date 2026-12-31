const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DateTime } = require('luxon');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meditrak-test-'));
delete process.env.DATABASE_PATH;
const app = require('../src/server');
const db = require('../src/db');
const tray = require('../src/tray');
const { parseBarcode } = require('../src/barcode');
const { createToken, SCANNER_SCOPES } = require('../src/apitokens');

// A zone where it is now between 01:00 and 02:00, so today's compartments are still open
const TZ = (() => {
  const off = (1 - new Date().getUTCHours() + 24) % 24;
  return off === 0 ? 'Etc/UTC' : off <= 12 ? `Etc/GMT-${off}` : `Etc/GMT+${24 - off}`;
})();
const day = (n) => DateTime.now().setZone(TZ).plus({ days: n }).toISODate();
const at = (n, time) => DateTime.fromISO(`${day(n)}T${time}`, { zone: TZ });

let server, base, n = 0;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
test.after(() => server.close());

function person() {
  const id = db.prepare("INSERT INTO users (issuer, subject) VALUES ('t', ?)").run(`u${++n}`).lastInsertRowid;
  db.prepare('INSERT INTO profiles (user_id, display_name, timezone) VALUES (?, ?, ?)').run(id, 'Test', TZ);
  const key = createToken(id, 'scanner', { scopes: SCANNER_SCOPES });
  const call = async (method, url, body) => {
    const r = await fetch(base + url, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  const p = { id, get: (url) => call('GET', url), post: (url, body = {}) => call('POST', url, { request_id: `r${++n}`, ...body }), raw: call };
  p.med = ({ times, stock = 100, expiry = day(300), strength = 5, dose = 5 } = {}) => {
    const med = db.prepare("INSERT INTO medications (user_id, name, form, strength, default_dose) VALUES (?, ?, 'tablet', ?, ?)").run(id, `Med ${++n}`, strength, dose).lastInsertRowid;
    if (stock) db.prepare('INSERT INTO stock_items (medication_id, batch, expiry_date, quantity, remaining) VALUES (?, ?, ?, ?, ?)').run(med, 'L1', expiry, stock, stock);
    if (times) db.prepare("INSERT INTO schedules (medication_id, dose, frequency, times, start_date) VALUES (?, ?, 'daily', ?, ?)").run(med, dose, JSON.stringify(times), day(-30));
    return med;
  };
  p.logs = (med) => db.prepare('SELECT * FROM dose_logs WHERE medication_id = ? ORDER BY scheduled_for').all(med);
  p.left = (med) => db.prepare('SELECT SUM(remaining) AS n FROM stock_items WHERE medication_id = ?').get(med).n;
  p.past = (med, slot = 'am', units = 1) =>
    db.prepare('INSERT INTO tray_doses (user_id, medication_id, date, slot, units) VALUES (?, ?, ?, ?, ?)').run(id, med, day(-1), slot, units).lastInsertRowid;
  return p;
}
const EAN = '5012345678900';

test('barcodes: EAN-13 and GS1 DataMatrix of the same pack share a code', () => {
  const gs1 = parseBarcode(`\x1d01${EAN.padStart(14, '0')}1727030010AB12\x1d21SER9`);
  assert.equal(parseBarcode(EAN).code, gs1.code);
  assert.equal(gs1.expiry, '2027-03-31'); // day 00 = end of month
  assert.equal(gs1.lot, 'AB12');
  // serial before LOT, and an AIM prefix
  const other = parseBarcode(`]d201${EAN.padStart(14, '0')}21SER9\x1d10XY\x1d17280229`);
  assert.deepEqual([other.lot, other.expiry], ['XY', '2028-02-29']);
  assert.equal(parseBarcode('RX-00123').code, 'RX-00123');
  assert.equal(parseBarcode('0A1B2C-ABC123-0A1B2X').prescription, true);
  assert.equal(parseBarcode('  '), null);
});

test('read-only keys cannot use the scanner API', async () => {
  const p = person();
  const key = createToken(p.id, 'printer');
  const r = await fetch(`${base}/scanner/status`, { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(r.status, 403);
});

test('receiving: new barcode creates the medicine, then it is recognised', async () => {
  const p = person();
  assert.equal((await p.post('/scanner/lookup', { barcode: EAN })).body.medication, null);
  const body = {
    request_id: 'same', barcode: EAN, lot: 'LOT1', expiry_date: day(200), quantity: 28,
    new_medication: { name: 'Ramipril', form: 'capsule', strength: 5, strength_unit: 'mg' },
  };
  const first = await p.post('/scanner/received', body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual((await p.post('/scanner/received', body)).body, first.body); // a retry
  assert.equal((await p.post('/scanner/received', { ...body, quantity: 56 })).body.code, 'already_saved');

  const known = (await p.post('/scanner/lookup', { barcode: EAN })).body;
  assert.equal(known.medication.label, 'Ramipril 5 mg');
  assert.equal(known.pack_quantity, 28);
  assert.equal(known.medication.boxes.length, 1); // the retry did not add a second
  assert.equal(known.medication.boxes[0].lot, 'LOT1');

  const dup = await p.post('/scanner/received', { ...body, request_id: 'x', barcode: 'OTHER' });
  assert.equal(dup.body.code, 'medication_exists');
});

test('receiving: moving a barcode to another medicine needs confirming, and failures save nothing', async () => {
  const p = person();
  const [a, b] = [p.med({ stock: 0 }), p.med({ stock: 0 })];
  const rec = (x) => p.post('/scanner/received', { barcode: 'X1', quantity: 10, lot: 'L', ...x });
  assert.equal((await rec({ medication_id: a })).status, 200);
  assert.equal((await rec({ medication_id: b })).body.code, 'barcode_taken');
  assert.equal(p.left(b), null);
  assert.equal((await rec({ medication_id: b, reassign: true })).status, 200);
  assert.equal((await rec({ medication_id: b, quantity: 0 })).status, 400);
  const theirs = person().med();
  assert.equal((await rec({ medication_id: theirs })).status, 404); // someone else's medicine
});

test('tray: filling keeps stock, depleting records scheduled doses once', async () => {
  const p = person();
  const med = p.med({ times: ['08:00', '20:00'] });
  const entries = [day(0), day(1)].flatMap((date) => ['am', 'pm'].map((slot) => ({ date, slot, units: 1 })));
  const box = (await p.get(`/scanner/medications/${med}`)).body.boxes[0].id;
  const r = await p.post('/scanner/tray/fill', { medication_id: med, stock_item_id: box, entries });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(p.left(med), 100);
  assert.equal((await p.get(`/scanner/medications/${med}`)).body.free, 96);

  tray.deplete(p.id, at(0, '09:59'));
  assert.equal(p.logs(med).length, 0);
  tray.deplete(p.id, at(0, '10:00'));
  tray.deplete(p.id, at(0, '10:01'));
  assert.equal(p.logs(med).length, 1);
  assert.equal(p.logs(med)[0].scheduled_for, at(0, '08:00').toUTC().toISO()); // the chart's own slot
  assert.equal(p.left(med), 99);
  tray.deplete(p.id, at(3, '12:00')); // catches up after downtime
  assert.equal(p.logs(med).length, 4);
  assert.equal(p.left(med), 96);
});

test('tray: a dose already recorded in Meditrak is not recorded again', async () => {
  const p = person();
  const med = p.med({ times: ['08:00'] });
  await p.post('/scanner/tray/fill', { medication_id: med, entries: [{ date: day(0), slot: 'am', units: 1 }] });
  const s = db.prepare('SELECT * FROM schedules WHERE medication_id = ?').get(med);
  require('../src/stock').recordSkip({ userId: p.id, med: { id: med }, scheduleId: s.id, scheduledFor: at(0, '08:00').toUTC().toISO(), reason: 'Forgot' });
  tray.deplete(p.id, at(0, '11:00'));
  assert.equal(p.logs(med).length, 1);
  assert.equal(p.left(med), 100);
  assert.equal((await p.get('/scanner/tray')).body.days[0].am[0].status, 'not_taken');
});

test('tray: two scheduled times in one half share the compartment; a late dose waits for its time', () => {
  const p = person();
  const med = p.med({ times: ['14:00', '22:30'] });
  db.prepare("INSERT INTO tray_doses (user_id, medication_id, date, slot, units) VALUES (?, ?, ?, 'pm', 2)").run(p.id, med, day(0));
  tray.deplete(p.id, at(0, '22:15'));
  assert.equal(p.logs(med).length, 0);
  tray.deplete(p.id, at(0, '22:30'));
  assert.deepEqual(p.logs(med).map((l) => l.dose), [5, 5]);
});

test('tray: not taken syncs as a skipped dose, restores stock, and can be corrected', async () => {
  const p = person();
  for (const times of [['08:00'], undefined]) { // with and without a schedule
    const med = p.med({ times });
    const id = p.past(med);
    await p.get('/scanner/tray');
    assert.equal(p.left(med), 99);
    assert.equal((await p.post(`/scanner/tray/${id}/not-taken`, {})).status, 400); // reason required
    assert.equal((await p.post(`/scanner/tray/${id}/not-taken`, { reason: 'Forgot' })).status, 200);
    assert.deepEqual(p.logs(med).map((l) => [l.status, l.reason]), [['skipped', 'Forgot']]);
    assert.equal(p.left(med), 100);
    tray.deplete(p.id);
    assert.equal(p.logs(med)[0].status, 'skipped');
    await p.post(`/scanner/tray/${id}/taken`);
    assert.deepEqual(p.logs(med).map((l) => l.status), ['taken']);
    assert.equal(p.left(med), 99);
    // cleared on the website: shown as such, and not recorded again
    require('../src/stock').undoDose(p.logs(med)[0].id, p.id);
    tray.deplete(p.id);
    const row = (await p.get(`/scanner/tray?from=${day(-1)}`)).body.days[0].am.find((x) => x.id === id);
    assert.equal(row.status, 'not_recorded');
  }
});

test('tray: safety checks when filling', async () => {
  const p = person();
  const med = p.med({ stock: 3 });
  const fill = (x) => p.post('/scanner/tray/fill', { medication_id: med, ...x });
  const one = [{ date: day(1), slot: 'am', units: 1 }];
  assert.equal((await fill({ entries: one })).status, 200);
  assert.equal((await fill({ entries: one })).body.code, 'already_filled');
  assert.equal((await fill({ entries: one, replace: true })).status, 200);
  assert.equal(db.prepare('SELECT SUM(units) AS n FROM tray_doses WHERE medication_id = ?').get(med).n, 1); // replaced, not doubled
  const three = [{ date: day(2), slot: 'pm', units: 3 }];
  assert.equal((await fill({ entries: three })).body.code, 'short_stock');
  assert.equal((await fill({ entries: three, allow_short: true })).status, 200);
  assert.equal((await fill({ entries: [{ date: day(-1), slot: 'am', units: 1 }] })).status, 400);
  assert.equal((await fill({ entries: [{ date: day(3), slot: 'am', units: '1' }] })).status, 400);

  const old = p.med({ expiry: day(2) });
  const box = (await p.get(`/scanner/medications/${old}`)).body.boxes[0].id;
  const r = await fill({ medication_id: old, stock_item_id: box, entries: [{ date: day(3), slot: 'am', units: 1 }] });
  assert.match(r.body.error, /expires/);
});

test('tray: future doses can be removed but not marked; stopped medicines are never recorded', async () => {
  const p = person();
  const med = p.med();
  await p.post('/scanner/tray/fill', { medication_id: med, entries: [{ date: day(1), slot: 'am', units: 1 }] });
  const { id } = db.prepare('SELECT id FROM tray_doses WHERE medication_id = ?').get(med);
  assert.equal((await p.post(`/scanner/tray/${id}/taken`)).status, 400);
  assert.equal((await person().post(`/scanner/tray/${id}/remove`)).status, 404); // someone else
  assert.equal((await p.post(`/scanner/tray/${id}/remove`)).status, 200);
  const stopped = p.med();
  p.past(stopped);
  db.prepare('UPDATE medications SET archived = 1 WHERE id = ?').run(stopped);
  tray.deplete(p.id);
  assert.equal(p.logs(stopped).length, 0);
});

test('settings and plan', async () => {
  const p = person();
  assert.equal((await p.post('/scanner/settings', { tray_am_time: '12:30', tray_pm_time: '22:00' })).status, 400);
  assert.equal((await p.post('/scanner/settings', { tray_am_time: '09:00', tray_pm_time: '21:00' })).status, 200);
  const med = p.med({ times: ['08:00'], dose: 10 });
  const plan = (await p.get(`/scanner/medications/${med}`)).body.plan;
  assert.equal(plan.length, 28);
  assert.deepEqual([plan[1].am.scheduled, plan[1].pm.scheduled], [2, 0]);
});
