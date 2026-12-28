// Every AFYX surface states the same colours as docs/UX/design-tokens.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { TONES, renderFrame } from '../afyx-midnight-circuit.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const tokens = JSON.parse(read('docs/UX/design-tokens.json'));
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const luminance = (hex) => channels(hex).map((value) => value / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
const contrast = (a, b) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };

test('the installer uses the canonical dark tokens', () => assert.deepEqual({ ...TONES }, tokens.dark));

test('the PowerShell terminal library uses the canonical dark tokens', () => {
  const source = read('scripts/lib/AfyxTerminal.psm1');
  for (const [name, token] of Object.entries({ Primary: 'primary', Secondary: 'secondary', Accent: 'info', Success: 'success', Warning: 'warning', Error: 'error', Text: 'text', Muted: 'muted', Dim: 'dim', Line: 'line' })) {
    assert.match(source, new RegExp(`\\n    ${name} += '38;2;${channels(tokens.dark[token]).join(';')}'`), name);
  }
  for (const token of ['canvas', 'surface', 'selected']) assert.ok(source.includes(`48;2;${channels(tokens.dark[token]).join(';')}'`), token);
});

test('text keeps a 4.5:1 contrast and unavailable or decorative text 3:1 on every background it is used on', () => {
  for (const theme of ['dark', 'light']) {
    for (const background of ['canvas', 'surface', 'selected']) {
      for (const tone of ['text', 'muted', 'primary', 'success', 'warning', 'error']) {
        assert.ok(contrast(tokens[theme][tone], tokens[theme][background]) >= 4.5, `${theme} ${tone} on ${background}`);
      }
    }
    assert.ok(contrast(tokens[theme].dim, tokens[theme].canvas) >= 3, `${theme} dim`);
  }
});

test('the installer draws only canonical glyphs and each has an ASCII form', () => {
  const frame = renderFrame({ step: 1, title: 'Question', rows: [{ label: 'One', mark: tokens.glyphs.done, cursor: true }], keys: [['↑↓', 'move']], action: 'Next →', width: 100, height: 24 });
  for (const name of ['stepCurrent', 'stepNext', 'done', 'cursor', 'separator', 'rule']) assert.ok(frame.includes(tokens.glyphs[name]), name);
  const ascii = renderFrame({ ascii: true, failed: true, title: Object.values(tokens.glyphs).join('') });
  assert.ok(ascii.includes(Object.values(tokens.ascii).join('')));
});
