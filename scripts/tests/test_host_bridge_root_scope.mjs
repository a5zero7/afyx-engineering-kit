// Copyright (c) 2026 Afyx
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import test from 'node:test';

import { resolveMcpProjectRoot } from '../afyx-host-bridge.mjs';

test('host bridge refuses unscoped client and environment roots, not only cwd', (t) => {
  const project = mkdtempSync(join(realpathSync.native(tmpdir()), 'afyx-root-scope-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const driveRoot = parse(homedir()).root;
  const unscoped = [homedir(), driveRoot, dirname(homedir()), tmpdir()];

  for (const root of unscoped) {
    assert.throws(() => resolveMcpProjectRoot({ clientRoot: root, cwd: driveRoot }), /PROJECT_CONTEXT_REQUIRED/, `client root ${root}`);
    assert.throws(() => resolveMcpProjectRoot({ envProjectRoot: root, cwd: driveRoot }), /PROJECT_CONTEXT_REQUIRED/, `env root ${root}`);
    // An unscoped client root falls through to the next scoped candidate.
    assert.equal(resolveMcpProjectRoot({ clientRoot: root, cwd: project }), project, `fallback after ${root}`);
  }

  assert.equal(resolveMcpProjectRoot({ clientRoot: project, cwd: driveRoot }), project);
  assert.equal(resolveMcpProjectRoot({ envProjectRoot: project, cwd: driveRoot }), project);
  // An explicitly pinned root is an operator decision and stays authoritative.
  assert.equal(resolveMcpProjectRoot({ pinnedProjectRoot: project }), project);
});
