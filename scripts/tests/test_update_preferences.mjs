import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { preferences, binding, legacyAdvice, forget } from '../afyx-update-preferences.mjs';

const currentVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

test('Receipt update terikat ke instalasi dan pilihan komponen', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-update-'));
  const file = join(root, 'install-receipt.json');
  const read = () => preferences(root, root);
  const write = r => writeFileSync(file, JSON.stringify(r), {mode:0o600});
  const catalog = JSON.parse(readFileSync(new URL('../components.json',import.meta.url)));
  try {
    assert.throws(read);
    writeFileSync(file, '{', { mode:0o600 });
    assert.throws(read);
    for (const providers of [[],['claude'],['codex','antigravity'],['claude-desktop']]) {
      for (const preset of ['minimal','recommended','full','custom']) {
        const providerScope = providers[0] === 'claude' ? 'workspace' : 'global';
        const customComponents = preset === 'custom' ? ['afyx-context','afyx-forge'] : [];
        const effectiveComponents = catalog.components.filter(c => preset === 'custom'
          ? customComponents.includes(c.id) : c.presets.split(';').includes(preset) &&
            (!c.providers || providers[0] !== 'claude-desktop')).map(c => c.id);
        const receipt = {schema:1,contract:'AfyxInstallReceipt/v1',owner:'afyx',kitVersion:'1.8.0',
          providerScope,providers,preset,customComponents,effectiveComponents,components:effectiveComponents.map(id=>({id})),
          issuedAt:new Date().toISOString(),installBinding:binding(root,providerScope,root),
          skipProviderConfiguration:true,skipGraphMcp:true,portableWorkspace:false,skipGraphPathUpdate:true};
        write(receipt);
        write({ ...receipt, kitVersion: currentVersion });
        assert.deepEqual(read(),[providers.join(','),preset,providerScope,customComponents.join(';'),true,true,false,true]);
        write(receipt);
        assert.deepEqual(read(),[providers.join(','),preset,providerScope,customComponents.join(';'),true,true,false,true]);
        if (providerScope === 'workspace') assert.throws(()=>preferences(root,tmpdir()));
        for (const change of [{schema:2},{owner:'other'},{contract:null},{kitVersion:'3.0.0'},
          {installBinding:undefined},{providerScope:null},{providers:['x']},{effectiveComponents:[]},
          {skipGraphMcp:'false'},{providers:[],skipProviderConfiguration:false},{customComponents:['unknown']},{preset:''}]) {
          write({...receipt,...change});
          assert.throws(read);
        }
      }
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('Receipt rilis lama mendapat satu perintah pasti, dan uninstall penuh menghapus receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-legacy-'));
  const file = join(root, 'install-receipt.json');
  const write = r => writeFileSync(file, JSON.stringify(r), { mode: 0o600 });
  const old = { schema: 1, contract: 'AfyxInstallReceipt/v1', owner: 'afyx', kitVersion: '1.8.0', preset: 'recommended',
    effectiveComponents: ['afyx-graph'], customComponents: [], providers: ['codex', 'claude'], issuedAt: new Date().toISOString(), components: [{}] };
  try {
    assert.equal(legacyAdvice(root), null);
    write(old);
    assert.throws(() => preferences(root, root), 'receipt lama tetap ditolak');
    assert.ok(legacyAdvice(root).includes(`npx afyx-engineering-kit@${currentVersion} install --preset recommended --provider codex,claude (`));
    write({ ...old, preset: 'custom', customComponents: ['efficient-coding'], providers: [] });
    assert.match(legacyAdvice(root), /install --preset custom --skip-provider-configuration --custom-component afyx-efficient-coding \(/);
    // Nothing unknown from the file reaches a command the user is told to run.
    for (const change of [{ providers: ['codex; whoami'] }, { preset: 'x && y' }, { kitVersion: '1.8.0 && z' }, { owner: 'other' },
      { installBinding: 'x' }, { preset: 'custom', customComponents: ['$(id)'] }]) {
      write({ ...old, ...change });
      assert.equal(legacyAdvice(root), null);
    }
    write({ ...old, owner: 'other' });
    assert.equal(forget(root), false);
    assert.ok(existsSync(file), 'berkas pihak lain dipertahankan');
    write(old);
    assert.equal(forget(root), true);
    assert.equal(existsSync(file), false);
    assert.equal(forget(root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('F1: urutan preferensi receipt sama untuk CLI, install.sh, dan install.ps1 (AFYX-424)', () => {
  const root = mkdtempSync(join(tmpdir(), 'afyx-f1-'));
  try {
    const receipt = { schema: 1, contract: 'AfyxInstallReceipt/v1', owner: 'afyx', kitVersion: currentVersion,
      providerScope: 'workspace', providers: ['claude'], preset: 'custom', customComponents: ['afyx-context', 'afyx-forge'],
      effectiveComponents: ['afyx-context', 'afyx-forge'], components: [{ id: 'afyx-context' }, { id: 'afyx-forge' }],
      issuedAt: new Date().toISOString(), installBinding: binding(root, 'workspace', root),
      skipProviderConfiguration: false, skipGraphMcp: true, portableWorkspace: true, skipGraphPathUpdate: false };
    writeFileSync(join(root, 'install-receipt.json'), JSON.stringify(receipt), { mode: 0o600 });
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../afyx-update-preferences.mjs', import.meta.url)), 'read', root, root],
      { encoding: 'utf8', timeout: 30000 });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout.trim(), 'claude|custom|workspace|afyx-context;afyx-forge|false|true|true|false');
    // Both installers read the same eight fields in the same order.
    const sh = readFileSync(new URL('../../install.sh', import.meta.url), 'utf8');
    assert.ok(sh.includes(`IFS='|' read -r saved_providers saved_preset saved_scope saved_custom saved_skip saved_graph saved_portable saved_path <<< "$saved"`));
    assert.ok(sh.includes('"skipGraphPathUpdate": ${saved_path:-false}'), 'install.sh must carry the Windows-only flag forward');
    const ps = readFileSync(new URL('../../install.ps1', import.meta.url), 'utf8');
    for (const line of ["$Provider = $preferences[0] -split ','", '$ProviderScope = $preferences[2]', '$Preset = $preferences[1]',
      "$CustomComponent = $preferences[3] -split ';'", "if ($preferences[4] -eq 'true') { $SkipProviderConfiguration = $true }",
      "if ($preferences[5] -eq 'true') { $SkipGraphMcp = $true }", "if ($preferences[6] -eq 'true') { $PortableWorkspace = $true }",
      "if ($preferences[7] -eq 'true') { $SkipGraphPathUpdate = $true }"]) {
      assert.ok(ps.includes(line), `install.ps1 lost: ${line}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
