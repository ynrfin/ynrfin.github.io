/*
 * Stacking Calculator engine.
 * Pure tape state, exact rational arithmetic, and edit recomputation.
 * Works as a classic browser script (window.CalculatorEngine) and in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CalculatorEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_INT_DIGITS = 12;
  const MAX_FRAC_DIGITS = 6;
  const OPERATORS = ['+', '-', '*', '/'];
  const RULES = ['+', '-', '*', '/', '='];
  const ERROR_CODES = ['DIVIDE_ZERO', 'OVERFLOW'];
  const ENTRY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{0,6})?$/;

  // 999,999,999,999.999999 — the largest value that fits 12 integer and 6 decimal digits.
  const MAX_ABS = makeRat(999999999999999999n, 1000000n);

  class ArithmeticError extends Error {
    constructor(code, rowIndex) {
      super(code);
      this.name = 'ArithmeticError';
      this.code = code;
      this.rowIndex = rowIndex;
    }
  }

  class StructuralError extends Error {
    constructor(message) {
      super(message);
      this.name = 'StructuralError';
    }
  }

  // ---------- Exact rational arithmetic ----------

  function absBig(n) {
    return n < 0n ? -n : n;
  }

  function gcd(a, b) {
    a = absBig(a);
    b = absBig(b);
    while (b !== 0n) {
      const t = a % b;
      a = b;
      b = t;
    }
    return a;
  }

  function makeRat(n, d) {
    n = BigInt(n);
    if (d === undefined) d = 1n;
    d = BigInt(d);
    if (d === 0n) throw new RangeError('Denominator cannot be zero');
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    if (n === 0n) return { n: 0n, d: 1n };
    const g = gcd(n, d);
    return { n: n / g, d: d / g };
  }

  const ZERO = makeRat(0n);
  const ONE = makeRat(1n);
  const HUNDRED = makeRat(100n);

  function add(a, b) {
    return makeRat(a.n * b.d + b.n * a.d, a.d * b.d);
  }

  function sub(a, b) {
    return makeRat(a.n * b.d - b.n * a.d, a.d * b.d);
  }

  function mul(a, b) {
    return makeRat(a.n * b.n, a.d * b.d);
  }

  function div(a, b) {
    if (b.n === 0n) throw new RangeError('Division by zero');
    return makeRat(a.n * b.d, a.d * b.n);
  }

  function ratEq(a, b) {
    return a.n === b.n && a.d === b.d;
  }

  function compareAbs(a, b) {
    const left = absBig(a.n) * b.d;
    const right = absBig(b.n) * a.d;
    return left === right ? 0 : left > right ? 1 : -1;
  }

  function fromDecimalString(raw) {
    if (typeof raw !== 'string' || !ENTRY_RE.test(raw)) {
      throw new RangeError('Invalid decimal entry');
    }
    const dot = raw.indexOf('.');
    const intPart = dot === -1 ? raw : raw.slice(0, dot);
    const fracPart = dot === -1 ? '' : raw.slice(dot + 1);
    const digits = (intPart + fracPart).replace(/^0+(?=\d)/, '');
    return makeRat(BigInt(digits || '0'), 10n ** BigInt(fracPart.length));
  }

  function parseEntry(raw) {
    return fromDecimalString(raw);
  }

  // Returns the exact decimal string rounded half away from zero to maxDecimals.
  function toDisplayDecimal(value, maxDecimals) {
    if (maxDecimals === undefined) maxDecimals = MAX_FRAC_DIGITS;
    const negative = value.n < 0n;
    const absN = negative ? -value.n : value.n;
    const scale = 10n ** BigInt(maxDecimals);
    const scaledNum = absN * scale;
    const isRounded = scaledNum % value.d !== 0n;
    const q = (2n * scaledNum + value.d) / (2n * value.d);
    if (q === 0n) return { text: '0', rounded: isRounded };

    const digits = q.toString();
    let intPart;
    let fracPart;
    if (maxDecimals === 0) {
      intPart = digits;
      fracPart = '';
    } else {
      const padded = digits.padStart(maxDecimals + 1, '0');
      intPart = padded.slice(0, -maxDecimals);
      fracPart = padded.slice(-maxDecimals).replace(/0+$/, '');
    }
    return {
      text: (negative ? '-' : '') + intPart + (fracPart ? '.' + fracPart : ''),
      rounded: isRounded
    };
  }

  function toEntryString(value) {
    return toDisplayDecimal(value, MAX_FRAC_DIGITS).text;
  }

  // ---------- State helpers ----------

  function createState() {
    return { rows: [], entry: null, entryPercent: false, error: null };
  }

  function cloneRows(rows) {
    return rows.map(function (row) {
      return {
        left: row.left,
        right: row.right
          ? { value: row.right.value, percent: row.right.percent }
          : null,
        rule: row.rule
      };
    });
  }

  function getLiveRowIndex(rows) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].left !== null) return i;
    }
    return -1;
  }

  function checkLimit(value, rowIndex) {
    if (compareAbs(value, MAX_ABS) > 0) {
      throw new ArithmeticError('OVERFLOW', rowIndex);
    }
    return value;
  }

  function applyOp(left, op, right, rowIndex) {
    let result;
    switch (op) {
      case '+':
        result = add(left, right);
        break;
      case '-':
        result = sub(left, right);
        break;
      case '*':
        result = mul(left, right);
        break;
      case '/':
        if (right.n === 0n) throw new ArithmeticError('DIVIDE_ZERO', rowIndex);
        result = div(left, right);
        break;
      default:
        throw new StructuralError('Unknown operator');
    }
    return checkLimit(result, rowIndex);
  }

  // The effective value of an operand, accounting for a trailing `%`.
  function effectiveValue(operand, operatorContext, base) {
    if (!operand.percent) return operand.value;
    const fraction = div(operand.value, HUNDRED);
    if (operatorContext === '+' || operatorContext === '-') {
      if (base === null) throw new StructuralError('Percent base is missing');
      return mul(base, fraction);
    }
    return fraction;
  }

  /*
   * Replays the tape from the top and writes every computed total into the row
   * that follows its operand. With allowAppend, a missing final total row is
   * created (used while committing a new operand).
   */
  function evaluateRows(inputRows, options) {
    const allowAppend = Boolean(options && options.allowAppend);
    const rows = cloneRows(inputRows);
    let base = null;
    let pending = null;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.rule !== null && RULES.indexOf(row.rule) === -1) {
        throw new StructuralError('Unknown rule');
      }
      if (row.rule !== null && row.right === null) {
        throw new StructuralError('Rule without operand');
      }
      if (row.right === null) {
        if (row.left === null) throw new StructuralError('Empty tape row');
        continue;
      }
      if (row.rule === null) throw new StructuralError('Operand without rule');

      let result;
      let nextPending;

      if (pending !== null) {
        if (base === null) throw new StructuralError('Pending operator without base');
        const eff = effectiveValue(row.right, pending, base);
        result = applyOp(base, pending, eff, i);
        nextPending = row.rule === '=' ? null : row.rule;
      } else if (row.left !== null) {
        if (base === null) throw new StructuralError('Anchored operand without base');
        if (row.rule === '=') throw new StructuralError('Equals cannot anchor an operand');
        const op = row.rule;
        const eff = effectiveValue(row.right, op, base);
        result = applyOp(base, op, eff, i);
        nextPending = op;
      } else {
        const eff = effectiveValue(row.right, null, null);
        if (row.rule === '=') {
          result = checkLimit(eff, i);
          nextPending = null;
        } else {
          base = eff;
          pending = row.rule;
          continue;
        }
      }

      if (i + 1 < rows.length) {
        if (rows[i + 1].left === null) throw new StructuralError('Missing total row');
        rows[i + 1].left = result;
      } else if (allowAppend) {
        rows.push({ left: result, right: null, rule: null });
      } else {
        throw new StructuralError('Missing total row at end');
      }

      base = result;
      pending = nextPending;
    }

    return { rows: rows, base: base, pending: pending, hasBase: base !== null };
  }

  // ---------- Entry editing ----------

  function inputDigit(state, digit) {
    const entry = state.entry;
    if (entry === null || state.entryPercent) {
      return {
        rows: state.rows,
        entry: digit === '0' ? '0' : digit,
        entryPercent: false,
        error: null
      };
    }
    const dot = entry.indexOf('.');
    if (dot !== -1) {
      if (entry.length - dot - 1 >= MAX_FRAC_DIGITS) return state;
      return { rows: state.rows, entry: entry + digit, entryPercent: false, error: null };
    }
    if (entry === '0') {
      if (digit === '0') return state;
      return { rows: state.rows, entry: digit, entryPercent: false, error: null };
    }
    if (entry.length >= MAX_INT_DIGITS) return state;
    return { rows: state.rows, entry: entry + digit, entryPercent: false, error: null };
  }

  function inputDecimal(state) {
    if (state.entry === null || state.entryPercent) {
      return { rows: state.rows, entry: '0.', entryPercent: false, error: null };
    }
    if (state.entry.indexOf('.') !== -1) return state;
    return { rows: state.rows, entry: state.entry + '.', entryPercent: false, error: null };
  }

  function backspace(state) {
    if (state.error) {
      return { rows: state.rows, entry: '0', entryPercent: false, error: null };
    }
    if (state.entry === null) return state;
    if (state.entryPercent) {
      return { rows: state.rows, entry: state.entry, entryPercent: false, error: null };
    }
    let entry = state.entry.slice(0, -1);
    if (entry === '') entry = '0';
    return { rows: state.rows, entry: entry, entryPercent: false, error: null };
  }

  function togglePercent(state) {
    if (state.entry === null) return state;
    return {
      rows: state.rows,
      entry: state.entry,
      entryPercent: !state.entryPercent,
      error: null
    };
  }

  // ---------- Committing operands ----------

  function replaceLastRule(state, rule) {
    let index = -1;
    for (let i = state.rows.length - 1; i >= 0; i--) {
      if (state.rows[i].rule !== null) {
        index = i;
        break;
      }
    }
    if (index === -1) return state;
    const rows = cloneRows(state.rows);
    rows[index].rule = rule;
    let evaluated;
    try {
      evaluated = evaluateRows(rows, { allowAppend: false });
    } catch (err) {
      if (err instanceof ArithmeticError) {
        return {
          rows: state.rows,
          entry: state.entry,
          entryPercent: state.entryPercent,
          error: { code: err.code, rowIndex: err.rowIndex }
        };
      }
      throw err;
    }
    return { rows: evaluated.rows, entry: null, entryPercent: false, error: null };
  }

  function commitOperand(state, symbol) {
    const current = evaluateRows(state.rows, { allowAppend: false });
    const operand = {
      value: fromDecimalString(state.entry),
      percent: state.entryPercent
    };
    const rows = cloneRows(state.rows);
    const last = rows.length > 0 ? rows[rows.length - 1] : null;

    // A trailing left-only row is the live total. After `=`, an operator
    // reopens the chain, while another `=` starts an independent run.
    let attach = false;
    if (last && last.left !== null && last.right === null) {
      attach = current.pending !== null || (current.hasBase && symbol !== '=');
    }

    if (attach) {
      last.right = operand;
      last.rule = symbol;
    } else {
      rows.push({ left: null, right: operand, rule: symbol });
    }

    let evaluated;
    try {
      evaluated = evaluateRows(rows, { allowAppend: true });
    } catch (err) {
      if (err instanceof ArithmeticError) {
        return {
          rows: state.rows,
          entry: state.entry,
          entryPercent: state.entryPercent,
          error: { code: err.code, rowIndex: err.rowIndex }
        };
      }
      throw err;
    }

    return { rows: evaluated.rows, entry: null, entryPercent: false, error: null };
  }

  function pressOperator(state, op) {
    if (state.entry !== null) return commitOperand(state, op);
    const current = evaluateRows(state.rows, { allowAppend: false });
    if (current.pending === null && !current.hasBase) return state;
    return replaceLastRule(state, op);
  }

  function pressEquals(state) {
    if (state.entry !== null) return commitOperand(state, '=');
    return state;
  }

  function press(state, key) {
    if (key === 'clear') return createState();

    if (state.error) {
      if (typeof key === 'string' && /^[0-9]$/.test(key)) {
        return { rows: state.rows, entry: key, entryPercent: false, error: null };
      }
      if (key === '.') {
        return { rows: state.rows, entry: '0.', entryPercent: false, error: null };
      }
      if (key === 'backspace') return backspace(state);
      return state;
    }

    if (typeof key === 'string' && /^[0-9]$/.test(key)) return inputDigit(state, key);
    if (key === '.') return inputDecimal(state);
    if (key === 'backspace') return backspace(state);
    if (key === 'percent') return togglePercent(state);
    if (OPERATORS.indexOf(key) !== -1) return pressOperator(state, key);
    if (key === '=') return pressEquals(state);
    return state;
  }

  // ---------- Edit mode commit ----------

  function commitEdit(state, rowIndex, raw, percent) {
    if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= state.rows.length) {
      return { ok: false, error: { code: 'INVALID_ROW' } };
    }
    if (!state.rows[rowIndex].right) {
      return { ok: false, error: { code: 'INVALID_ROW' } };
    }
    let value;
    try {
      value = fromDecimalString(raw);
    } catch (err) {
      return { ok: false, error: { code: 'INVALID_ENTRY' } };
    }

    const rows = cloneRows(state.rows);
    rows[rowIndex].right = { value: value, percent: Boolean(percent) };

    try {
      const evaluated = evaluateRows(rows, { allowAppend: false });
      return {
        ok: true,
        state: { rows: evaluated.rows, entry: state.entry, entryPercent: state.entryPercent, error: null }
      };
    } catch (err) {
      if (err instanceof ArithmeticError) {
        return { ok: false, error: { code: err.code, rowIndex: err.rowIndex } };
      }
      throw err;
    }
  }

  // ---------- Display ----------

  function getDisplay(state) {
    if (state.error) return { type: 'error', code: state.error.code };
    if (state.entry !== null) {
      return { type: 'entry', raw: state.entry, percent: state.entryPercent };
    }
    const liveIndex = getLiveRowIndex(state.rows);
    if (liveIndex !== -1) {
      return { type: 'value', value: state.rows[liveIndex].left };
    }
    for (let i = 0; i < state.rows.length; i++) {
      const right = state.rows[i].right;
      if (right) return { type: 'operand', value: right.value, percent: right.percent };
    }
    return { type: 'empty' };
  }

  // ---------- Persistence ----------

  function ratToString(rat) {
    return rat.n.toString() + '/' + rat.d.toString();
  }

  function ratFromString(text) {
    if (typeof text !== 'string' || !/^-?\d+\/\d+$/.test(text)) {
      throw new StructuralError('Invalid rational');
    }
    const parts = text.split('/');
    const d = BigInt(parts[1]);
    if (d <= 0n) throw new StructuralError('Invalid rational denominator');
    return makeRat(BigInt(parts[0]), d);
  }

  function serialize(state) {
    return {
      version: 1,
      rows: state.rows.map(function (row) {
        return {
          left: row.left ? ratToString(row.left) : null,
          right: row.right
            ? { value: ratToString(row.right.value), percent: Boolean(row.right.percent) }
            : null,
          rule: row.rule
        };
      }),
      entry: state.entry,
      entryPercent: state.entryPercent,
      error: state.error
        ? {
            code: state.error.code,
            rowIndex: Number.isInteger(state.error.rowIndex) ? state.error.rowIndex : null
          }
        : null
    };
  }

  function deserialize(input) {
    let data = input;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (err) {
        return null;
      }
    }
    if (!data || typeof data !== 'object' || data.version !== 1) return null;
    if (!Array.isArray(data.rows)) return null;

    let rows;
    try {
      rows = data.rows.map(function (rawRow) {
        if (!rawRow || typeof rawRow !== 'object') throw new StructuralError('Bad row');
        const left = rawRow.left === null ? null : ratFromString(rawRow.left);
        let right = null;
        if (rawRow.right !== null && rawRow.right !== undefined) {
          if (typeof rawRow.right !== 'object') throw new StructuralError('Bad operand');
          if (typeof rawRow.right.percent !== 'boolean') throw new StructuralError('Bad percent flag');
          right = {
            value: ratFromString(rawRow.right.value),
            percent: rawRow.right.percent
          };
        }
        const rule = rawRow.rule === undefined ? null : rawRow.rule;
        if (rule !== null && RULES.indexOf(rule) === -1) throw new StructuralError('Bad rule');
        if ((right === null) !== (rule === null)) throw new StructuralError('Row shape mismatch');
        if (left === null && right === null) throw new StructuralError('Blank row');
        return { left: left, right: right, rule: rule };
      });
    } catch (err) {
      return null;
    }

    let entry = data.entry === undefined ? null : data.entry;
    if (entry !== null && (typeof entry !== 'string' || !ENTRY_RE.test(entry))) return null;
    const entryPercent = data.entryPercent === true;
    if (entry === null && entryPercent) return null;

    let error = null;
    if (data.error !== null && data.error !== undefined) {
      if (typeof data.error !== 'object' || ERROR_CODES.indexOf(data.error.code) === -1) {
        return null;
      }
      const rowIndex = data.error.rowIndex === undefined ? null : data.error.rowIndex;
      if (rowIndex !== null && !Number.isInteger(rowIndex)) return null;
      error = { code: data.error.code, rowIndex: rowIndex };
    }

    let evaluated;
    try {
      evaluated = evaluateRows(rows, { allowAppend: false });
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].left !== null && !ratEq(rows[i].left, evaluated.rows[i].left)) return null;
      }
    } catch (err) {
      return null;
    }

    return {
      rows: evaluated.rows,
      entry: entry,
      entryPercent: entryPercent,
      error: error
    };
  }

  return {
    MAX_INT_DIGITS: MAX_INT_DIGITS,
    MAX_FRAC_DIGITS: MAX_FRAC_DIGITS,
    MAX_ABS: MAX_ABS,
    OPERATORS: OPERATORS,
    RULES: RULES,
    createState: createState,
    press: press,
    commitEdit: commitEdit,
    getDisplay: getDisplay,
    getLiveRowIndex: getLiveRowIndex,
    evaluateRows: evaluateRows,
    serialize: serialize,
    deserialize: deserialize,
    parseEntry: parseEntry,
    toDisplayDecimal: toDisplayDecimal,
    toEntryString: toEntryString,
    makeRat: makeRat,
    add: add,
    sub: sub,
    mul: mul,
    div: div,
    compareAbs: compareAbs,
    ZERO: ZERO,
    ONE: ONE
  };
});
