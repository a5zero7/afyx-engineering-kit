import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (path) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n');
const registry = JSON.parse(read('scripts/components.json'));
const PRODUCT_METADATA = {
  'afyx-graph': 'afyx-graph/afyx-graph.json',
  'afyx-context': 'afyx-context/afyx-context.json',
  'afyx-forge': 'afyx-forge/afyx-forge.json',
  'afyx-usage-intelligence': 'tools/afyx-usage-intelligence/metadata.json',
};
const versionOf = (id) => PRODUCT_METADATA[id]
  ? JSON.parse(read(PRODUCT_METADATA[id])).product_version
  : read(`skills/${id}/SKILL.md`).match(/^\s+version: "([^"]+)"$/m)[1];

/** Rows of the one table whose header starts with `| Component |` and has a Version column. */
function versionRows(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^\| Component \|(?:.*\|)? Version \|/.test(line));
  assert.ok(start >= 0, 'component version table');
  const cells = (line) => line.split('|').slice(1, -1).map((cell) => cell.trim());
  const header = cells(lines[start]);
  assert.equal(cells(lines[start + 1]).length, header.length, 'delimiter row has as many columns as the header');
  const rows = [];
  for (let at = start + 2; lines[at]?.startsWith('|'); at += 1) {
    assert.equal(cells(lines[at]).length, header.length, lines[at]);
    rows.push(Object.fromEntries(cells(lines[at]).map((cell, index) => [header[index], cell])));
  }
  return rows;
}

for (const path of ['README.md', 'docs/COMPONENTS.md']) {
  test(`${path} states the version and presets of every registered component`, () => {
    const rows = versionRows(read(path));
    assert.equal(rows.length, registry.components.length);
    for (const { id, presets } of registry.components) {
      const row = rows.find((item) => item.Component.includes(`\`${id}\``));
      assert.ok(row, id);
      assert.equal(row.Version, `\`${versionOf(id)}\``, id);
      const listed = row.Presets === 'all' ? ['minimal', 'recommended', 'full'] : [...row.Presets.matchAll(/`([a-z]+)`/g)].map((match) => match[1]);
      assert.deepEqual(listed.sort(), presets.split(';').sort(), id);
    }
  });
}

test('the README counts presets as the registry does', () => {
  for (const preset of ['minimal', 'recommended', 'full']) {
    const count = registry.components.filter((item) => item.presets.split(';').includes(preset)).length;
    assert.match(read('README.md'), new RegExp(`^\\| \`${preset}\` \\| ${count} \\|`, 'm'));
  }
});
