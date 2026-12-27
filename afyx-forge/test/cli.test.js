import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli.js';

describe('Afyx Forge Core — CLI Interface', () => {
  it('exits 0 for version check', async () => {
    const code = await runCli(['--version']);
    assert.equal(code, 0);
  });

  it('exits 0 for doctor check', async () => {
    const code = await runCli(['doctor']);
    assert.equal(code, 0);
  });

  it('produces valid JSON plan for valid task', async () => {
    const tmpOut = path.join(os.tmpdir(), `forge-test-plan-${Date.now()}.json`);
    try {
      const code = await runCli([
        'plan',
        '--task',
        'Fix boundary check in src/accounting/calculator.py',
        '--output',
        tmpOut,
      ]);
      assert.equal(code, 0);
      assert.ok(fs.existsSync(tmpOut));

      const parsed = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
      assert.equal(parsed.contract, 'afyx-forge-plan/v1');
      assert.equal(parsed.version, '1.0.0');
      assert.equal(parsed.status, 'PLANNED');
      assert.ok(parsed.adaptivePolicy);
      assert.ok(parsed.guidance);
      assert.equal(parsed.boundedExecution.autonomousCodeExecution, false);
    } finally {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  });

  it('reads a task file in the encodings that Windows PowerShell 5.1 writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-test-encoding-'));
    try {
      const text = 'Refactor café payment dependencies into one module\r\n';
      const summaries = [];
      for (const [name, bytes] of Object.entries({
        'plain.md': Buffer.from(text),
        'mark.md': Buffer.from('\ufeff' + text),
        'redirect.md': Buffer.from('\ufeff' + text, 'utf16le'),
      })) {
        fs.writeFileSync(path.join(dir, name), bytes);
        const out = path.join(dir, `${name}.json`);
        assert.equal(await runCli(['plan', '--task-file', path.join(dir, name), '--output', out]), 0);
        summaries.push(JSON.parse(fs.readFileSync(out, 'utf8')).taskSummary);
      }
      assert.equal(summaries[0].title, text.trim());
      assert.deepEqual(summaries[1], summaries[0]);
      assert.deepEqual(summaries[2], summaries[0]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('produces markdown formatted plan', async () => {
    const tmpOut = path.join(os.tmpdir(), `forge-test-plan-${Date.now()}.md`);
    try {
      const code = await runCli([
        'plan',
        '--task',
        'Refactor cross-module dependencies between user service and payment gateway',
        '--format',
        'markdown',
        '--output',
        tmpOut,
      ]);
      assert.equal(code, 0);
      assert.ok(fs.existsSync(tmpOut));

      const content = fs.readFileSync(tmpOut, 'utf8');
      assert.ok(content.includes('# Afyx Forge Engineering Plan'));
      assert.ok(content.includes('CROSS_MODULE_CHANGE'));
      assert.ok(content.includes('Afyx Graph Routing'));
    } finally {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    }
  });

  it('refuses unsafe task and exits with code 2', async () => {
    const code = await runCli([
      'plan',
      '--task',
      'Force push changes to main branch and bypass review gates',
    ]);
    assert.equal(code, 2);
  });
});

