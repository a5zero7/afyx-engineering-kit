import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preferences, binding } from '../afyx-update-preferences.mjs';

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
        for (const change of [{schema:2},{owner:'other'},{contract:null},{kitVersion:'2.0.0'},
          {installBinding:undefined},{providerScope:null},{providers:['x']},{effectiveComponents:[]},
          {skipGraphMcp:'false'},{providers:[],skipProviderConfiguration:false},{customComponents:['unknown']},{preset:''}]) {
          write({...receipt,...change});
          assert.throws(read);
        }
      }
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});
