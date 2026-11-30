// Copyright (c) 2026 Afyx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  canPersistSegment, containsSecretText, isSecretKeyName, isSensitiveFilePath,
  redactSensitiveRecord, redactSensitiveText,
} from '../../afyx-context/src/privacy.js';

const corpus = JSON.parse(readFileSync(new URL('../contracts/afyx-secret-policy-corpus-v1.json', import.meta.url), 'utf8'));

test('secret corpus: every positive case is detected, refused for persistence, and redacted', () => {
  for (const { text, secret } of corpus.textSecrets) {
    assert.equal(containsSecretText(text), true, `not detected: ${text}`);
    assert.equal(canPersistSegment({ id: 'seg', classification: 'normal', content: text, provenance: {} }), false, `persisted: ${text}`);
    assert.equal(redactSensitiveText(text).includes(secret), false, `not redacted: ${text} -> ${redactSensitiveText(text)}`);
  }
});

test('secret corpus: ordinary prose, counters, placeholders, and code expressions stay untouched', () => {
  for (const text of corpus.textSafe) {
    assert.equal(containsSecretText(text), false, `false positive: ${text}`);
    assert.equal(redactSensitiveText(text), text, `rewritten: ${text}`);
  }
});

test('secret corpus: sensitive paths are refused by segment and canonical name', () => {
  for (const path of corpus.sensitivePaths) assert.equal(isSensitiveFilePath(path), true, `allowed: ${path}`);
  for (const path of corpus.safePaths) assert.equal(isSensitiveFilePath(path), false, `refused: ${path}`);
});

test('secret corpus: secret-named record keys lose their values recursively', () => {
  const redacted = redactSensitiveRecord({
    summary: 'DB_PASSWORD=synthPwValue01', detail: { awsSecretAccessKey: 'raw-value', nested: [{ apiKey: 'raw-key' }] },
    count: 3,
  });
  assert.equal(JSON.stringify(redacted).includes('synthPwValue01'), false);
  assert.equal(redacted.detail.awsSecretAccessKey, '[REDACTED]');
  assert.equal(redacted.detail.nested[0].apiKey, '[REDACTED]');
  assert.equal(redacted.count, 3);
  for (const name of ['DB_PASSWORD', 'aws_secret_access_key', 'githubToken', 'MYSQL_PWD']) assert.equal(isSecretKeyName(name), true, name);
  for (const name of ['bypass', 'token_count', 'max_tokens', 'compass']) assert.equal(isSecretKeyName(name), false, name);
});

test('secret corpus: pathological inputs stay linear (no ReDoS)', () => {
  for (const { unit, repeat } of corpus.pathological) {
    const input = unit.repeat(repeat);
    const started = process.hrtime.bigint();
    containsSecretText(input);
    redactSensitiveText(input);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 2000, `${JSON.stringify(unit)} x${repeat} took ${elapsedMs.toFixed(0)} ms`);
  }
});
