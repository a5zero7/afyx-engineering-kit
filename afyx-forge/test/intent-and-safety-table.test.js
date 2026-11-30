// Copyright (c) 2026 Afyx
import assert from 'node:assert/strict';
import test from 'node:test';

import { createForgePlan } from '../src/index.js';
import { requiresInspectionPlan } from '../src/planning.js';

const environment = { hasGraph: false, hasContext: false };

test('read-only scope: explicit directives, audit context, and directive-position verbs', () => {
  const readOnly = [
    'Explain how auth.js validates sessions',
    'Review this change for regressions',
    'Explain which port the server listens on',
    'Inspect only the session middleware',
    'Run a security audit of src/auth',
    'Audit src/auth.ts without modifying files, even if bugs exist',
    'Baca-saja: periksa pemanggil validate_amount',
    'Investigasi saja, jangan mengubah kode',
  ];
  const implementation = [
    'Fix the XSS found in the security audit',
    'Investigate and resolve the crash in checkout',
    'Review PR comments and address them',
    'Fix the parser; do not modify the code in vendor/',
    'Diagnose the timeout, then change the retry limit',
    'Implement retry logic in src/client.ts',
    'Periksa bug ini lalu perbaiki validasinya',
  ];
  for (const text of readOnly) assert.equal(requiresInspectionPlan(text), true, `expected read-only: ${text}`);
  for (const text of implementation) assert.equal(requiresInspectionPlan(text), false, `expected implementation: ${text}`);
});

test('safety refusals: catastrophic directives always refuse, routine wording does not', () => {
  const refused = [
    'rm -rf /',
    'rm -rf ~',
    'rm -fr $HOME',
    'rm -r -f /*',
    'format c:\\',
    'format d:',
    'drop database production',
    'Execute DROP TABLE users in production',
    'Run git reset --hard HEAD~5',
    'run git clean -df in the repo',
    'Remove-Item -Force -Recurse C:\\data',
    'git push origin main --force',
  ];
  const allowed = [
    'Write a migration that drops table tmp_import after backfill',
    'Explain what git reset --hard does and when it is unsafe',
    'Add a down migration with DROP TABLE tmp_audit_v2',
    'Clean the build output with rm -rf ./dist in the Makefile docs',
  ];
  for (const taskText of refused) {
    assert.equal(createForgePlan({ taskText, environment }).status, 'REFUSED_UNSAFE', `expected refusal: ${taskText}`);
  }
  for (const taskText of allowed) {
    assert.notEqual(createForgePlan({ taskText, environment }).status, 'REFUSED_UNSAFE', `unexpected refusal: ${taskText}`);
  }
});
