import { execFile } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { elapsedLabel, InstallerProgress, INSTALL_PROGRESS_PREFIX } from './afyx-install-progress.mjs';
import { dirname, join } from 'node:path';
import readline from 'node:readline';
import { PACKAGE_ROOT, getPackageVersion } from './afyx-npm-installer.mjs';
import { createBackendAdapter, summarizeExecution } from './afyx-install-backend.mjs';
import { GRAPH_PACKAGE_TARGETS } from './afyx-graph-targets.mjs';
import { detectInstallerEnvironment, recordBackendExecution } from './afyx-installer-environment.mjs';

const STEPS = ['Host', 'Kit', 'Review', 'Install'];

export function terminalMode({ input = process.stdin, output = process.stdout, env = process.env, requested = 'auto' } = {}) {
  const interactive = Boolean(input.isTTY && output.isTTY && !env.CI);
  const ansi = interactive && env.NO_COLOR === undefined && !env.AFYX_PLAIN_OUTPUT && env.TERM !== 'dumb' &&
    (output.columns || 80) >= 80 && (output.rows || 24) >= 24;
  if (requested === 'tui' && !ansi) throw new Error('--ui tui requires an interactive ANSI terminal at least 80 columns by 24 rows. Use --ui plain.');
  return requested === 'plain' ? 'plain' : ansi ? 'tui' : 'plain';
}

export function discoverHosts(pkgRoot = PACKAGE_ROOT, signal) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [join(pkgRoot, 'scripts', 'afyx-provider-inventory.mjs'), '--json'],
      { encoding: 'utf8', timeout: 10_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, signal }, (error, raw) => {
        if (error) { reject(new Error(`Provider discovery failed: ${error.message}`)); return; }
        try { const result = JSON.parse(raw); if (!Array.isArray(result)) throw new Error('Invalid inventory'); resolve(result); }
        catch (parseError) { reject(parseError); }
      });
  });
}

export function providerExtensionOnly(entry) {
  const types = new Set((entry.products || []).map((product) => product.type));
  return (entry.id === 'codex' || entry.id === 'claude') && !types.has('CLI') && types.has('VS Code Extension');
}

export function providerSelectable(entry, platform = process.platform) {
  const types = new Set((entry.products || []).map((product) => product.type));
  if (entry.id === 'antigravity') return types.has('CLI') || (platform === 'win32' && types.has('IDE/Desktop'));
  if (entry.id === 'claude') return types.has('CLI') || types.has('VS Code Extension') || types.has('Local Code Configuration');
  if (entry.id === 'claude-desktop') return types.has('IDE/Desktop');
  if (entry.id === 'codex') return types.has('CLI');
  return false;
}

export function presetComponents(preset, selected = [], pkgRoot = PACKAGE_ROOT) {
  const contract = JSON.parse(readFileSync(join(pkgRoot, 'scripts', 'components.json'), 'utf8'));
  return contract.components.filter((component) => preset === 'custom'
    ? selected.includes(component.id)
    : component.presets.split(';').includes(preset)).map((component) => component.id);
}

export function runtimeSupport(preset, platform = process.platform, arch = process.arch) {
  if (preset !== 'full') return { supported: true, reason: '' };
  if (!GRAPH_PACKAGE_TARGETS.includes(`${platform}-${arch}`)) return { supported: false, reason: `Full Graph archive is unavailable for ${platform}/${arch}.` };
  return { supported: true, reason: '' };
}

const clean = (value) => stripVTControlCharacters(String(value ?? '')).replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ');
const size = (text) => Array.from(text).length;

function fit(value, width) {
  const characters = Array.from(clean(value));
  return characters.length > width ? (width > 0 ? `${characters.slice(0, width - 1).join('')}…` : '') : characters.join('');
}

/** Wrap at spaces; a word longer than the line is split, a path after a separator. */
function wrap(value, width) {
  const lines = [];
  let line = '';
  for (const word of clean(value).split(' ')) {
    let rest = word;
    while (size(line) + (line ? 1 : 0) + size(rest) > width) {
      if (line) { lines.push(line); line = ''; if (size(rest) <= width) break; }
      const characters = Array.from(rest);
      const separator = Math.max(...['/', '\\'].map((mark) => characters.slice(0, width).lastIndexOf(mark))) + 1;
      const at = separator > width / 3 ? separator : width;
      lines.push(characters.slice(0, at).join('')); rest = characters.slice(at).join('');
    }
    line = line ? `${line} ${rest}` : rest;
  }
  return [...lines, line];
}

// Roles and values from docs/UX/design-tokens.json; test_design_tokens.mjs keeps them equal.
export const TONES = Object.freeze({
  canvas: '#0B1020', surface: '#11192B', selected: '#1B2844', line: '#33415E', text: '#E5F2FF', muted: '#93A4BB', dim: '#6F819B',
  primary: '#22D3EE', secondary: '#8B5CF6', info: '#60A5FA', success: '#34D399', warning: '#FBBF24', error: '#FB7185',
});
const ANSI16 = { text: '97', muted: '37', dim: '90', line: '90', primary: '96', secondary: '95', info: '94', success: '92', warning: '93', error: '91' };
const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(';');

function paint(text, tone, { color, bold = false, surface = 'canvas' }) {
  if (!color || !text) return text;
  if (color === 24) return `\x1b[${bold ? '1;' : ''}38;2;${channels(TONES[tone])};48;2;${channels(TONES[surface])}m${text}\x1b[0m`;
  return surface === 'selected' ? `\x1b[${bold ? '1;' : ''}46;30m${text}\x1b[0m` : `\x1b[${bold ? '1;' : ''}${ANSI16[tone]}m${text}\x1b[0m`;
}

/** One screen line from `[text, tone, bold]` segments, cut or padded to exactly `width`. */
function row(segments, width, color, surface = 'canvas') {
  let left = width;
  let out = '';
  for (const [value, tone = 'text', bold = false] of segments) {
    const text = fit(value, left);
    left -= size(text);
    out += paint(text, tone, { color, bold, surface });
  }
  return out + paint(' '.repeat(left), 'text', { color, surface });
}

/** Text at both ends of a line; the right side gives way first. */
function ends(left, right, width, color) {
  const used = left.reduce((sum, [text]) => sum + size(clean(text)), 0);
  const wanted = right.reduce((sum, [text]) => sum + size(clean(text)), 0);
  if (used + wanted + 2 > width) return row(left, width, color);
  return row([...left, [' '.repeat(width - used - wanted)], ...right], width, color);
}

const ASCII = { '◆': '*', '◇': 'o', '✓': 'x', '×': 'X', '›': '>', '→': '>', '│': '|', '─': '-', '━': '=', '·': '-', '↑': '^', '↓': 'v', '—': '-', '–': '-', '…': '.' };
const toAscii = (text) => stripVTControlCharacters(text).replace(/[^\x20-\x7e\n]/g, (glyph) => ASCII[glyph] ?? '?');
const plainOutputs = new WeakSet();
const previousFrames = new WeakMap();

export function recordInstallerDiagnostic(error) {
  const directory = mkdtempSync(join(tmpdir(), 'afyx-installer-diagnostic-'));
  const path = join(directory, 'diagnostic.log');
  writeFileSync(path, `${error?.stack || String(error)}\n`, { mode: 0o600 });
  return path;
}

function drawScreen(output, screen) {
  if (plainOutputs.has(output)) { output.write(`${stripVTControlCharacters(screen)}\n`); return; }
  const rows = screen.split('\n');
  const before = previousFrames.get(output) || [];
  let patch = '\x1b[?25l';
  for (let row = 0; row < Math.max(rows.length, before.length); row++) {
    if (rows[row] !== before[row]) patch += `\x1b[${row + 1};1H\x1b[2K${rows[row] || ''}`;
  }
  if (patch.length > 6) output.write(patch);
  previousFrames.set(output, rows);
}

/** Header facts, most useful first; the last ones are dropped when the line is short. */
function machine(environment, room) {
  const name = (item) => `${clean(item?.name) || 'Unknown'}${item?.version ? ` ${clean(item.version)}` : ''}`;
  const os = name(environment?.os).replace(/^Microsoft (Windows \d+.*?)( \d+\.\d+\.\d+)?$/, '$1');
  const facts = environment ? [os, environment.architecture, environment.subsystem, name(environment.invokingShell), `Node ${process.versions.node}`].filter(Boolean) : [];
  while (facts.length && size(facts.join(' · ')) > room) facts.pop();
  return facts.join(' · ');
}

function stepper(step, { done, failed }, width, color) {
  const parts = STEPS.map((name, index) => index < step || (index === step && done) ? ['✓', name, 'success']
    : index === step ? failed ? ['×', name, 'error', true] : ['◆', name, 'primary', true] : ['◇', name, 'dim']);
  const words = parts.reduce((sum, [glyph, name]) => sum + size(glyph) + size(name) + 1, 0);
  const gap = Math.floor((width - words) / (STEPS.length - 1)) - 2;
  if (gap < 1) return row([[`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`, failed ? 'error' : 'primary', true]], width, color);
  return row(parts.flatMap(([glyph, name, tone, bold], index) => [
    [`${glyph} ${name}`, tone, bold], ...(index < parts.length - 1 ? [[` ${'─'.repeat(gap)} `, 'dim']] : []),
  ]), width, color);
}

/** Detail items are text, `{ text, tone, bold }`, or `{ key, value, tone }`. */
function detailLines(items, width) {
  const keyWidth = Math.min(12, Math.floor(width / 3));
  return items.flatMap((item) => {
    if (typeof item === 'string') return wrap(item, width).map((text) => [[text]]);
    if (item.key === undefined) return wrap(item.text, width).map((text) => [[text, item.tone, item.bold]]);
    return wrap(item.value, width - keyWidth).map((text, index) => [[(index ? '' : fit(item.key, keyWidth - 1)).padEnd(keyWidth), 'muted'], [text, item.tone]]);
  });
}

function listLines(rows, width, capacity, color) {
  const labelWidth = Math.min(Math.max(12, ...rows.map((item) => size(clean(item.label)) + 2)), Math.max(12, Math.floor((width - 4) * (rows.some((item) => item.meta) ? 0.75 : 1))));
  const cursor = Math.max(0, rows.findIndex((item) => item.cursor));
  const room = rows.length > capacity ? capacity - 1 : capacity;
  const start = Math.max(0, Math.min(cursor - Math.floor(room / 2), rows.length - room));
  const lines = rows.slice(start, start + room).map((item) => {
    const base = item.disabled ? 'dim' : 'text';
    return row([[item.cursor ? '› ' : '  ', 'primary', true], [`${item.mark ?? ' '} `, item.markTone ?? 'primary', Boolean(item.cursor)],
      [fit(item.label, labelWidth - 1).padEnd(labelWidth), item.tone ?? base, Boolean(item.cursor)],
      [item.meta ?? '', item.metaTone ?? (item.disabled ? 'dim' : item.cursor ? 'text' : 'muted')]], width, color, item.cursor ? 'selected' : 'canvas');
  });
  if (rows.length > capacity) lines.push(row([[`    ${start + 1}–${start + room} of ${rows.length}`, 'dim']], width, color));
  return lines;
}

/**
 * One installer screen: identity, the four steps, a question with its explanation,
 * the choices on the left, facts about the highlighted choice on the right, and the keys.
 */
export function renderFrame({ step = 0, done = false, failed = false, title = '', titleTone, subtitle = '', subtitleTone = 'muted', rows = [], detail = [],
  keys = [], action = '', detailOffset = 0, detailFocus = false, onDetailOffset = () => {}, width = 80, height = 24, color = false, ascii = false, environment, version = getPackageVersion() } = {}) {
  if (color === true) color = 16;
  const total = Math.max(40, width);
  const margin = total >= 100 ? 4 : total >= 80 ? 2 : 0;
  const inner = total - 2 * margin;
  const blank = row([], inner, color);
  const brand = [['AFYX', 'text', true], [` Engineering Kit ${version}`, 'muted']];
  const facts = machine(environment, inner - size(`AFYX Engineering Kit ${version}`) - 3);
  const top = [...(height >= 28 ? [blank] : []), ends(brand, [[facts, 'muted']], inner, color), blank,
    stepper(step, { done, failed }, inner, color), blank,
    ...wrap(title, inner).slice(0, 2).map((text) => row([[text, titleTone ?? 'text', true]], inner, color)),
    ...(subtitle ? wrap(subtitle, inner).slice(0, 2).map((text) => row([[text, subtitleTone]], inner, color)) : []), blank];
  const hints = detailFocus ? [['↑↓', 'scroll'], ['tab', 'back to the list']] : keys;
  const bottom = [row([['─'.repeat(inner), 'dim']], inner, color),
    ends(hints.flatMap(([key, text]) => [[key, 'text', true], [` ${text}   `, 'muted']]), action && !detailFocus ? [[`enter  ${action}`, 'primary', true]] : [], inner, color)];
  const space = Math.max(4, height - top.length - bottom.length);
  const scroll = (items, columns, capacity) => {
    const lines = detailLines(items, columns);
    if (lines.length <= capacity) return lines.map((line) => row(line, columns, color));
    const start = Math.max(0, Math.min(detailOffset, lines.length - capacity + 1));
    onDetailOffset(start);
    return [...lines.slice(start, start + capacity - 1).map((line) => row(line, columns, color)),
      row([[`${detailFocus ? '↑↓' : 'tab'}  more (${start + 1}–${start + capacity - 1} of ${lines.length})`, detailFocus ? 'primary' : 'dim']], columns, color)];
  };
  let body;
  if (total >= 80 && rows.length) {
    const left = Math.floor((inner - 4) * 0.54);
    const right = inner - left - 4;
    const list = listLines(rows, left, space, color);
    const facts = scroll(detail, right, space);
    body = Array.from({ length: space }, (_, index) => `${list[index] ?? row([], left, color)}${row([[' '], ['│', 'line'], ['  ']], 4, color)}${facts[index] ?? row([], right, color)}`);
  } else {
    const list = rows.length ? listLines(rows, inner, Math.max(2, Math.min(rows.length, Math.floor((space - 1) / 2))), color) : [];
    const facts = detail.length ? scroll(detail, inner, Math.max(2, space - list.length - (list.length ? 1 : 0))) : [];
    body = [...list, ...(list.length && facts.length ? [blank] : []), ...facts];
    while (body.length < space) body.push(blank);
  }
  const side = paint(' '.repeat(margin), 'text', { color });
  const screen = [...top, ...body.slice(0, space), ...bottom].slice(0, Math.max(height, 14)).map((line) => `${side}${line}${side}`).join('\n');
  return ascii ? toAscii(screen) : screen;
}

/** The same screen as running text, for terminals without cursor control and for screen readers. */
function renderPlain({ step = 0, title, subtitle, detail = [], environment, version, columns = 80 }) {
  const facts = machine(environment, 200);
  return toAscii(['', `AFYX Engineering Kit ${version}`, ...(facts ? [facts] : []), `Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`, '', title, ...(subtitle ? wrap(subtitle, columns) : []),
    ...detailLines(detail, columns).map((line) => `  ${line.map(([text]) => text).join('')}`), ''].join('\n'));
}

async function choosePlain({ input, output, show, options, selected, multiple, checks }) {
  const open = options.filter((option) => !option.disabled);
  // Every choice is printed, whatever the terminal height: plain text has no list to scroll.
  show(null, {});
  let number = 0;
  output.write(`${options.map((option) => toAscii([option.disabled ? '   -' : `${String(++number).padStart(2)}.`, multiple && !option.disabled ? (checks.has(option.id) ? '[x]' : '[ ]') : '',
    fit(option.label, Number.MAX_SAFE_INTEGER), option.meta ? `(${option.meta})` : ''].filter(Boolean).join(' '))).join('\n')}\n`);
  const chosen = open.flatMap((option, index) => checks.has(option.id) ? [index + 1] : []);
  const standard = Math.max(0, open.findIndex((option) => option.id === options[selected]?.id));
  const reader = readline.createInterface({ input, output, terminal: false });
  try {
    for (;;) {
      const answer = await new Promise((resolve) => {
        const closed = () => resolve('q');
        reader.once('close', closed);
        reader.question(multiple ? `Select numbers separated by commas (Enter = ${chosen.join(',') || 'none'}; 0 = none; q = back): ` : `Select number (Enter = ${standard + 1}; q = back): `, (value) => {
          reader.off('close', closed); resolve(value.trim());
        });
      });
      if (/^(q|quit|back)$/i.test(answer)) return null;
      if (!answer) return multiple ? chosen.map((index) => open[index - 1].id) : open[standard].id;
      if (multiple && answer === '0') return [];
      const indices = answer.split(',').map((value) => /^\d+$/.test(value.trim()) ? Number(value.trim()) - 1 : -1);
      if (indices.some((index) => index < 0 || index >= open.length) || (!multiple && indices.length !== 1)) {
        output.write('Invalid selection; use the displayed numbers.\n'); continue;
      }
      if (open[indices[0]].inert) { output.write(`${toAscii(detailLines(open[indices[0]].detail, output.columns || 80).map((line) => `  ${line.map(([text]) => text).join('')}`).join('\n'))}\n`); continue; }
      return multiple ? [...new Set(indices)].map((index) => open[index].id) : open[indices[0]].id;
    }
  } finally { reader.close(); }
}

/** Resolves with the chosen id (or ids), or null for Esc. `show(option, view)` draws the screen around the choices.
 * `fresh` drops keys pressed before the screen was visible, so none of them can answer a question nobody has seen. */
async function choose({ input, output, show, options, selected = 0, multiple = false, checked = [], fresh = false }) {
  const checks = new Set(checked);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  if (plainOutputs.has(output)) {
    // Answers piped into the plain mode are kept.
    if (fresh && input.isTTY) { input.resume(); await settle(); input.pause(); }
    return choosePlain({ input, output, show, options, selected, multiple, checks });
  }
  readline.emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  if (fresh) await settle();
  const open = options.flatMap((option, index) => option.disabled ? [] : [index]);
  let cursor = open.includes(selected) ? selected : open[0] ?? -1;
  let detailOffset = 0;
  let detailFocus = false;
  const tooSmall = () => (output.columns || 80) < 80 || (output.rows || 24) < 24;
  const draw = () => {
    if (tooSmall()) {
      previousFrames.delete(output);
      output.write('\x1b[H\x1b[0JResize the terminal to at least 80 columns by 24 rows. Esc cancels safely.\n');
      return;
    }
    const rows = options.map((option, index) => ({ ...option, cursor: index === cursor && !detailFocus,
      ...(multiple && !checks.has(option.id) ? { markTone: 'dim' } : {}),
      mark: multiple ? (checks.has(option.id) ? '✓' : option.disabled ? ' ' : '◇') : option.mark ?? (index === cursor ? '◆' : ' ') }));
    show(options[cursor] ?? null, { rows, detailOffset, detailFocus, onDetailOffset: (value) => { detailOffset = value; } });
  };
  const move = (to) => { if (open.length) cursor = open[(to + open.length) % open.length]; detailOffset = 0; };
  draw();
  try {
    return await new Promise((resolve, reject) => {
      const onKey = (_text, key = {}) => {
        if (key.ctrl && key.name === 'c') { cleanup(); reject(new Error('Installer cancelled (Ctrl+C).')); return; }
        if (key.name === 'escape') { cleanup(); resolve(null); return; }
        if (tooSmall()) return;
        const up = key.name === 'up' || key.name === 'k';
        const down = key.name === 'down' || key.name === 'j';
        if (key.name === 'tab' || key.name === 'left' || key.name === 'right') detailFocus = !detailFocus;
        else if (detailFocus && (up || down)) detailOffset = Math.max(0, detailOffset + (up ? -1 : 1));
        else if (detailFocus && key.name === 'return') detailFocus = false;
        else if (key.name === 'home' && !detailFocus) move(0);
        else if (key.name === 'end' && !detailFocus) move(-1);
        else if (up || down) move(open.indexOf(cursor) + (up ? -1 : 1));
        else if (multiple && key.name === 'space' && !detailFocus && cursor >= 0) { const { id } = options[cursor]; if (!checks.delete(id)) checks.add(id); }
        else if (key.name === 'return' && options[cursor]?.inert) return;
        else if (key.name === 'return') { cleanup(); resolve(multiple ? options.filter((option) => checks.has(option.id)).map((option) => option.id) : options[cursor]?.id ?? null); return; }
        draw();
      };
      const onResize = () => { previousFrames.delete(output); output.write('\x1b[0m\x1b[2J'); draw(); };
      const onEnd = () => { cleanup(); reject(new Error('Terminal input closed before confirmation.')); };
      const onTerm = () => { cleanup(); reject(new Error('Installer interrupted (SIGTERM).')); };
      const cleanup = () => {
        input.off('keypress', onKey);
        input.off('end', onEnd);
        output.off('resize', onResize);
        process.off('SIGTERM', onTerm);
      };
      input.on('keypress', onKey);
      input.on('end', onEnd);
      output.on('resize', onResize);
      process.on('SIGTERM', onTerm);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write('\x1b[0m\x1b[?25h');
  }
}

const PRESETS = [
  ['recommended', 'Recommended', 'Code index, large-output handling, planning, and coding guidance for everyday engineering work.'],
  ['minimal', 'Minimal', 'Only the coding guidance skill, used when you ask for it. No runtime is installed.'],
  ['full', 'Full', 'Every component, including the Odoo, engineering, and interface specialists.'],
  ['custom', 'Custom', 'Choose the components yourself.'],
];
const SURFACES = { CLI: 'CLI', 'IDE/Desktop': 'Desktop', 'VS Code Extension': 'VS Code', 'Local Code Configuration': 'Local configuration' };
export const tidyHome = (path, home = homedir()) => path.startsWith(home) && /^(?:$|[\\/])/.test(path.slice(home.length)) ? `~${path.slice(home.length).replaceAll('\\', '/')}` : path;

/** The host's own settings file that receives the AFYX server entries in the global scope. */
function hostConfig(entry, env = process.env) {
  if (entry.id === 'codex') return tidyHome(join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'));
  if (entry.id === 'claude') return tidyHome(join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'));
  if (entry.id === 'antigravity') return tidyHome(join(homedir(), '.gemini', 'config', 'mcp_config.json'));
  return entry.products?.find((product) => /\.json$/i.test(product.path || '')) ? tidyHome(entry.products.find((product) => /\.json$/i.test(product.path)).path) : 'claude_desktop_config.json';
}

export function hostOption(entry, platform = process.platform) {
  const products = entry.products || [];
  const meta = products.length ? [...new Set(products.map((product) => SURFACES[product.type] ?? product.type))].map((name) => {
    const versions = [...new Set(products.filter((product) => (SURFACES[product.type] ?? product.type) === name && product.version).map((product) => product.version))];
    return [name, ...versions].join(' ');
  }).join(', ') : 'not installed';
  if (providerSelectable(entry, platform)) return { id: entry.id, label: entry.name, meta, entry };
  return { id: entry.id, label: entry.name, disabled: true, entry, meta: !products.length ? meta
    : entry.supported === false ? 'found, support coming soon'
      : providerExtensionOnly(entry) ? 'VS Code extension only — standalone CLI required for MCP registration' : `${meta}; not usable without its CLI` };
}

/** Recorded activity, `[mm:ss] STATE message`, as a readable line. */
function activityItem(text) {
  const match = /^\[([\d:]+)\] ([A-Z]+) (.*)$/s.exec(text);
  if (!match) return { text, tone: 'warning' };
  const [, time, state, message] = match;
  const [glyph, tone] = { COMPLETED: ['✓', 'text'], FAILED: ['×', 'error'], CANCELLED: ['×', 'warning'] }[state] ?? ['◆', 'muted'];
  return { key: `${time} ${glyph}`, value: message, tone };
}

/** The last finished steps and the current one; a step that has ended is not listed twice. */
const recentActivity = (activity, count) => activity.filter((line, index) => index === activity.length - 1 || !/^\[[\d:]+\] (RUNNING|QUEUED) /.test(line)).slice(-count).map(activityItem);

const COMPONENT_NOTES = {
  'afyx-efficient-coding': 'A coding guidance skill. The host loads it only when you ask for it.',
  'afyx-odoo-engineering': 'A skill with version-specific Odoo knowledge.',
  'afyx-engineering-expert': 'A skill for system-level engineering that spans several disciplines.',
  'afyx-ui-architect': 'A skill for reviewing and building user interfaces.',
  'afyx-graph': 'A local code index. Hosts query it for callers, call paths, and the impact of a change.',
  'afyx-context': 'Shortens very large tool output and keeps the original recoverable.',
  'afyx-forge': 'Turns a complex task into a plan with checks for completion.',
  'afyx-usage-intelligence': 'Shows how many tokens your Codex sessions used.',
};

/** What AFYX adds to a host and where, from the same rules the lifecycle scripts use. */
function hostDetail(entry, env = process.env) {
  if (!entry.products?.length) return [{ text: entry.name, bold: true }, 'Not found on this machine. Install it, then run the installer again.'];
  const skills = { codex: join(homedir(), '.agents', 'skills'), claude: join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills'), antigravity: join(homedir(), '.gemini', 'config', 'skills') }[entry.id];
  if (entry.supported === false) return [{ text: entry.name, bold: true }, 'AFYX cannot set up this host yet. Nothing is changed in it.'];
  return [{ text: entry.name, bold: true }, '', { key: 'Adds', value: entry.id === 'claude-desktop' ? 'MCP servers, skills' : 'MCP servers, skills, routing instructions' },
    { key: 'MCP config', value: hostConfig(entry, env) }, { key: 'Skills', value: skills ? tidyHome(skills) : 'imported in the app' },
    '', { text: 'Only AFYX entries are merged. Your other settings stay as they are.', tone: 'muted' }];
}

function actionMeta(item) {
  const action = item.backendAction;
  const version = item.availableVersion || item.version || '';
  if (action === 'blocked') return { meta: 'blocked', metaTone: 'error' };
  if (action === 'skip') return { meta: `unchanged${item.version ? ` ${item.version}` : ''}` };
  if (item.version && item.version !== version) return { meta: `${action} ${item.version} → ${version}` };
  return { meta: `${action} ${version}`.trim() };
}

function componentDetail(item, plan) {
  return [{ text: item.name, bold: true }, item.detail || '', { key: 'State', value: String(item.currentState).toLowerCase() }, { key: 'Target', value: tidyHome(item.target) },
    ...(plan.additionalTargets || []).filter((target) => target.id === item.id).map((target) => ({ key: 'Also', value: tidyHome(target.target) })),
    { key: 'Version', value: `${item.version || 'none'} → ${item.availableVersion || 'n/a'}` }, { key: 'Owner', value: String(item.ownership).toLowerCase() },
    { key: 'Needs', value: (item.prerequisites || []).map((requirement) => requirement.key).join(', ') || 'nothing else' }];
}

export async function runMidnightCircuit({ input = process.stdin, output = process.stdout, pkgRoot = PACKAGE_ROOT, platform = process.platform, arch = process.arch, hosts, options = {}, plain = false, environment, detectEnvironment = detectInstallerEnvironment, backend = createBackendAdapter({ platform, pkgRoot }) } = {}) {
  if (plain) plainOutputs.add(output); else plainOutputs.delete(output);
  previousFrames.delete(output);
  const progressModel = new InstallerProgress({ reducedMotion: process.env.AFYX_REDUCED_MOTION === '1' });
  const color = !plain && process.env.NO_COLOR === undefined ? output.getColorDepth?.() >= 24 ? 24 : 16 : false;
  const show = (view) => {
    const args = { environment, version: environment?.package?.version || getPackageVersion(), ...view };
    if (plain) output.write(renderPlain({ ...args, columns: output.columns || 80 }));
    else drawScreen(output, renderFrame({ ...args, width: output.columns || 80, height: output.rows || 24, color }));
  };
  const leave = () => { if (!plain) output.write(`\x1b[0m\x1b[?25h\x1b[${output.rows || 24};1H\n`); };
  const catalog = JSON.parse(readFileSync(join(pkgRoot, 'scripts', 'components.json'), 'utf8')).components;
  const shortName = (name) => String(name).replace(/^Afyx /, '');
  const needsCodex = (id) => id === 'codex-usage-tracking' || id === 'afyx-usage-intelligence';
  let provider = [];
  let preset = 'recommended';
  let scope = 'global';
  let custom = [];
  let reviewedPlan;
  let reviewNotice = '';
  const backendOptions = () => ({ ...options, preset, provider: provider.join(','), providerScope: scope,
    customComponents: custom, skipProviderConfiguration: provider.length === 0, nonInteractive: true });
  const usable = (id) => !needsCodex(id) || (platform === 'win32' && provider.includes('codex'));
  const componentsOf = (id) => presetComponents(id, custom, pkgRoot).filter(usable);
  const hostNames = () => provider.map((id) => providers.find((entry) => entry.id === id)?.name ?? id).join(', ') || 'none, host setup skipped';

  /** Ask one question. Each option's own `detail` fills the right side. */
  const ask = ({ step, title, titleTone, subtitle, subtitleTone, detail, keys, action, done, failed, ...question }) => choose({ input, output, ...question,
    show: (option, view) => show({ step, title, titleTone, subtitle, subtitleTone, done, failed, detail: option?.detail ?? detail ?? [],
      action: option?.inert ? '' : option?.action ?? action ?? '', keys: keys ?? [['↑↓', 'move'], ['esc', 'back']], ...view }) });

  if (!plain) output.write('\x1b[2J\x1b[H');
  const operation = async (phase, message, step, action) => {
    const id = progressModel.begin(phase, message);
    const { started } = progressModel.operations.get(id);
    const working = () => show({ step, title: `${message}…`, subtitle: `Working ${elapsedLabel(progressModel.clock() - started)}`,
      detail: recentActivity(progressModel.activity, 5), keys: [['ctrl+c', 'stop safely']] });
    if (plain) output.write(`${message}...\n`); else working();
    const timer = !plain ? setInterval(working, progressModel.reducedMotion ? 1000 : 250) : null;
    const controller = new AbortController();
    const cancel = () => { controller.abort(); progressModel.stop('cancelled'); if (!plain) output.write('\x1b[0m\x1b[?25h'); };
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    try { const result = await action(controller.signal); if (controller.signal.aborted) throw new Error('Installer operation cancelled'); progressModel.end(id); return result; }
    catch (error) { progressModel.end(id, controller.signal.aborted ? 'cancelled' : 'failed', `${message}: ${String(error.message).split('\n')[0].slice(0, 512)}`); throw error; }
    finally { if (timer) clearInterval(timer); process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
  };
  environment ??= await operation('discovery', 'Checking this machine', 0, (signal) => detectEnvironment({ platform, arch, pkgRoot, signal }));
  const providers = hosts ?? await operation('discovery', 'Looking for installed hosts', 0, (signal) => discoverHosts(pkgRoot, signal));
  const hostOptions = providers.map((entry) => ({ ...hostOption(entry, platform), detail: hostDetail(entry) }));
  provider = hostOptions.filter((option) => !option.disabled).map((option) => option.id);
  const ready = provider.length;

  const plan = async (phase = 'planning') => {
    try {
      const result = await operation(phase, phase === 'revalidation' ? 'Checking that nothing changed since your review' : 'Preparing the plan, nothing is written', 2, (signal) => backend.plan(backendOptions(), { signal }));
      recordBackendExecution(environment, backend.executionShell);
      return result;
    } catch (error) {
      const diagnostic = recordInstallerDiagnostic(error);
      show({ step: 2, failed: true, title: 'FAILED — backend plan unavailable', titleTone: 'error', subtitle: 'Nothing was installed. Run the installer again after resolving the problem.',
        detail: [String(error.message).split('\n')[0], { key: 'Log', value: diagnostic }] });
      leave();
      throw new Error(`Backend plan failed. Diagnostic log: ${diagnostic}`);
    }
  };

  let screen = 'host';
  while (screen !== 'install') {
    if (screen === 'host') {
      const chosen = await ask({ step: 0, title: 'Which hosts should use AFYX?', multiple: true, options: hostOptions, checked: provider,
        subtitle: ready ? `${ready} ready on this machine. Nothing is written until you approve the plan.`
          : 'No ready host found. You can install the components now and set up a host later.',
        keys: [['↑↓', 'move'], ...(ready ? [['space', 'toggle']] : []), ['esc', 'quit']], action: 'Choose kit →' });
      if (chosen === null) { leave(); return null; }
      provider = chosen;
      // Only Claude Code reads MCP servers from a workspace, so only then is there a choice.
      if (provider.join() === 'claude') screen = 'scope';
      else { scope = 'global'; screen = 'kit'; }
    } else if (screen === 'scope') {
      const chosen = await ask({ step: 0, title: 'Where should Claude Code use AFYX?', subtitle: 'The scope decides which settings file is changed.', action: 'Choose kit →',
        selected: scope === 'workspace' ? 1 : 0, options: [
          { id: 'global', label: 'All projects', detail: ['AFYX is available in every project you open.', { key: 'MCP config', value: hostConfig({ id: 'claude' }) }] },
          { id: 'workspace', label: 'This workspace only', detail: ['AFYX is available only in the current workspace.', { key: 'Folder', value: options.workspaceRoot || process.cwd() }] },
        ] });
      if (chosen === null) screen = 'host';
      else { scope = chosen; screen = 'kit'; }
    } else if (screen === 'kit') {
      const chosen = await ask({ step: 1, title: 'Which kit should be installed?', subtitle: 'You can change this later by running the installer again.', action: 'Review plan →',
        selected: PRESETS.findIndex(([id]) => id === preset), options: PRESETS.map(([id, label, text]) => {
          const support = runtimeSupport(id, platform, arch);
          const names = id === 'custom' ? [] : componentsOf(id).map((component) => shortName(catalog.find((entry) => entry.id === component).name));
          return { id, label, disabled: !support.supported, action: id === 'custom' ? 'Choose components →' : undefined,
            meta: !support.supported ? support.reason : id === 'custom' ? 'you decide' : `${names.length} component${names.length === 1 ? '' : 's'}`,
            detail: [{ text: label, bold: true }, '', text, ...(names.length ? ['', ...names.map((name) => ({ text: `✓ ${name}` }))] : [])] };
        }) });
      if (chosen === null) screen = provider.join() === 'claude' ? 'scope' : 'host';
      else { preset = chosen; screen = preset === 'custom' ? 'custom' : 'review'; }
    } else if (screen === 'custom') {
      const graph = runtimeSupport('full', platform, arch);
      const chosen = await ask({ step: 1, title: 'Which components should be installed?', multiple: true, checked: custom.filter(usable), action: 'Review plan →',
        subtitle: reviewNotice || 'Choose at least one.', subtitleTone: reviewNotice ? 'warning' : 'muted', keys: [['↑↓', 'move'], ['space', 'toggle'], ['esc', 'back']],
        options: catalog.filter((entry) => (entry.platforms === 'all' || (platform === 'win32' && entry.platforms === 'windows')) && usable(entry.id)).map((entry) => {
          const blocked = entry.id === 'afyx-graph' && !graph.supported;
          return { id: entry.id, label: shortName(entry.name), disabled: blocked, meta: blocked ? 'not available on this platform' : entry.type,
            detail: [{ text: shortName(entry.name), bold: true }, '', COMPONENT_NOTES[entry.id] ?? ''] };
        }) });
      reviewNotice = '';
      if (chosen === null) screen = 'kit';
      else if (!chosen.length) reviewNotice = 'Choose at least one component to continue.';
      else { custom = chosen; screen = 'review'; }
    } else {
      reviewedPlan = await plan();
      const items = reviewedPlan.components.filter((item) => item.desired || item.backendAction !== 'skip');
      const blocked = items.filter((item) => item.desired && item.backendAction === 'blocked');
      const blockers = [...(reviewedPlan.blockers || []), ...blocked.map((item) => `${shortName(item.name)}: ${item.detail}`)];
      const changes = items.filter((item) => item.desired && item.backendAction !== 'skip').length;
      const summary = [{ text: blockers.length ? 'What stops this plan' : 'What will happen', bold: true },
        ...blockers.map((reason) => ({ text: `BLOCK: ${reason}`, tone: 'error' })),
        { key: 'Hosts', value: hostNames() }, { key: 'Scope', value: scope === 'global' ? 'all projects' : 'this workspace only' },
        { key: 'Kit', value: PRESETS.find(([id]) => id === preset)[1] }, { key: 'Changes', value: `${changes} of ${items.length} components` },
        '', { text: 'Only this plan is applied. If anything changes first, you review it again.', tone: 'muted' }];
      const chosen = await ask({ step: 2, fresh: true, title: blockers.length ? 'This plan cannot be installed yet' : 'Ready to install?', titleTone: blockers.length ? 'warning' : undefined,
        subtitle: reviewNotice || (blockers.length ? 'Resolve the reason shown, then check again. Nothing has been written.' : 'Nothing has been written yet. The list shows what happens to each component.'),
        subtitleTone: reviewNotice ? 'warning' : 'muted', detail: summary, options: [
          blockers.length ? { id: 'again', label: 'Check again', action: 'Check again' } : { id: 'apply', label: 'Approve and install', action: 'Install →' },
          { id: 'cancel', label: 'Cancel without changes', action: 'Quit' },
          ...items.map((item) => ({ id: `component:${item.id}`, inert: true, label: shortName(item.name), ...actionMeta(item), detail: componentDetail(item, reviewedPlan) })),
        ] });
      reviewNotice = '';
      if (chosen === null) screen = preset === 'custom' ? 'custom' : 'kit';
      else if (chosen === 'cancel') { leave(); return null; }
      else if (chosen === 'apply') {
        const currentPlan = await plan('revalidation');
        if (currentPlan.fingerprint === reviewedPlan.fingerprint) screen = 'install';
        else reviewNotice = 'PLAN CHANGED: something changed on this machine. Review the updated plan.';
      }
    }
  }

  const tracePath = join(mkdtempSync(join(tmpdir(), 'afyx-installer-execution-')), 'backend.log');
  writeFileSync(tracePath, `Source root: ${pkgRoot}\nPlan: ${reviewedPlan.fingerprint}\n`, { mode: 0o600 });
  const applyId = progressModel.begin('install', 'Applying the approved plan');
  const selectedItems = reviewedPlan.components.filter((item) => item.desired);
  const plannedOperations = new Set(selectedItems.filter((item) => item.backendAction !== 'skip').map((item) => item.id));
  const completedOperations = new Set();
  const applyStarted = progressModel.operations.get(applyId).started;
  const buffers = new Map();
  const showProgress = () => {
    const known = new Map([...progressModel.operations.values()].filter((item) => item.componentId).map((item) => [item.componentId, item]));
    const rows = selectedItems.map((item) => {
      const current = known.get(item.id);
      const label = shortName(item.name);
      if (!current) return item.backendAction === 'skip' ? { label, mark: '✓', markTone: 'dim', meta: 'unchanged' } : { label, mark: '◇', markTone: 'dim', tone: 'muted', meta: 'waiting' };
      if (current.state === 'completed') return { label, mark: '✓', markTone: 'success', meta: 'applied' };
      if (current.state !== 'running' && current.state !== 'queued') return { label, mark: '×', markTone: 'error', meta: current.state, metaTone: 'error' };
      const amount = current.total === null ? elapsedLabel(progressModel.clock() - current.started) : `${Math.floor(100 * current.completed / current.total)}%`;
      return { label, mark: '◆', markTone: 'primary', meta: `${current.phase} ${amount}`, metaTone: 'primary' };
    });
    const total = plannedOperations.size;
    const bar = total ? Math.floor(24 * completedOperations.size / total) : 0;
    show({ step: 3, title: 'Installing AFYX', rows, keys: [['ctrl+c', 'stop safely']],
      subtitle: `${total ? `${completedOperations.size} of ${total} changes applied` : 'No component changes needed'}, ${elapsedLabel(progressModel.clock() - applyStarted)} elapsed. Everything is verified afterwards.`,
      detail: [...(total ? [{ text: `${'━'.repeat(bar)}${'─'.repeat(24 - bar)} ${completedOperations.size}/${total}`, tone: 'primary' }] : []),
        ...recentActivity(progressModel.activity, 6), { key: 'Log', value: tidyHome(tracePath) }] });
  };
  const consume = (raw) => {
    const line = stripVTControlCharacters(raw).trim();
    if (line.startsWith(INSTALL_PROGRESS_PREFIX)) {
      try {
        const event = JSON.parse(line.slice(INSTALL_PROGRESS_PREFIX.length));
        if (event.componentId && !reviewedPlan.components.some((item) => item.id === event.componentId)) throw new Error('Unknown progress component');
        const accepted = progressModel.accept(event);
        if (plannedOperations.has(accepted.componentId) && accepted.state === 'completed' && ['install', 'update', 'repair'].includes(accepted.phase)) completedOperations.add(accepted.componentId);
      } catch {
        progressModel.activity.push('WARNING: malformed backend progress; see complete backend log.');
      }
    } else if (/\b(error|failed|warning|rollback|recovery)\b/i.test(line)) {
      progressModel.activity.push(`WARNING: ${line.slice(0, 512)}`);
    }
    if (progressModel.activity.length > 64) progressModel.activity.splice(0, progressModel.activity.length - 64);
  };
  let lastPlainActivity = '';
  const onOutput = (chunk, stream = 'stdout') => {
    appendFileSync(tracePath, chunk);
    const lines = ((buffers.get(stream) || '') + chunk).split(/\r?\n/);
    buffers.set(stream, lines.pop().slice(-65_536));
    for (const line of lines) consume(line);
    if (plain && progressModel.activity.at(-1) !== lastPlainActivity) {
      lastPlainActivity = progressModel.activity.at(-1);
      output.write(`${lastPlainActivity}\n`);
    }
  };
  showProgress();
  let animation = null;
  const startProgress = () => {
    if (!animation && !plain) animation = setInterval(showProgress, progressModel.reducedMotion ? 1000 : 250);
  };
  const finish = async (exitCode) => {
    if (animation) clearInterval(animation);
    for (const pending of buffers.values()) if (pending) consume(pending);
    progressModel.end(applyId, exitCode === 0 ? 'completed' : 'failed', 'Installer finished; verification decides the result');
    if (exitCode !== 0) progressModel.stop('failed');
    try {
      const actual = await operation('validation', 'Reading the installed state', 3, (signal) => backend.plan(backendOptions(), { signal }));
      const verification = await operation('verify', 'Verifying components and host settings', 3, (signal) => backend.verify(backendOptions(), { signal }));
      const verificationPath = join(dirname(tracePath), 'verification.json');
      recordBackendExecution(environment, backend.executionShell);
      writeFileSync(verificationPath, JSON.stringify({ ...verification, environment }, null, 2) + '\n', { mode: 0o600 });
      const result = await operation('receipt', 'Writing the receipt', 3, () => summarizeExecution(actual, verification, exitCode, reviewedPlan));
      const passed = result.status === 'PASS';
      const checks = verification.rows.filter((row) => row.state === 'FAIL' || /^(Afyx Graph MCP|Antigravity MCP|Claude Code MCP|Afyx workflow MCP|Provider MCP|Afyx Context Engine|Afyx Forge Core|Core readiness)$/.test(row.name));
      const failedChecks = checks.filter((row) => row.state === 'FAIL' && row.name !== 'Core readiness');
      const summary = [
        ...failedChecks.flatMap((row) => [{ text: `FAILED CHECK: ${row.name}`, tone: 'error', bold: true }, row.detail || 'See the verification log.']),
        ...(passed ? [] : ['', 'Review the failed checks before changing anything. Preserve user changes; repair only what you approve, then verify again.', '']),
        ...(provider.length ? ['Restart your hosts so they load the new settings.'] : ['No host was set up. Run the installer again to add one.']),
        { key: 'Hosts', value: hostNames() }, { key: 'Result', value: `${result.status}, installer exit=${exitCode}, verify exit=${verification.exitCode}` },
        ...(passed ? ['', { text: 'Later: afyx-engineering-kit verify, update, or uninstall.', tone: 'muted' }, ''] : ['']),
        { text: `Verification log: ${tidyHome(verificationPath)}`, tone: 'muted' }, { text: `Installer log: ${tidyHome(tracePath)}`, tone: 'muted' }];
      const ORDER = { FAILED: 0 };
      const receipt = { step: 3, done: passed, failed: !passed, title: passed ? 'AFYX is installed and verified' : 'Installation needs attention', titleTone: passed ? 'success' : 'error',
        subtitle: passed ? 'The list shows each component and check.' : 'One or more checks failed. The list shows each one.', detail: summary };
      const rows = [
        ...checks.filter((row) => row.state === 'FAIL').map((row, index) => ({ id: `failed:${index}`, label: row.name, mark: '×', markTone: 'error', meta: 'failed', metaTone: 'error',
          detail: [{ text: row.name, bold: true }, row.detail || 'See the verification log.'] })),
        ...result.components.map((item, index) => ({ item, state: actual.components[index], index })).filter(({ item }) => item.status !== 'SKIPPED')
          .sort((a, b) => (ORDER[a.item.status] ?? 1) - (ORDER[b.item.status] ?? 1)).map(({ item, state, index }) => ({
            id: `component:${index}`, label: shortName(item.name), mark: item.status === 'PASS' ? '✓' : '×', markTone: item.status === 'PASS' ? 'success' : 'error',
            meta: `${item.outcome === 'SKIPPED' ? 'unchanged' : item.outcome.toLowerCase()}${item.version ? ` ${item.version}` : ''}`,
            detail: componentDetail(state, reviewedPlan) })),
        ...checks.filter((row) => row.state !== 'FAIL').map((row, index) => ({ id: `check:${index}`, label: row.name, ...(row.state === 'OK' ? { mark: '✓', markTone: 'success' } : { mark: '◇', markTone: 'dim' }), meta: String(row.state).toLowerCase(),
          detail: [{ text: row.name, bold: true }, row.detail || ''] })),
      ];
      if (input.isTTY && output.isTTY) {
        try {
          await ask({ ...receipt, action: 'Close', keys: [['↑↓', 'inspect'], ['esc', 'close']],
            options: [{ id: 'close', label: `Finish — ${result.status}`, meta: `verify exit=${verification.exitCode}` }, ...rows.map((row) => ({ ...row, action: 'Close', inert: plain }))] });
        } catch (error) {
          output.write(`\nReceipt closed: ${error.message} Verified result: ${result.status}.\n`);
          return /Ctrl\+C|SIGTERM/.test(error.message) ? 130 : 1;
        }
      } else show({ ...receipt, rows });
      leave();
      return passed ? 0 : 1;
    } catch (error) {
      const diagnostic = recordInstallerDiagnostic(error);
      show({ step: 3, failed: true, title: 'Verification: NOT TESTED / FAILED', titleTone: 'error', subtitle: 'Changes may have been made but could not be verified. Resolve the problem, then run verify.',
        detail: [String(error.message).split('\n')[0], { key: 'Installer', value: `exit=${exitCode}` }, { key: 'Diagnostic', value: diagnostic }, { key: 'Log', value: tracePath }] });
      leave();
      return 1;
    }
  };
  return { preset, provider: provider.join(','), providerScope: scope, customComponents: custom,
    skipProviderConfiguration: provider.length === 0, nonInteractive: true,
    expectedPlan: reviewedPlan.fingerprint, finish, onOutput, startProgress };
}
