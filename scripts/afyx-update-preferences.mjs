import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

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
    typeof r.kitVersion === 'string' && /^1\.\d+\.\d+(?:-dev\.[1-9]\d*)?$/.test(r.kitVersion) &&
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , mode, root, workspace, scope] = process.argv;
  try {
    console.log(mode === 'binding' ? binding(root, scope, workspace) : preferences(root, workspace).join('|'));
  } catch (error) {
    console.error(error?.code === 'ENOENT'
      ? 'AFYX_RECEIPT_UNVERIFIED: no installation receipt was found, so there is nothing to update. Nothing was changed. Run "afyx-engineering-kit install" first.'
      : 'AFYX_RECEIPT_UNVERIFIED: the installation receipt does not match this root and workspace. Nothing was changed. Check both paths, or run "afyx-engineering-kit install" with explicit choices.');
    process.exitCode = 2;
  }
}
