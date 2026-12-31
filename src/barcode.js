// Reads what a scanner sends: plain retail barcodes (EAN/UPC) and GS1 codes
// (the DataMatrix on medicine packs), which also carry the expiry and LOT.
const { DateTime } = require('luxon');

const GS = '\x1d';
// Application identifiers whose value has a set length; others end at a GS
const FIXED = { '00': 18, '01': 14, '02': 14, 11: 6, 12: 6, 13: 6, 15: 6, 16: 6, 17: 6, 20: 2 };
const VARIABLE = { 10: 20, 21: 20, 22: 20, 30: 8, 37: 8, 240: 30, 241: 30, 250: 30, 710: 20, 711: 20, 712: 20, 713: 20, 714: 20, 715: 20, 716: 20 };

function validCheckDigit(digits) {
  let sum = 0;
  for (let i = digits.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(digits[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/** YYMMDD, where day 00 means the end of the month */
function gs1Date(v) {
  if (!/^\d{6}$/.test(v)) return null;
  const day = Number(v.slice(4));
  const dt = DateTime.fromObject({ year: 2000 + Number(v.slice(0, 2)), month: Number(v.slice(2, 4)), day: day || 1 });
  if (!dt.isValid) return null;
  return (day ? dt : dt.endOf('month')).toISODate();
}

function parseGs1(s) {
  const out = {};
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const ai = [s.slice(i, i + 2), s.slice(i, i + 3)].find((k) => FIXED[k] || VARIABLE[k]);
    if (!ai) break;
    i += ai.length;
    let end;
    if (FIXED[ai]) end = i + FIXED[ai];
    else {
      end = s.indexOf(GS, i);
      if (end < 0) end = s.length;
      if (end - i > VARIABLE[ai]) break; // separator lost: don't guess where the value ends
    }
    const v = s.slice(i, end);
    if (FIXED[ai] && v.length !== FIXED[ai]) break;
    out[ai] = v;
    i = end;
  }
  return out;
}

/** { code, expiry, lot, prescription } or null when there's nothing usable */
function parseBarcode(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.replace(/^[\s\0]+|[\s\0]+$/g, '').replace(/^\][A-Za-z][0-9A-Za-z]/, '');
  while (s[0] === GS) s = s.slice(1);
  if (!s || s.length > 200) return null;

  if (/^01\d{14}/.test(s) && validCheckDigit(s.slice(2, 16))) {
    const g = parseGs1(s);
    return { code: g['01'], expiry: gs1Date(g['17'] || ''), lot: g['10']?.trim() || null, prescription: false };
  }
  if (/^(\d{8}|\d{12,14})$/.test(s) && validCheckDigit(s)) s = s.padStart(14, '0');
  // NHS electronic prescription IDs are different on every prescription
  const prescription = /^[0-9A-F]{6}-[0-9A-Z]{6}-[0-9A-F]{5}[0-9A-Z+]$/i.test(s);
  return { code: s, expiry: null, lot: null, prescription };
}

module.exports = { parseBarcode };
