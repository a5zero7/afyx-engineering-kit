/**
 * Shared secret-policy corpus parity: the Graph copy of the policy must agree
 * with afyx-context/src/privacy.js on every pinned case.
 */

import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { isSensitiveFilePath, redactSourceLiterals } from '../src/utils';

interface Corpus {
  textSecrets: Array<{ text: string; secret: string }>;
  textSafe: string[];
  sourceSafe: string[];
  sensitivePaths: string[];
  safePaths: string[];
  pathological: Array<{ unit: string; repeat: number }>;
}

const corpusPath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'contracts', 'afyx-secret-policy-corpus-v1.json');
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8')) as Corpus;

describe('secret policy corpus (Graph copy)', () => {
  it('masks every positive case and keeps the masked text the same length', () => {
    for (const { text, secret } of corpus.textSecrets) {
      const masked = redactSourceLiterals(text);
      expect(masked.includes(secret), `not masked: ${text} -> ${masked}`).toBe(false);
      expect(masked.length).toBe(text.length);
    }
  });

  it('leaves prose, counters, placeholders, and non-secret literals untouched', () => {
    for (const text of [...corpus.textSafe, ...corpus.sourceSafe]) {
      expect(redactSourceLiterals(text), `rewritten: ${text}`).toBe(text);
    }
  });

  it('agrees on sensitive and safe paths', () => {
    for (const p of corpus.sensitivePaths) expect(isSensitiveFilePath(p), `allowed: ${p}`).toBe(true);
    for (const p of corpus.safePaths) expect(isSensitiveFilePath(p), `refused: ${p}`).toBe(false);
  });

  it('stays linear on pathological input (no ReDoS)', () => {
    for (const { unit, repeat } of corpus.pathological) {
      const input = unit.repeat(repeat);
      const started = Date.now();
      redactSourceLiterals(input);
      expect(Date.now() - started, `${JSON.stringify(unit)} x${repeat}`).toBeLessThan(2000);
    }
  });
});
