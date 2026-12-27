import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from './afyx-document-archive.mjs';

const kitRoot = fileURLToPath(new URL('..', import.meta.url));
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FILES = 512;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function regular(path) {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('Unsafe Claude Desktop archive file');
  return entry;
}

export function buildSkillZip(skillRoot, id) {
  if (!/^[a-z0-9-]{1,80}$/.test(id)) throw new Error('Invalid skill archive id');
  const files = [];
  let total = 0;
  function visit(dir, prefix) {
    if (!lstatSync(dir).isDirectory()) throw new Error('Skill archive directory must be owned and regular');
    for (const name of readdirSync(dir).sort()) {
      if (name === '.afyx-install.json') continue;
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) throw new Error('Unsafe skill archive member');
      const source = join(dir, name), entry = prefix + '/' + name;
      if (lstatSync(source).isDirectory()) visit(source, entry);
      else {
        const len = regular(source).size;
        total += len;
        if (total > MAX_BYTES || files.length >= MAX_FILES) throw new Error('Skill archive exceeds limits');
        files.push({ name: Buffer.from(entry), bytes: readFileSync(source) });
      }
    }
  }
  visit(skillRoot, id);
  if (!files.some(file => String(file.name) === id + '/SKILL.md')) throw new Error('Skill archive requires SKILL.md');
  const local = [], central = [];
  let offset = 0, centralSize = 0;
  for (const { name, bytes } of files) {
    const checksum = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(33, 14);
    entry.writeUInt32LE(checksum, 16); entry.writeUInt32LE(bytes.length, 20); entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(header, name, bytes);
    central.push(entry, name);
    offset += header.length + name.length + bytes.length;
    centralSize += entry.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

export function reconcileDesktopSkills({ installRoot, operation, ids, sourceRoot = join(kitRoot, 'skills') }) {
  if (!installRoot || !isAbsolute(installRoot)) throw new Error('Install root must be absolute');
  if (!['apply', 'verify', 'uninstall'].includes(operation)) throw new Error('Unknown Claude Desktop archive operation');
  const base = resolve(installRoot);
  const target = join(base, 'desktop-skills');
  for (const path of [base, target]) if (existsSync(path) && !lstatSync(path).isDirectory()) throw new Error('Unsafe Claude Desktop archive directory');
  const receipt = join(target, '.afyx-desktop-skills.json');
  let previous = { schema: 1, entries: {} };
  if (existsSync(receipt)) {
    if (regular(receipt).size > 65536) throw new Error('Oversized Claude Desktop archive receipt');
    previous = JSON.parse(readFileSync(receipt, 'utf8'));
  }
  if (previous.schema !== 1 || !previous.entries || Array.isArray(previous.entries) ||
      Object.entries(previous.entries).some(([id, sha]) => !/^[a-z0-9-]{1,80}$/.test(id) || !/^[a-f0-9]{64}$/.test(sha))) {
    throw new Error('Invalid Claude Desktop archive receipt');
  }
  const selected = [...new Set(ids?.length ? ids : Object.keys(previous.entries))];
  const plan = selected.map(id => {
    if (!/^[a-z0-9-]{1,80}$/.test(id) || id === '__proto__') throw new Error('Invalid skill id');
    const archive = join(target, id + '.zip');
    const present = existsSync(archive);
    if (present && (regular(archive).size > MAX_BYTES * 2 || digest(readFileSync(archive)) !== previous.entries[id])) {
      throw new Error('Preserved unowned or modified Claude Desktop archive: ' + id);
    }
    const next = operation === 'apply' ? buildSkillZip(join(sourceRoot, id), id) : null;
    if (operation === 'verify') {
      if (!present) throw new Error('Missing Claude Desktop skill archive: ' + id);
      // Rebuild from the kit's skill source: an archive left from an older kit is stale.
      if (existsSync(join(sourceRoot, id)) && digest(buildSkillZip(join(sourceRoot, id), id)) !== previous.entries[id]) {
        throw new Error('Stale Claude Desktop skill archive (re-run install to refresh): ' + id);
      }
    }
    return { id, archive, present, next };
  });
  if (operation === 'verify' && !plan.length) {
    throw new Error('No Claude Desktop skill archives are recorded; run install with the claude-desktop provider');
  }
  if (operation === 'verify' || !plan.length) return { count: plan.length, path: target };
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const atomic = (path, bytes) => {
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, path);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
  };
  const entries = { ...previous.entries };
  for (const item of plan) {
    if (item.next) {
      const nextDigest = digest(item.next);
      if (!item.present || entries[item.id] !== nextDigest) atomic(item.archive, item.next);
      entries[item.id] = nextDigest;
    } else {
      if (item.present) unlinkSync(item.archive);
      delete entries[item.id];
    }
  }
  if (JSON.stringify(previous.entries) !== JSON.stringify(entries)) {
    atomic(receipt, JSON.stringify({ schema: 1, entries }, null, 2) + '\n');
  }
  return { count: plan.length, path: target };
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  try {
    const [operation, installRoot, ...ids] = process.argv.slice(2);
    const result = reconcileDesktopSkills({ installRoot, operation, ids });
    console.log(JSON.stringify(result));
    if (operation === 'apply' && result.count) {
      console.log('Claude Desktop reads skills from uploads, not from disk. Upload each ZIP from ' + result.path
        + ' in Claude Desktop under Settings → Capabilities → Skills.');
    }
  } catch (error) {
    console.error('Claude Desktop skills: ' + error.message);
    process.exitCode = 2;
  }
}
