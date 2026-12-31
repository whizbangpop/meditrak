// Validation for medicines and stock items, shared by the web forms and the scanner API.
const u = require('./util');

function parseMed(b) {
  const v = {
    name: u.str(b.name),
    form: b.form,
    strength: u.num(b.strength),
    strength_unit: u.STRENGTH_UNITS.includes(b.strength_unit) ? b.strength_unit : 'mg',
    default_dose: u.num(b.default_dose),
    low_stock_threshold: u.num(b.low_stock_threshold),
    instructions: u.str(b.instructions),
  };
  const e = [];
  if (!v.name) e.push('Enter a name.');
  if (!u.FORMS.includes(v.form)) e.push('Choose tablet, capsule or vial.');
  if (!(v.strength > 0)) e.push(v.form === 'vial' ? 'Enter the typical concentration per ml.' : `Enter the strength per ${v.form || 'tablet'}.`);
  if (v.default_dose === null) {
    if (v.form === 'vial') e.push('Enter a default dose for this vial medication.');
    else v.default_dose = v.strength;
  } else if (!(v.default_dose > 0)) e.push('Default dose must be more than zero.');
  if (v.low_stock_threshold !== null && !(v.low_stock_threshold >= 0)) e.push('Low stock level must be zero or more.');
  return { v, errors: e };
}

function parseStock(med, b, isNew) {
  const v = {
    batch: u.str(b.batch),
    expiry_date: u.str(b.expiry_date),
    received_date: u.str(b.received_date),
    notes: u.str(b.notes),
  };
  const e = [];
  if (v.expiry_date && !u.isDate(v.expiry_date)) e.push('Expiry date is not valid.');
  if (v.received_date && !u.isDate(v.received_date)) e.push('Received date is not valid.');
  if (med.form === 'vial') {
    v.concentration = u.num(b.concentration);
    v.volume_ml = u.num(b.volume_ml);
    v.quantity = null;
    if (!(v.concentration > 0)) e.push(`Enter the strength (${u.concUnit(med)}).`);
    if (!(v.volume_ml > 0)) e.push('Enter the total volume in ml.');
    v.remaining = isNew ? v.volume_ml : u.num(b.remaining);
    if (!(v.remaining >= 0)) e.push('Remaining volume must be zero or more.');
  } else {
    v.quantity = u.num(b.quantity);
    v.concentration = null;
    v.volume_ml = null;
    if (!(v.quantity > 0) || !Number.isInteger(v.quantity)) e.push(`Enter how many ${med.form}s are in the box.`);
    v.remaining = isNew ? v.quantity : u.num(b.remaining);
    if (!(v.remaining >= 0)) e.push('Remaining must be zero or more.');
  }
  v.count = isNew ? u.num(b.count) ?? 1 : 1;
  if (!Number.isInteger(v.count) || v.count < 1 || v.count > 50) e.push('Number of identical items must be 1–50.');
  return { v, errors: e };
}

module.exports = { parseMed, parseStock };
