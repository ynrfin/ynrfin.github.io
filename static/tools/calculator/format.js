/*
 * Stacking Calculator locale formatting.
 * Wraps Intl.NumberFormat using the browser locale. No currency or UI language changes.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.CalculatorFormat = factory(root.CalculatorEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Engine) {
  'use strict';

  const FALLBACK_LOCALE = 'en-US';
  const APPROX = '\u2248 ';

  function createNumberFormat(locale, options) {
    return new Intl.NumberFormat(locale, Object.assign({ numberingSystem: 'latn' }, options));
  }

  function createFormatter(locale, options) {
    const grouping = !options || options.grouping !== false;
    let localeTag = typeof locale === 'string' && locale ? locale : FALLBACK_LOCALE;
    let valueGrouped;
    let valuePlain;
    let intGrouped;
    let intPlain;

    try {
      valueGrouped = createNumberFormat(localeTag, { useGrouping: true, maximumFractionDigits: 6 });
      valuePlain = createNumberFormat(localeTag, { useGrouping: false, maximumFractionDigits: 6 });
      intGrouped = createNumberFormat(localeTag, { useGrouping: true, maximumFractionDigits: 0 });
      intPlain = createNumberFormat(localeTag, { useGrouping: false, maximumFractionDigits: 0 });
    } catch (err) {
      localeTag = FALLBACK_LOCALE;
      valueGrouped = createNumberFormat(localeTag, { useGrouping: true, maximumFractionDigits: 6 });
      valuePlain = createNumberFormat(localeTag, { useGrouping: false, maximumFractionDigits: 6 });
      intGrouped = createNumberFormat(localeTag, { useGrouping: true, maximumFractionDigits: 0 });
      intPlain = createNumberFormat(localeTag, { useGrouping: false, maximumFractionDigits: 0 });
    }

    const decimalParts = createNumberFormat(localeTag, { useGrouping: false }).formatToParts(1.1);
    const decimalSeparator = (decimalParts.find(function (p) { return p.type === 'decimal'; }) || {}).value || '.';

    const groupParts = intGrouped.formatToParts(12345);
    const groupingSeparator = (groupParts.find(function (p) { return p.type === 'group'; }) || {}).value || ',';

    const signParts = intPlain.formatToParts(-1);
    const minusSign = (signParts.find(function (p) { return p.type === 'minusSign'; }) || {}).value || '-';

    function valueFormat() {
      return grouping ? valueGrouped : valuePlain;
    }

    function intFormat() {
      return grouping ? intGrouped : intPlain;
    }

    // Formats a Rational for display. Adds ≈ only when display rounding lost information.
    function formatValue(value) {
      const rounded = Engine.toDisplayDecimal(value, Engine.MAX_FRAC_DIGITS);
      return (rounded.rounded ? APPROX : '') + valueFormat().format(rounded.text);
    }

    // Formats an input coefficient (used when the first operand is still pending).
    function formatOperand(value, percent) {
      const decimal = Engine.toDisplayDecimal(value, Engine.MAX_FRAC_DIGITS);
      const prefix = decimal.rounded ? APPROX : '';
      return prefix + valueFormat().format(decimal.text) + (percent ? '%' : '');
    }

    // Formats a raw entry like "1234.50" while it is being typed, keeping trailing separators.
    function formatDraft(raw, percent) {
      const dot = raw.indexOf('.');
      const intPart = dot === -1 ? raw : raw.slice(0, dot);
      const fracPart = dot === -1 ? null : raw.slice(dot + 1);
      let text = intFormat().format(intPart);
      if (fracPart !== null) text += decimalSeparator + fracPart;
      if (percent) text += '%';
      return text;
    }

    // Sample label for the thousands-grouping toggle.
    function getToggleLabel(isGrouped) {
      return isGrouped ? intGrouped.format('1000') : intPlain.format('1000');
    }

    return {
      locale: localeTag,
      grouping: grouping,
      decimalSeparator: decimalSeparator,
      groupingSeparator: groupingSeparator,
      minusSign: minusSign,
      decimalLabel: decimalSeparator,
      formatValue: formatValue,
      formatOperand: formatOperand,
      formatDraft: formatDraft,
      getToggleLabel: getToggleLabel
    };
  }

  return {
    FALLBACK_LOCALE: FALLBACK_LOCALE,
    createFormatter: createFormatter
  };
});
