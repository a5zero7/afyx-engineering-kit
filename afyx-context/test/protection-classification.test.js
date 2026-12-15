import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AfyxContextEngine, classifyContent } from '../src/index.js';

function lab(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afyx-context-protection-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function stateBytes(dir) {
  const chunks = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) chunks.push(fs.readFileSync(path.join(entry.parentPath ?? entry.path, entry.name), 'utf8'));
  }
  return chunks.join('\n');
}

const githubToken = `ghp_${'A'.repeat(36)}`;
const DIAGNOSTIC = {
  jsTypeError: 'TypeError: Cannot read properties of undefined (reading "x")\n    at f (a.js:3:9)',
  assertionError: 'AssertionError: expected 3 got 4',
  npmErr: 'npm ERR! code ELIFECYCLE\nnpm ERR! errno 1',
  nodeErrCode: 'code: ERR_MODULE_NOT_FOUND',
  goPanic: 'panic: runtime error: index out of range [5] with length 3',
  rustPanicked: "thread 'main' panicked at src/main.rs:4:5",
  fatal: 'fatal: not a git repository (or any of the parent directories)',
  segfault: 'Segmentation fault (core dumped)',
  sigsegv: 'process terminated by SIGSEGV',
  tapNotOk: 'ok 2 - loads\nnot ok 3 - parses config\n  ---\n  at: test.js:12',
  tapBailOut: 'Bail out! database unavailable',
  mochaFailing: '  2 passing\n  1 failing',
  failedTests: 'Tests: 1 failed, 41 passed, 42 total',
  pythonFrame: 'Traceback (most recent call last):\n  File "app.py", line 3, in <module>',
  pythonFrameOnly: '  File "/srv/app.py", line 88, in handler\n    run()',
  jsFrameOnly: 'request rejected\n    at handle (server.js:41:7)',
  javaFrame: 'java.lang.IllegalStateException\n\tat com.acme.Job.run(Job.java:12)',
  goroutine: 'goroutine 1 [running]:\nmain.main()',
  exitStatus: 'command exited with code 2',
  nonZeroExit: 'subprocess returned non-zero exit status',
  plainError: 'ERROR: build failed',
  errnoCode: 'Error code ENOENT: no such file',
};
const SECURITY = {
  pemKey: '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  passwordAssignment: 'db_password=hunter2',
  bearerHeader: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc',
  githubToken: `token ${githubToken}`,
  awsKey: `aws_access_key_id = AKIA${'B'.repeat(16)}`,
  credentialUrl: 'postgres://admin:s3cr3tpass@db.internal:5432/app',
  http403: 'HTTP/1.1 403 Forbidden',
  http401: 'HTTP/2 401',
  authFailed: 'authentication failed for user deploy',
  invalidToken: 'request rejected: invalid token',
  cve: 'lodash 4.17.20 is affected by CVE-2021-23337',
  vulnerability: 'audit found 2 high severity vulnerabilities',
  eacces: 'EACCES: open /etc/shadow',
  permissionDenied: 'permission denied for credential store',
};
const NORMAL = {
  zeroErrors: 'Build finished with 0 errors and 0 warnings',
  prose: 'The handler merges the configuration and returns the result.',
  identifiers: 'function handleError(input) { return normalize(input); }',
  codeLine: 'const total = items.reduce((sum, item) => sum + item.price, 0);',
  exitZero: 'process exited with code 0',
  okTap: 'ok 1 - loads\nok 2 - parses',
  statusLine: 'HTTP/1.1 200 OK',
};

test('protects diagnostic shapes that keyword matching missed', () => {
  for (const [name, text] of Object.entries(DIAGNOSTIC)) {
    assert.equal(classifyContent(text), 'diagnostic', name);
  }
});

test('protects security findings, authorization failures and secret-bearing content', () => {
  for (const [name, text] of Object.entries(SECURITY)) {
    assert.equal(classifyContent(text), 'security', name);
  }
});

test('keeps ordinary content eligible for compression', () => {
  for (const [name, text] of Object.entries(NORMAL)) {
    assert.equal(classifyContent(text), 'normal', name);
  }
});

test('a normal hint never downgrades protected content and security outranks diagnostics', () => {
  assert.equal(classifyContent(DIAGNOSTIC.jsTypeError, 'normal'), 'diagnostic');
  assert.equal(classifyContent(SECURITY.githubToken, 'normal'), 'security');
  assert.equal(classifyContent(`${DIAGNOSTIC.npmErr}\n${SECURITY.passwordAssignment}`), 'security');
  assert.equal(classifyContent(`${'ordinary context '.repeat(500)}\n${DIAGNOSTIC.tapNotOk}`), 'diagnostic');
});

test('classification stays linear on adversarial near-miss input', () => {
  const inputs = [
    ' at '.repeat(50_000),
    `${' '.repeat(16)}at ${'x:'.repeat(200_000)}`,
    'File "'.repeat(40_000),
    'exit code '.repeat(40_000),
    'Error'.repeat(100_000),
  ];
  for (const input of inputs) {
    const started = performance.now();
    classifyContent(input);
    assert.ok(performance.now() - started < 1_000, `slow classification for ${input.slice(0, 20)}`);
  }
});

test('mandatory diagnostics stay visible under budget pressure instead of becoming references', (t) => {
  const engine = new AfyxContextEngine({ stateDir: lab(t), ownerId: 'owner', sessionId: 'diag' });
  const filler = 'ordinary context '.repeat(200);
  const result = engine.reduce({
    budgetChars: 900,
    segments: [
      { id: 'log', content: filler },
      { id: 'failure', content: DIAGNOSTIC.jsTypeError },
      { id: 'tap', content: DIAGNOSTIC.tapNotOk },
    ],
  });
  assert.equal(result.mode, 'optimized');
  assert.deepEqual(result.items.map((item) => [item.id, item.disposition]),
    [['log', 'reference'], ['failure', 'original'], ['tap', 'original']]);
  assert.ok(result.renderedContext.includes(DIAGNOSTIC.jsTypeError));
  assert.ok(result.renderedContext.includes(DIAGNOSTIC.tapNotOk));
  assert.equal(engine.retrieve(result.items[0].reference), filler);
});

test('an oversized diagnostic is never hidden behind an opaque reference', (t) => {
  const engine = new AfyxContextEngine({ stateDir: lab(t), ownerId: 'owner', sessionId: 'oversized' });
  const frames = Array.from({ length: 40 }, (_, i) => `    at step${i} (src/pipeline.js:${i + 10}:5)`).join('\n');
  const failure = `TypeError: Cannot read properties of undefined (reading "id")\n${frames}`;
  const result = engine.reduce({
    budgetChars: 600,
    segments: [{ id: 'failure', content: failure }, { id: 'log', content: 'ordinary context '.repeat(200) }],
  });
  assert.ok(result.renderedContext.includes(failure), 'diagnostic evidence is not visible');
  assert.notEqual(result.items.find((item) => item.id === 'failure').disposition, 'reference');
});

test('secret-bearing content is never persisted as a recovery reference', (t) => {
  const stateDir = lab(t);
  const engine = new AfyxContextEngine({ stateDir, ownerId: 'owner', sessionId: 'secret' });
  const secretLog = `deploy step\n${SECURITY.githubToken}\n${'ordinary context '.repeat(200)}`;
  const result = engine.reduce({
    budgetChars: 600,
    segments: [{ id: 'filler', content: 'ordinary context '.repeat(200) }, { id: 'secret', content: secretLog }],
  });
  const secretItem = result.items.find((item) => item.id === 'secret');
  assert.equal(secretItem.classification, 'security');
  assert.equal(secretItem.disposition, 'original');
  assert.equal(secretItem.reference, undefined);
  assert.ok(!stateBytes(stateDir).includes(githubToken), 'secret material reached the recovery store');
});
