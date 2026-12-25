(function () {
  'use strict';

  const Engine = window.CalculatorEngine;
  const Format = window.CalculatorFormat;

  const STORAGE_STATE = 'stacking-calculator.state.v1';
  const STORAGE_SETTINGS = 'stacking-calculator.settings.v1';
  const CLEAR_CONFIRM_MS = 3000;
  const DOUBLE_TAP_MS = 400;
  const DOUBLE_TAP_DISTANCE = 28;

  const LOCKED_WHILE_EDITING = ['+', '-', '*', '/', '=', 'clear'];
  const GLYPHS = { '+': '+', '-': '\u2212', '*': '\u00d7', '/': '\u00f7', '=': '=' };
  const ERROR_MESSAGES = {
    DIVIDE_ZERO: 'Cannot divide by zero',
    OVERFLOW: 'Number too large'
  };
  const EMPTY_MESSAGE = 'Enter an amount, then choose an operator.';

  const els = {
    app: document.getElementById('app'),
    tape: document.getElementById('tape'),
    tapeInner: document.getElementById('tape-inner'),
    groupingToggle: document.getElementById('grouping-toggle'),
    editBar: document.getElementById('edit-bar'),
    editCancel: document.getElementById('edit-cancel'),
    editDone: document.getElementById('edit-done'),
    readout: document.getElementById('readout'),
    displayMessage: document.getElementById('display-message'),
    keypad: document.getElementById('keypad'),
    clearKey: document.getElementById('clear-key'),
    decimalKey: document.getElementById('decimal-key')
  };

  const lockedKeys = Array.prototype.slice
    .call(document.querySelectorAll('#keypad [data-key]'))
    .filter(function (button) {
      return LOCKED_WHILE_EDITING.indexOf(button.dataset.key) !== -1;
    });

  let state = loadState();
  let settings = loadSettings();
  let formatter = makeFormatter();
  let clearArmed = false;
  let clearTimer = null;
  let edit = null;
  let lastTap = null;

  // ---------- Storage ----------

  function storageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (err) {
      // Storage can be unavailable (private mode, disabled, quota); the app still works in memory.
    }
  }

  function loadState() {
    const raw = storageGet(STORAGE_STATE);
    if (raw) {
      const restored = Engine.deserialize(raw);
      if (restored) return restored;
    }
    return Engine.createState();
  }

  function saveState() {
    storageSet(STORAGE_STATE, JSON.stringify(Engine.serialize(state)));
  }

  function loadSettings() {
    const raw = storageGet(STORAGE_SETTINGS);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.grouping === 'boolean') {
          return { grouping: parsed.grouping };
        }
      } catch (err) {
        // Fall through to defaults.
      }
    }
    return { grouping: true };
  }

  function saveSettings() {
    storageSet(STORAGE_SETTINGS, JSON.stringify(settings));
  }

  function makeFormatter() {
    const locale = typeof navigator !== 'undefined' && navigator.language
      ? navigator.language
      : Format.FALLBACK_LOCALE;
    return Format.createFormatter(locale, { grouping: settings.grouping });
  }

  // ---------- Small helpers ----------

  function errorMessage(code) {
    return ERROR_MESSAGES[code] || 'Calculation error';
  }

  function fitClass(text) {
    const length = text.length;
    if (length > 18) return 'fit-3';
    if (length > 14) return 'fit-2';
    if (length > 10) return 'fit-1';
    return '';
  }

  function setReadoutFit(text) {
    els.readout.classList.remove('fit-1', 'fit-2', 'fit-3');
    const fit = fitClass(text);
    if (fit) els.readout.classList.add(fit);
  }

  function hasSomethingToClear() {
    return state.rows.length > 0 || state.entry !== null || state.error !== null;
  }

  // ---------- Clear confirmation ----------

  function updateClearKey() {
    const confirming = Boolean(clearArmed && !edit);
    els.clearKey.textContent = confirming ? 'Confirm?' : 'AC';
    els.clearKey.classList.toggle('confirming', confirming);
    let label = 'Clear tape';
    if (confirming) label = 'Confirm clear tape';
    els.clearKey.setAttribute('aria-label', label);
  }

  function disarmClear() {
    if (clearTimer !== null) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    if (clearArmed) {
      clearArmed = false;
      updateClearKey();
    }
  }

  function armClear() {
    clearArmed = true;
    updateClearKey();
    if (clearTimer !== null) clearTimeout(clearTimer);
    clearTimer = setTimeout(function () {
      clearTimer = null;
      clearArmed = false;
      updateClearKey();
    }, CLEAR_CONFIRM_MS);
  }

  function requestClear() {
    if (edit) return;
    if (!hasSomethingToClear()) {
      disarmClear();
      updateClearKey();
      return;
    }
    if (!clearArmed) {
      armClear();
      return;
    }

    disarmClear();
    lastTap = null;
    const previousRows = state.rows;
    state = Engine.press(state, 'clear');
    saveState();
    renderReadout();
    if (state.rows !== previousRows) renderTape({ scrollToBottom: true });
  }

  // ---------- Rendering ----------

  function renderReadout() {
    let text;
    let isError = false;
    let message = '';

    if (edit) {
      text = formatter.formatDraft(edit.draft, edit.percent);
      if (edit.error) message = errorMessage(edit.error.code);
    } else {
      const display = Engine.getDisplay(state);
      if (display.type === 'empty') {
        text = '0';
      } else if (display.type === 'entry') {
        text = formatter.formatDraft(display.raw, display.percent);
      } else if (display.type === 'value') {
        text = formatter.formatValue(display.value);
      } else if (display.type === 'operand') {
        text = formatter.formatOperand(display.value, display.percent);
      } else {
        text = errorMessage(display.code);
        isError = true;
      }
    }

    els.readout.textContent = text;
    if (isError) {
      els.readout.classList.remove('fit-1', 'fit-2', 'fit-3');
    } else {
      setReadoutFit(text);
    }
    els.readout.classList.toggle('is-editing', Boolean(edit));
    els.readout.classList.toggle('is-error', isError);

    els.editBar.hidden = !edit;
    els.app.classList.toggle('is-editing', Boolean(edit));
    els.displayMessage.hidden = !message;
    els.displayMessage.textContent = message;

    for (let i = 0; i < lockedKeys.length; i++) {
      lockedKeys[i].disabled = Boolean(edit);
    }

    const toggleLabel = formatter.getToggleLabel(settings.grouping);
    els.groupingToggle.textContent = toggleLabel;
    els.groupingToggle.setAttribute('aria-pressed', String(settings.grouping));

    if (els.decimalKey.textContent !== formatter.decimalLabel) {
      els.decimalKey.textContent = formatter.decimalLabel;
    }

    updateClearKey();
  }

  function renderTape(options) {
    const opts = options || {};
    const previousScrollTop = els.tape.scrollTop;
    const inner = els.tapeInner;
    const rows = state.rows;

    while (inner.firstChild) inner.removeChild(inner.firstChild);

    if (rows.length === 0) {
      els.tape.classList.add('is-empty');
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = EMPTY_MESSAGE;
      inner.appendChild(empty);
      els.tape.scrollTop = 0;
      return;
    }

    els.tape.classList.remove('is-empty');
    const liveIndex = Engine.getLiveRowIndex(rows);

    rows.forEach(function (row, index) {
      const isEditRow = Boolean(edit && edit.rowIndex === index);
      const isErrorRow = Boolean(edit && edit.error && edit.error.rowIndex === index);

      const rowEl = document.createElement('div');
      rowEl.className = 'tape-row';
      if (isErrorRow) rowEl.classList.add('has-error');
      rowEl.dataset.rowIndex = String(index);

      const leftEl = document.createElement('div');
      leftEl.className = 'tape-left';
      if (row.left !== null) {
        const leftText = formatter.formatValue(row.left);
        const isLive = index === liveIndex;
        leftEl.textContent = leftText;
        leftEl.setAttribute('aria-label', (isLive ? 'Live total ' : 'Running total ') + leftText);
        const leftFit = fitClass(leftText);
        if (leftFit === 'fit-2' || leftFit === 'fit-3') leftEl.classList.add(leftFit);
        if (isLive) leftEl.classList.add('is-live');
      } else {
        leftEl.setAttribute('aria-hidden', 'true');
      }
      rowEl.appendChild(leftEl);

      const rightWrap = document.createElement('div');
      rightWrap.className = 'tape-right';
      if (row.right) {
        const operandText = isEditRow
          ? formatter.formatDraft(edit.draft, edit.percent)
          : formatter.formatOperand(row.right.value, row.right.percent);

        const operand = document.createElement('button');
        operand.type = 'button';
        operand.className = 'operand-btn';
        const operandFit = fitClass(operandText);
        if (operandFit) operand.classList.add(operandFit);
        operand.dataset.rowIndex = String(index);
        operand.textContent = operandText;
        operand.title = 'Double-click or double-tap to edit';
        operand.setAttribute('aria-label', (isEditRow ? 'Editing operand ' : 'Edit operand ') + operandText);
        if (isEditRow) operand.classList.add('is-editing');
        if (edit) operand.tabIndex = -1;
        rightWrap.appendChild(operand);
      } else {
        rightWrap.setAttribute('aria-hidden', 'true');
      }
      rowEl.appendChild(rightWrap);
      inner.appendChild(rowEl);

      if (row.rule !== null) {
        const ruleEl = document.createElement('div');
        ruleEl.className = 'tape-rule';
        if (row.rule === '=') ruleEl.classList.add('tape-rule--equals');
        if (isErrorRow) ruleEl.classList.add('has-error');

        const line = document.createElement('span');
        line.className = 'rule-line';
        line.setAttribute('aria-hidden', 'true');

        const op = document.createElement('span');
        op.className = 'rule-op';
        op.textContent = GLYPHS[row.rule] || row.rule;

        ruleEl.appendChild(line);
        ruleEl.appendChild(op);
        inner.appendChild(ruleEl);
      }

      if (isErrorRow && edit && edit.error) {
        const errorEl = document.createElement('p');
        errorEl.className = 'tape-error';
        errorEl.textContent = errorMessage(edit.error.code);
        inner.appendChild(errorEl);
      }
    });

    if (opts.scrollToBottom) {
      els.tape.scrollTop = els.tape.scrollHeight;
    } else {
      els.tape.scrollTop = previousScrollTop;
      if (opts.revealRow !== undefined && opts.revealRow !== null) {
        const target = inner.querySelector('.tape-row[data-row-index="' + opts.revealRow + '"]');
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
    }
  }

  // ---------- Normal key handling ----------

  function handleKey(key) {
    if (edit) {
      handleEditKey(key);
      return;
    }
    if (key === 'clear') {
      requestClear();
      return;
    }
    if (clearArmed) disarmClear();

    lastTap = null;
    const previousRows = state.rows;
    const next = Engine.press(state, key);
    if (next === state) return;

    state = next;
    saveState();
    renderReadout();
    if (state.rows !== previousRows) renderTape({ scrollToBottom: true });
  }

  // ---------- Edit mode ----------

  function focusDone() {
    try {
      els.editDone.focus({ preventScroll: true });
    } catch (err) {
      els.editDone.focus();
    }
  }

  function focusOperand(rowIndex) {
    const target = els.tapeInner.querySelector('.operand-btn[data-row-index="' + rowIndex + '"]');
    if (target) {
      try {
        target.focus({ preventScroll: true });
      } catch (err) {
        target.focus();
      }
    }
  }

  function releaseEditFocus() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && els.editBar.contains(active)) active.blur();
  }

  function enterEdit(rowIndex, options) {
    if (edit) return;
    const row = state.rows[rowIndex];
    if (!row || !row.right) return;

    disarmClear();
    lastTap = null;
    edit = {
      rowIndex: rowIndex,
      draft: Engine.toEntryString(row.right.value),
      percent: row.right.percent,
      error: null,
      openedByKeyboard: Boolean(options && options.keyboard)
    };

    renderReadout();
    renderTape({ revealRow: rowIndex });
    focusDone();
  }

  function cancelEdit() {
    if (!edit) return;
    const info = edit;
    edit = null;
    releaseEditFocus();
    renderReadout();
    renderTape({});
    if (info.openedByKeyboard) focusOperand(info.rowIndex);
  }

  function commitEditDone() {
    if (!edit) return;
    const info = edit;
    const result = Engine.commitEdit(state, info.rowIndex, info.draft, info.percent);

    if (!result.ok) {
      edit.error = result.error;
      renderReadout();
      const rowIndex = result.error && Number.isInteger(result.error.rowIndex)
        ? result.error.rowIndex
        : info.rowIndex;
      renderTape({ revealRow: rowIndex });
      return;
    }

    edit = null;
    releaseEditFocus();
    state = result.state;
    saveState();
    renderReadout();
    renderTape({ revealRow: info.rowIndex });
    if (info.openedByKeyboard) focusOperand(info.rowIndex);
  }

  function handleEditKey(key) {
    if (!edit) return;
    const allowed = key === 'percent' || key === 'backspace' || key === '.' || /^[0-9]$/.test(key);
    if (!allowed) return;

    const draftState = {
      rows: [],
      entry: edit.draft,
      entryPercent: edit.percent,
      error: null
    };
    const next = Engine.press(draftState, key);
    if (next.entry === edit.draft && next.entryPercent === edit.percent) return;

    edit.draft = next.entry;
    edit.percent = next.entryPercent;
    edit.error = null;
    renderReadout();
    renderTape({});
  }

  // ---------- Events ----------

  els.keypad.addEventListener('click', function (event) {
    const button = event.target instanceof Element
      ? event.target.closest('button[data-key]')
      : null;
    if (!button || button.disabled) return;
    if (event.detail > 0) button.blur();
    handleKey(button.dataset.key);
  });

  els.editDone.addEventListener('click', function (event) {
    if (!edit) return;
    if (event.detail > 0) els.editDone.blur();
    commitEditDone();
  });

  els.editCancel.addEventListener('click', function (event) {
    if (!edit) return;
    if (event.detail > 0) els.editCancel.blur();
    cancelEdit();
  });

  els.groupingToggle.addEventListener('click', function (event) {
    disarmClear();
    lastTap = null;
    settings.grouping = !settings.grouping;
    saveSettings();
    formatter = makeFormatter();
    if (event.detail > 0) els.groupingToggle.blur();
    renderReadout();
    renderTape({});
  });

  els.tape.addEventListener('click', function (event) {
    const operand = event.target instanceof Element
      ? event.target.closest('.operand-btn')
      : null;
    if (!operand) return;
    if (event.detail === 0) {
      enterEdit(Number(operand.dataset.rowIndex), { keyboard: true });
      return;
    }
    if (!edit && event.detail === 1) operand.blur();
  });

  els.tape.addEventListener('dblclick', function (event) {
    const operand = event.target instanceof Element
      ? event.target.closest('.operand-btn')
      : null;
    if (!operand) return;
    event.preventDefault();
    enterEdit(Number(operand.dataset.rowIndex), { keyboard: false });
  });

  els.tape.addEventListener('keydown', function (event) {
    if (edit || (event.key !== 'Enter' && event.key !== ' ')) return;
    const operand = event.target instanceof Element
      ? event.target.closest('.operand-btn')
      : null;
    if (!operand) return;
    event.preventDefault();
    if (event.repeat) return;
    enterEdit(Number(operand.dataset.rowIndex), { keyboard: true });
  });

  els.tape.addEventListener('pointerup', function (event) {
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') {
      lastTap = null;
      return;
    }
    const operand = event.target instanceof Element
      ? event.target.closest('.operand-btn')
      : null;
    if (!operand || edit) {
      lastTap = null;
      return;
    }

    const rowIndex = Number(operand.dataset.rowIndex);
    const now = performance.now();
    if (
      lastTap &&
      lastTap.rowIndex === rowIndex &&
      now - lastTap.time <= DOUBLE_TAP_MS &&
      Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= DOUBLE_TAP_DISTANCE
    ) {
      lastTap = null;
      enterEdit(rowIndex, { keyboard: false });
    } else {
      lastTap = {
        rowIndex: rowIndex,
        time: now,
        x: event.clientX,
        y: event.clientY
      };
    }
  });

  els.tape.addEventListener('pointercancel', function () {
    lastTap = null;
  });

  function mapMainKey(key) {
    if (key.length === 1) {
      if (key >= '0' && key <= '9') return key;
      if (key === '.' || key === ',') return '.';
      if (key === '+' || key === '-' || key === '*' || key === '/') return key;
      if (key === '%') return 'percent';
      if (key === '=') return '=';
    }
    if (key === 'Enter') return '=';
    if (key === 'Backspace') return 'backspace';
    return null;
  }

  function mapEditKey(key) {
    if (key.length === 1) {
      if (key >= '0' && key <= '9') return key;
      if (key === '.' || key === ',') return '.';
      if (key === '%') return 'percent';
    }
    if (key === 'Backspace') return 'backspace';
    return null;
  }

  document.addEventListener('keydown', function (event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;

    const key = event.key;
    const target = event.target;
    const onButton = target instanceof Element && Boolean(target.closest('button'));

    // Let Enter and Space activate whichever button has focus.
    if (onButton && (key === 'Enter' || key === ' ')) return;

    if (edit) {
      if (key === 'Escape') {
        if (event.repeat) return;
        event.preventDefault();
        cancelEdit();
        return;
      }
      if (key === 'Enter') {
        if (event.repeat) return;
        event.preventDefault();
        commitEditDone();
        return;
      }
      const editKey = mapEditKey(key);
      if (editKey !== null) {
        event.preventDefault();
        handleEditKey(editKey);
      }
      return;
    }

    if (key === 'Escape') {
      if (event.repeat) return;
      event.preventDefault();
      requestClear();
      return;
    }

    const mapped = mapMainKey(key);
    if (mapped !== null) {
      event.preventDefault();
      handleKey(mapped);
    }
  });

  // ---------- Start ----------

  renderTape({ scrollToBottom: true });
  renderReadout();
})();
