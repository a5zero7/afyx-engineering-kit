/**
 * The viewer carries the AFYX identity: its theme repeats the shared design
 * tokens, both schemes keep text readable, and an exported image uses the same
 * light values as the page.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { EXPORT_COLORS } from '../ui/src/lib/export-svg';

const engine = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(engine, 'ui/src/lib/theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const shared = JSON.parse(fs.readFileSync(path.resolve(engine, '../../docs/UX/design-tokens.json'), 'utf8')) as Record<'dark' | 'light', Record<string, string>>;

type Tokens = Record<string, string>;
const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selector: match[1]!.trim(),
  tokens: Object.fromEntries([...match[2]!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((token) => [token[1]!, token[2]!.toLowerCase()])) as Tokens,
}));
const light = blocks[0]!.tokens;
const dark = blocks.find((block) => block.selector.includes(':not('))!.tokens;

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

describe('viewer theme', () => {
  it('repeats the shared design tokens in both schemes', () => {
    const roles: Record<string, string> = {
      paper: 'canvas', 'paper-2': 'surface', press: 'selected', rule: 'line', ink: 'text', 'ink-3': 'muted', 'ink-4': 'dim',
      accent: 'primary', amber: 'warning', success: 'success', danger: 'error',
    };
    for (const [scheme, tokens] of [['light', light], ['dark', dark]] as const) {
      for (const [name, role] of Object.entries(roles)) expect(tokens[name], `${scheme} --${name}`).toBe(shared[scheme][role]!.toLowerCase());
    }
  });

  it('defines the same values wherever a scheme can be chosen', () => {
    expect(blocks.filter((block) => Object.keys(block.tokens).length > 0)).toHaveLength(4);
    expect(blocks.find((block) => block.selector.startsWith(":root[data-theme='dark']"))!.tokens).toEqual(dark);
    expect(blocks.find((block) => block.selector === "[data-theme='light']")!.tokens).toEqual(light);
  });

  it.each([['light', light], ['dark', dark]] as const)('keeps text at 4.5:1 and shapes at 3:1 (%s)', (_, tokens) => {
    for (const background of ['paper', 'paper-2', 'press', 'accent-soft']) {
      for (const text of ['ink', 'ink-2', 'ink-3', 'accent-ink', 'code-comment']) {
        expect(contrast(tokens[text]!, tokens[background]!), `--${text} on --${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const background of ['paper', 'paper-2']) {
      for (const text of ['amber', 'success', 'danger']) expect(contrast(tokens[text]!, tokens[background]!), `--${text} on --${background}`).toBeGreaterThanOrEqual(4.5);
      for (const shape of ['ink-4', 'accent']) expect(contrast(tokens[shape]!, tokens[background]!), `--${shape} on --${background}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(tokens.amber!, tokens['amber-soft']!)).toBeGreaterThanOrEqual(4.5);
  });

  it('exports an image with the light values of the page', () => {
    const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`).replace(/(\D)(\d)/, '$1-$2');
    for (const [name, value] of Object.entries(EXPORT_COLORS)) expect(value, name).toBe(light[kebab(name)]);
  });
});
