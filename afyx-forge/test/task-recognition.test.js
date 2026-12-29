// Copyright (c) 2026 Afyx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { classifyTask, extractReferencedFiles, TASK_CATEGORIES } from '../src/classifier.js';
import { createForgePlan } from '../src/index.js';
import { requiresInspectionPlan } from '../src/planning.js';

const plan = (taskText) => createForgePlan({ taskText, environment: { hasGraph: false, hasContext: false }, timestamp: '2026-01-01T00:00:00Z' });
const category = (text) => classifyTask(text).primaryCategory;

test('a referenced file keeps its whole extension', () => {
  for (const name of ['a.json', 'a.jsonc', 'a.json5', 'a.jsonl', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.py', 'a.pyi',
    'a.md', 'a.mdx', 'a.css', 'a.scss', 'a.sass', 'a.html', 'a.htm', 'a.sql', 'a.yml', 'a.yaml', 'a.csv', 'a.cs', 'a.d.ts', 'a.kts']) {
    assert.deepEqual(extractReferencedFiles(`Update src/${name}, then stop.`), [`src/${name}`]);
    assert.deepEqual(extractReferencedFiles(`Update src/${name}.`), [`src/${name}`], 'a full stop is not part of the name');
  }
});

test('a name that only starts like a supported extension is not a file reference', () => {
  for (const text of ['open dist/app.js.map', 'see run.shx', 'see cache.pyc', 'see build.tsbuildinfo', 'visit https', 'Requires Node.js 22 or newer.', 'Vue.js and Next.js apps']) {
    assert.deepEqual(extractReferencedFiles(text), [], text);
  }
});

test('a task that matches no category is not called a defect', () => {
  for (const text of ['Add a dark mode switch to the settings page', 'Write release notes for version 3',
    'Rename the customer label on the invoice', 'Tambahkan tombol ekspor di halaman laporan',
    'Read docs/ and plan the change described in docs/change.md. docs/steps.json lists the steps.']) {
    assert.equal(category(text), TASK_CATEGORIES.UNCLASSIFIED, text);
    const result = plan(text);
    assert.doesNotMatch(JSON.stringify([result.guidance, result.executionPlan]), /symptom|root[- ]cause|defect/i, text);
    assert.equal('executionDirective' in result.adaptivePolicy, false);
  }
});

test('reported symptoms and the existing categories stay as they were', () => {
  for (const [text, expected] of [
    ['The login page returns a 500 after the update', 'UNKNOWN_DEFECT_DIAGNOSIS'],
    ['Checkout crashes when the cart is empty', 'UNKNOWN_DEFECT_DIAGNOSIS'],
    ['Export no longer works', 'UNKNOWN_DEFECT_DIAGNOSIS'],
    ['Tombol simpan tidak berfungsi', 'UNKNOWN_DEFECT_DIAGNOSIS'],
    ['Investigate the slow report', 'UNKNOWN_DEFECT_DIAGNOSIS'],
    ['Fix calculation in src/math.js', 'KNOWN_FILE_BUG'],
    ['Fix a typo in the footer', 'NEGATIVE_SIMPLE'],
    ['Fix the OAuth token check', 'SECURITY_SENSITIVE'],
    ['Plan the schema migration of the orders table', 'DATA_RELIABILITY'],
    ['Change the interface contract used by both apps', 'CROSS_MODULE_CHANGE'],
  ]) assert.equal(category(text), expected, text);
});

test('a task that forbids changes gets no step that edits', () => {
  for (const text of ['Fix the plan in docs/change.md. Do not change any file.', 'Add up the totals. Do not modify any files.',
    'Write a proposal without changing any files', 'Create a list of risks and make no changes.', 'Do not change any file in this repository; write the answer here.',
    'Buat ringkasan, jangan mengubah berkas apa pun']) {
    assert.equal(requiresInspectionPlan(text), true, text);
    const result = plan(text);
    assert.deepEqual(result.executionPlan.steps.map((step) => step.id), ['analysis', 'verification', 'report'], text);
    assert.doesNotMatch(JSON.stringify([result.guidance, result.executionPlan]), /edit_file|Focused Edit|Apply the smallest/, text);
  }
});

test('a prohibition with an exception or a location is still an implementation task', () => {
  for (const text of ['Fix the parser. Do not change any files except src/parser.js', 'Fix the parser; do not change files outside src/',
    'Update the price. Do not change any other file', 'Perbaiki parser, jangan mengubah berkas selain src/parser.js',
    'Fix login without changing the code structure', 'Add the export feature, do not modify existing code', 'Fix the bug without changing files unnecessarily',
    'Refactor utils.js without editing file names', 'Fix the parser. Do not change any file under vendor/']) {
    assert.equal(requiresInspectionPlan(text), false, text);
  }
});

test('the plan contract lists every category', () => {
  const schema = JSON.parse(readFileSync(new URL('../contracts/forge-plan-v1.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual([...schema.properties.classification.properties.primaryCategory.enum].sort(), Object.values(TASK_CATEGORIES).sort());
});
