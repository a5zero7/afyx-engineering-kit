import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, posix } from 'node:path';

const [candidate, receiptPath] = process.argv.slice(2);
assert.ok(candidate && isAbsolute(candidate) && receiptPath && isAbsolute(receiptPath),
  'Usage: verify_npm_acceptance_artifact.mjs ABSOLUTE_TARBALL ABSOLUTE_RECEIPT');

const revision = process.env.GITHUB_SHA;
assert.match(revision ?? '', /^[a-f0-9]{40}$/, 'Expected commit SHA is missing or invalid');
const project = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
assert.equal(basename(candidate), 'afyx-engineering-kit-' + project.version + '.tgz');
assert.ok(lstatSync(candidate).isFile(), 'Candidate must be a regular tarball');
assert.ok(lstatSync(receiptPath).isFile(), 'Receipt must be a regular file');

const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
assert.equal(receipt.dryRun, false, 'Receipt must come from real staging');
assert.equal(receipt.revision, revision, 'Receipt commit mismatch');
assert.equal(receipt.version, project.version, 'Receipt version mismatch');
const bytes = readFileSync(candidate);
for (const algorithm of ['sha256', 'sha512']) {
  assert.equal(createHash(algorithm).update(bytes).digest('hex'), receipt[algorithm],
    'Candidate ' + algorithm + ' mismatch');
}
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
const readMember = path => execFileSync(tar, ['-xOzf', candidate, path], {
  encoding: 'utf8',
  timeout: 30_000,
});
assert.equal(readMember('package/.afyx-source-revision').trim(), revision, 'Packaged commit mismatch');
const packed = JSON.parse(readMember('package/package.json'));
assert.equal(packed.name, project.name);
assert.equal(packed.version, project.version);
assert.deepEqual(packed.files, project.files, 'Packed allowlist differs from the reviewed source');

const inventory = execFileSync(tar, ['-tzf', candidate], { encoding: 'utf8', timeout: 30_000 })
  .split(/\r?\n/).filter(path => path && !path.endsWith('/'));
function matches(pattern, file) {
  if (pattern.endsWith('/**')) return file.startsWith(pattern.slice(0, -2));
  return pattern.endsWith('/') ? file.startsWith(pattern) : posix.matchesGlob(file, pattern);
}
const includes = project.files.filter(pattern => !pattern.startsWith('!'));
const excludes = project.files.filter(pattern => pattern.startsWith('!')).map(pattern => pattern.slice(1));
// npm also retains the nested Graph package's legal and readme files.
const npmRequired = new Set(['package.json', 'afyx-graph/engine/LICENSE', 'afyx-graph/engine/README.md']);
assert.equal(inventory.length, receipt.fileCount, 'Staged inventory size mismatch');
assert.equal(new Set(inventory).size, inventory.length, 'Duplicate paths in staged inventory');
const files = inventory.map(path => {
  assert.ok(path.startsWith('package/'), 'Invalid npm package member: ' + path);
  const file = path.slice('package/'.length);
  assert.ok(file && !file.includes('\\') && file.split('/').every(part => part && part !== '.' && part !== '..'),
    'Unsafe npm package member: ' + path);
  assert.ok((npmRequired.has(file) || includes.some(pattern => matches(pattern, file)))
    && !excludes.some(pattern => matches(pattern, file)), 'Unexpected npm package member: ' + path);
  return file;
});
for (const pattern of includes) {
  assert.ok(files.some(file => matches(pattern, file)), 'Missing npm package inclusion: ' + pattern);
}
console.log(JSON.stringify({ revision, version: packed.version, fileCount: files.length, sha256: receipt.sha256, sha512: receipt.sha512 }));
