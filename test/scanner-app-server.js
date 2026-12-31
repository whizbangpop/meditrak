// A throwaway Meditrak with sample data, started by the scanner app's own tests
// (scanner-app/app/src/test). Prints the pairing code as one line of JSON.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DateTime } = require('luxon');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meditrak-app-test-'));
delete process.env.DATABASE_PATH;
const app = require('../src/server');
const db = require('../src/db');
const { createToken, SCANNER_SCOPES } = require('../src/apitokens');

// A zone where it is just after 01:00, so today's AM and PM are both still to come
const off = (1 - new Date().getUTCHours() + 24) % 24;
const tz = off === 0 ? 'Etc/UTC' : off <= 12 ? `Etc/GMT-${off}` : `Etc/GMT+${24 - off}`;
const day = (n) => DateTime.now().setZone(tz).plus({ days: n }).toISODate();

const user = db.prepare("INSERT INTO users (issuer, subject) VALUES ('test', 'app')").run().lastInsertRowid;
db.prepare("INSERT INTO profiles (user_id, display_name, timezone) VALUES (?, 'Sam', ?)").run(user, tz);
const med = (name, strength, dose, times) => {
  const id = db
    .prepare("INSERT INTO medications (user_id, name, form, strength, default_dose) VALUES (?, ?, 'tablet', ?, ?)")
    .run(user, name, strength, dose).lastInsertRowid;
  db.prepare("INSERT INTO schedules (medication_id, dose, frequency, times, start_date) VALUES (?, ?, 'daily', ?, ?)").run(id, dose, JSON.stringify(times), day(-30));
  db.prepare("INSERT INTO stock_items (medication_id, batch, expiry_date, quantity, remaining) VALUES (?, 'RA100', ?, 56, 56)").run(id, day(400));
  return id;
};
const ramipril = med('Ramipril', 5, 5, ['08:00']);
const metformin = med('Metformin', 500, 1000, ['08:00', '18:00']);
db.prepare("INSERT INTO medication_barcodes (user_id, code, medication_id, pack_quantity) VALUES (?, '05012345678900', ?, 28)").run(user, ramipril);
for (const d of [-1, 0])
  for (const slot of ['am', 'pm'])
    db.prepare('INSERT INTO tray_doses (user_id, medication_id, date, slot, units) VALUES (?, ?, ?, ?, 2)').run(user, metformin, day(d), slot);

const server = app.listen(0, '127.0.0.1', () => {
  const key = createToken(user, 'App test', { scopes: SCANNER_SCOPES });
  console.log(JSON.stringify({ meditrak: `http://127.0.0.1:${server.address().port}`, key }));
});
process.stdin.resume();
process.stdin.on('end', () => process.exit(0)); // stop with the tests
