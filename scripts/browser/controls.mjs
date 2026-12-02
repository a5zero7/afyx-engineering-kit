import { actionable, dispatchOnce, onElement } from './actionability.mjs';

function inspect(kind, value) {
  if (kind === 'select') return this.matches('select') && Array.from(this.options).some(option => option.value === value && !option.matches(':disabled'));
  if (kind === 'date') return this.matches('input[type=date]');
  return this.matches('input:is(:not([type]),[type=text],[type=search],[type=email],[type=tel],[type=url],[type=password],[type=number]),textarea,[contenteditable=true]');
}

function fill(value) {
  this.focus();
  if (this.isContentEditable) this.textContent = value;
  else {
    // Use the native setter so DOM-level input/change handlers see programmatic edits.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), 'value')?.set;
    if (setter) setter.call(this, value);
    else this.value = value;
  }
  this.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return (this.isContentEditable ? this.textContent : this.value) === value;
}

export async function runControl(session, kind, locator, options, { scopedPath, click }) {
  const allowed = ['text', 'select', 'check', 'uncheck', 'date', 'upload', 'press', 'autocomplete'];
  if (!allowed.includes(kind)) throw Error('BROWSER_UNSUPPORTED_CONTROL');
  const { value, path, key, optionLocator } = options;
  const editable = ['text', 'date', 'upload', 'autocomplete'].includes(kind);
  if (['text', 'select', 'date', 'autocomplete'].includes(kind) && (typeof value !== 'string' || value.length > 16384)) throw Error('BROWSER_INVALID_TEXT');
  if (kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/u.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)) throw Error('BROWSER_INVALID_DATE');
  if (kind === 'autocomplete' && !optionLocator) throw Error('BROWSER_INVALID_LOCATOR');
  const { frame, target, x, y } = await actionable(session.locators, locator, { ...options, editable });
  if (kind === 'upload') {
    const file = scopedPath(path);
    if (!await onElement(frame, target, function () { return this.matches('input[type=file]'); })) throw Error('BROWSER_NOT_FILE_INPUT');
    await dispatchOnce(() => frame.send('DOM.setFileInputFiles', { files: [file.path], ...target }));
    return { uploaded: true, bytes: file.bytes };
  }
  if (kind === 'press') {
    const parsed = /^((?:(?:Control|Alt|Shift|Meta)\+){0,4})([A-Za-z0-9]|Enter|Tab|Escape|Backspace|Arrow(?:Down|Up|Left|Right))$/u.exec(key);
    if (!parsed) throw Error('BROWSER_UNSUPPORTED_KEY');
    const modifiers = parsed[1].split('+').filter(Boolean).reduce((bits, name) => bits | { Alt: 1, Control: 2, Meta: 4, Shift: 8 }[name], 0);
    await dispatchOnce(async () => {
      await onElement(frame, target, function () { this.focus(); });
      for (const type of ['keyDown', 'keyUp']) await frame.send('Input.dispatchKeyEvent', { type, key: parsed[2], modifiers });
    });
    return { pressed: key };
  }
  if (kind === 'check' || kind === 'uncheck') {
    const state = await onElement(frame, target, function () {
      return this.matches('input[type=checkbox],input[type=radio]') ? { checked: this.checked, radio: this.type === 'radio' } : null;
    });
    const checked = kind === 'check';
    if (!state || (state.radio && !checked)) throw Error('BROWSER_UNSUPPORTED_CONTROL');
    if (state.checked !== checked) await dispatchOnce(async () => {
      for (const type of ['mousePressed', 'mouseReleased']) await session._mouse({ type, x, y, button: 'left', clickCount: 1 });
      if (await onElement(frame, target, function () { return this.checked; }) !== checked) throw Error('BROWSER_CONTROL_POSTCONDITION_FAILED');
    });
    return { checked };
  }
  if (!await onElement(frame, target, inspect, [{ value: kind }, { value }])) throw Error('BROWSER_UNSUPPORTED_CONTROL');
  await dispatchOnce(async () => {
    if (!await onElement(frame, target, fill, [{ value }])) throw Error('BROWSER_CONTROL_POSTCONDITION_FAILED');
    if (kind === 'autocomplete') await click(optionLocator, options);
  });
  return { applied: true, control: kind };
}
