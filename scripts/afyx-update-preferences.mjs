import { lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const catalog = JSON.parse(readFileSync(new URL('./components.json', import.meta.url)));
const aliases = new Map([['efficient-coding','afyx-efficient-coding'], ['odoo-engineering','afyx-odoo-engineering'],
  ['codex-usage-tracking','afyx-usage-intelligence']]);
const unique = values => Array.isArray(values) && new Set(values).size === values.length;
const flags = ['skipProviderConfiguration', 'skipGraphMcp', 'portableWorkspace', 'skipGraphPathUpdate'];
function requireValid(ok) {
  if (!ok) throw Error('Installation preferences could not be verified. Run install with explicit choices.');
}

export function binding(root, scope, workspace) {
  const canonical = p => process.platform === 'win32' ? realpathSync.native(p).toLowerCase() : realpathSync.native(p);
  return createHash('sha256').update(JSON.stringify([canonical(root), scope,
    scope === 'workspace' ? canonical(workspace) : null])).digest('hex');
}

export function preferences(root, workspace) {
  const file = join(root, 'install-receipt.json');
  const stat = lstatSync(file);
  requireValid(stat.isFile() && stat.size < 1048576 && !lstatSync(root).isSymbolicLink() &&
    (!process.getuid || (stat.uid === process.getuid() && !(stat.mode & 0o022))));
  const r = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const { providers, preset, providerScope, customComponents, effectiveComponents } = r;
  requireValid(r.schema === 1 && r.contract === 'AfyxInstallReceipt/v1' && r.owner === 'afyx' &&
    typeof r.kitVersion === 'string' && /^[12]\.\d+\.\d+(?:-dev\.[1-9]\d*)?$/.test(r.kitVersion) &&
    Array.isArray(r.components) && r.components.length && Number.isFinite(Date.parse(r.issuedAt)) &&
    ['workspace','global'].includes(providerScope) && r.installBinding === binding(root, providerScope, workspace) &&
    flags.every(key => typeof r[key] === 'boolean') &&
    unique(providers) && (providers.length || r.skipProviderConfiguration) &&
    providers.every(id => catalog.providers.some(p => p.provider === id)) &&
    !(providerScope === 'workspace' && providers.includes('claude-desktop')) &&
    catalog.supported_presets.split(';').includes(preset) && unique(customComponents) &&
    (preset === 'custom' || !customComponents.length) && unique(effectiveComponents));
  const custom = customComponents.map(id => aliases.get(id) ?? id);
  requireValid(unique(custom) && custom.every(id => catalog.components.some(c => c.id === id)));
  // Get-AfyxControlPlan memakai default katalog saat konfigurasi host dilewati.
  const applicability = providers.length ? providers : [catalog.default_provider];
  const desired = catalog.components.filter(c =>
    (preset === 'custom' ? custom.includes(c.id) : c.presets.split(';').includes(preset)) &&
    (!c.providers || c.providers.split(';').some(id => applicability.includes(id))));
  requireValid(desired.length === effectiveComponents.length && desired.every(c => effectiveComponents.includes(c.id)));
  return [providers.join(','), preset, providerScope, custom.join(';'), ...flags.map(key => r[key])];
}

// Receipts written before 2.0.0 (1.8.0 and earlier) hold no scope or configuration opt-outs. Guessing them could
// switch on something the user had turned off, so update stays closed and names the one command that moves on.
export function legacyAdvice(root) {
  try {
    const file = join(root, 'install-receipt.json');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size >= 1048576) return null;
    const r = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (r.contract !== 'AfyxInstallReceipt/v1' || r.owner !== 'afyx' || Object.hasOwn(r, 'installBinding') ||
      !/^1\.\d+\.\d+$/.test(r.kitVersion) || !catalog.supported_presets.split(';').includes(r.preset)) return null;
    const providers = Array.isArray(r.providers) ? r.providers : [];
    const custom = r.preset === 'custom' && Array.isArray(r.customComponents) ? r.customComponents.map(id => aliases.get(id) ?? id) : [];
    if (!providers.every(id => catalog.providers.some(p => p.provider === id)) ||
      !custom.every(id => catalog.components.some(c => c.id === id))) return null;
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const command = ['npx', `afyx-engineering-kit@${version}`, 'install', '--preset', r.preset,
      ...(providers.length ? ['--provider', providers.join(',')] : ['--skip-provider-configuration']),
      ...custom.flatMap(id => ['--custom-component', id])].join(' ');
    return `AFYX_RECEIPT_UNVERIFIED: this installation was made by version ${r.kitVersion}, whose receipt does not record the scope or the configuration you turned off. Nothing was changed. Run this once, then "update" works again: ${command} (add --provider-scope workspace or any --skip option you used before; add --dry-run to preview).`;
  } catch { return null; }
}

// A complete uninstall also drops the receipt, so a later update cannot reinstall from it.
export function forget(root) {
  const file = join(root, 'install-receipt.json');
  try {
    if (!lstatSync(file).isFile()) return false;
    const r = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (r.contract !== 'AfyxInstallReceipt/v1' || r.owner !== 'afyx') return false;
    unlinkSync(file);
    return true;
  } catch { return false; }
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  const [, , mode, root, workspace, scope] = process.argv;
  try {
    if (mode === 'forget') { if (forget(root)) console.log('Installation receipt: removed'); }
    else console.log(mode === 'binding' ? binding(root, scope, workspace) : preferences(root, workspace).join('|'));
  } catch (error) {
    console.error(error?.code === 'ENOENT'
      ? 'AFYX_RECEIPT_UNVERIFIED: no installation receipt was found, so there is nothing to update. Nothing was changed. Run "afyx-engineering-kit install" first.'
      : legacyAdvice(root) ?? 'AFYX_RECEIPT_UNVERIFIED: the installation receipt does not match this root and workspace. Nothing was changed. Check both paths, or run "afyx-engineering-kit install" with explicit choices.');
    process.exitCode = 2;
  }
}
