// A person's blood results as plain data. Used by the Claude connector.
const db = require('./db');

/** 'low' / 'high' / '' against the type's reference range */
const flag = (t, v) => (t.range_min !== null && v < t.range_min ? 'low' : t.range_max !== null && v > t.range_max ? 'high' : '');

/** Every non-archived test with its results, oldest first; `from` / `to` are optional ISO dates */
function bloodResults(userId, { from = null, to = null } = {}) {
  const types = db
    .prepare('SELECT * FROM blood_test_types WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE')
    .all(userId);
  const resultsFor = db.prepare(
    `SELECT r.value, b.taken_on FROM blood_test_results r JOIN blood_tests b ON b.id = r.blood_test_id
     WHERE r.type_id = @type AND b.user_id = @user
       AND (@from IS NULL OR b.taken_on >= @from) AND (@to IS NULL OR b.taken_on <= @to)
     ORDER BY b.taken_on, b.id`
  );
  const status = (t, v) => (t.range_min === null && t.range_max === null ? 'no range set' : flag(t, v) || 'in range');
  return {
    tests: types.map((t) => ({
      name: t.name,
      unit: t.unit,
      range_min: t.range_min,
      range_max: t.range_max,
      notes: t.notes,
      results: resultsFor
        .all({ type: t.id, user: userId, from, to })
        .map((r) => ({ taken_on: r.taken_on, value: r.value, status: status(t, r.value) })),
    })),
    blood_draw_notes: db
      .prepare(
        `SELECT taken_on, notes FROM blood_tests WHERE user_id = @user AND notes IS NOT NULL
           AND (@from IS NULL OR taken_on >= @from) AND (@to IS NULL OR taken_on <= @to) ORDER BY taken_on, id`
      )
      .all({ user: userId, from, to }),
  };
}

module.exports = { bloodResults, flag };
