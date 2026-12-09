import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(join(repositoryRoot, '.github/workflows/npm-provenance-release.yml'), 'utf8');
const ci = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
const packageSmoke = readFileSync(join(repositoryRoot, 'scripts/tests/test_npm_package_smoke.mjs'), 'utf8');

test('release workflow regression is wired into dev CI and tag staging', () => {
  const invocation = 'node --test .github/tests/test_npm_provenance_release_workflow.mjs';
  assert.ok(ci.includes(invocation));
  assert.ok(workflow.includes(invocation));
});

test('publish is gated by exact staged artifact acceptance without publish credentials', () => {
  const accept = workflow.split('  accept:\n')[1]?.split('  publish:\n')[0] ?? '';
  const acceptWindows = workflow.split('  accept-windows:\n')[1]?.split('  publish:\n')[0] ?? '';
  const publish = workflow.split('  publish:\n')[1] ?? '';
  assert.ok(accept.startsWith('    needs: stage\n'));
  assert.ok(accept.includes('name: afyx-npm-release-candidate'));
  assert.ok(accept.includes('AFYX_NPM_RELEASE_TARBALL="$candidate" node --test scripts/tests/test_npm_package_smoke.mjs'));
  assert.ok(accept.includes('python3 scripts/tests/run_installer_acceptance.py --output "$RUNNER_TEMP/afyx-ui-tui-acceptance" --tarball "$candidate" --npx-cli "$(command -v npx)" --cases custom-ui'));
  assert.ok(packageSmoke.includes('without provider projections'));
  assert.ok(packageSmoke.includes('integrates fixture providers through repair and uninstall'));
  assert.ok(packageSmoke.includes('codex,antigravity,claude,claude-desktop'));
  assert.ok(accept.includes('verify_npm_acceptance_artifact.mjs "$candidate" "$receipt"'));
  assert.ok(acceptWindows.startsWith('    needs: stage\n'));
  assert.ok(acceptWindows.includes('runs-on: windows-latest'));
  assert.ok(acceptWindows.includes('AFYX_NPM_RELEASE_TARBALL=$candidate'));
  assert.ok(acceptWindows.includes('verify_npm_acceptance_artifact.mjs $candidate $receipt'));
  assert.ok(acceptWindows.includes('node --test --test-concurrency=1 scripts/tests/test_npm_package_smoke.mjs'));
  assert.ok(acceptWindows.includes('--tarball "$env:AFYX_NPM_RELEASE_TARBALL" --npx-cli "$npxCli" --cases custom-ui'));
  assert.ok(accept.includes('npm install --offline --ignore-scripts'));
  assert.ok(!accept.includes('NPM_TOKEN'));
  assert.ok(!accept.includes('id-token: write'));
  assert.ok(publish.startsWith('    needs: [accept, accept-windows]\n'));
});

test('pre-tag workflow gates Linux and Windows on the downloaded candidate without publish permissions', () => {
  const installer = readFileSync(join(repositoryRoot, '.github/workflows/installer-ux.yml'), 'utf8');
  const [candidate, native] = installer.split('  native:\n');
  assert.match(candidate, /stage-npm-release\.mjs.*stage-receipt\.json/);
  assert.match(candidate, /installer-npm-candidate[\s\S]*installer-package\/\*\.tgz[\s\S]*installer-package\/stage-receipt\.json/);
  assert.ok(native.startsWith('    needs: candidate\n'));
  assert.match(native, /actions\/download-artifact@[\s\S]*name: installer-npm-candidate/);
  assert.match(native, /if: matrix\.os == 'ubuntu-latest' \|\| matrix\.backend == 'pwsh'/);
  assert.match(native, /verify_npm_acceptance_artifact\.mjs "\$candidate" .*stage-receipt\.json/);
  assert.match(native, /AFYX_NPM_RELEASE_TARBALL="\$candidate" node --test --test-concurrency=1 scripts\/tests\/test_npm_package_smoke\.mjs/);
  // The Windows package smoke must run under native PowerShell like release accept-windows,
  // so the runner's 8.3 TEMP spelling is exercised before any tag exists.
  const nativeWindows = native.split('under native PowerShell\n')[1]?.split('      - name:')[0] ?? '';
  assert.match(nativeWindows, /^        if: matrix\.backend == 'pwsh'\n        shell: pwsh\n/);
  assert.ok(nativeWindows.includes('verify_npm_acceptance_artifact.mjs $candidate $receipt'));
  assert.ok(nativeWindows.includes('$env:AFYX_NPM_RELEASE_TARBALL = $candidate'));
  assert.ok(nativeWindows.includes('node --test --test-concurrency=1 scripts/tests/test_npm_package_smoke.mjs'));
  assert.match(native, /run_installer_acceptance\.py .*--tarball "\$candidate".*--cases .*custom-ui/);
  assert.match(installer, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(installer, /id-token: write|NPM_TOKEN|npm publish/);
});

test('publish consumes a verified regular local tarball and keeps provenance', () => {
  const publish = workflow.split('  publish:\n')[1] ?? '';
  assert.ok(publish.includes('package="./afyx-npm-release/afyx-engineering-kit-$version.tgz"'));
  assert.ok(!publish.includes('package="afyx-npm-release/afyx-engineering-kit-$version.tgz"'));
  assert.ok(publish.includes('test -f "$package"'));
  assert.ok(publish.includes('test ! -L "$package"'));
  assert.ok(publish.includes('realpath -e -- "$package"'));
  assert.ok(publish.includes('sha256sum --check --strict'));
  assert.ok(publish.includes('sha512sum --check --strict'));
  assert.ok(publish.includes('package/.afyx-source-revision'));
  assert.ok(publish.includes('npm publish "$package" --provenance --access public'));
  assert.ok(packageSmoke.includes('process.env.AFYX_NPM_RELEASE_TARBALL'));
});

test('npm resolves a synthetic explicit local tarball package spec offline', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-npm-local-spec-'));
  try {
    const packageDirectory = join(root, 'package');
    const installDirectory = join(root, 'install');
    mkdirSync(packageDirectory, { recursive: true });
    mkdirSync(installDirectory, { recursive: true });
    const packageName = 'afyx-local-package-spec-fixture';
    writeFileSync(join(packageDirectory, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0', main: 'index.js' }));
    writeFileSync(join(packageDirectory, 'index.js'), 'module.exports = "fixture";\n');
    writeFileSync(join(installDirectory, 'package.json'), JSON.stringify({ name: 'afyx-local-package-spec-target', private: true }));
    const npmCli = process.platform === 'win32'
      ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    assert.ok(existsSync(npmCli), 'npm CLI must be available on the runner');
    const npmrc = join(root, 'empty.npmrc');
    writeFileSync(npmrc, '');
    const isolatedHome = join(root, 'home');
    const isolatedCache = join(root, 'cache');
    const env = {
      ...process.env,
      HOME: isolatedHome,
      USERPROFILE: isolatedHome,
      APPDATA: isolatedHome,
      LOCALAPPDATA: isolatedHome,
      XDG_CONFIG_HOME: isolatedHome,
      XDG_CACHE_HOME: isolatedCache,
      NPM_CONFIG_USERCONFIG: npmrc,
      NPM_CONFIG_CACHE: isolatedCache,
      NPM_CONFIG_AUDIT: 'false',
      NPM_CONFIG_FUND: 'false'
    };
    execFileSync(process.execPath, [npmCli, 'pack', '--silent'], { cwd: packageDirectory, env, encoding: 'utf8' });
    const tarball = packageName + '-1.0.0.tgz';
    assert.ok(existsSync(join(packageDirectory, tarball)), 'synthetic tarball must be created');
    execFileSync(process.execPath, [npmCli, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', '--prefix', installDirectory, './' + tarball], { cwd: packageDirectory, env, encoding: 'utf8' });
    const installedPackage = JSON.parse(readFileSync(join(installDirectory, 'node_modules', packageName, 'package.json'), 'utf8'));
    assert.equal(installedPackage.name, packageName);
    assert.equal(installedPackage.version, '1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
