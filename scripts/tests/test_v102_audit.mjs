import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { auditContent } from '../afyx-security-auditor.mjs';
import { verifyReviewedProvenance } from '../verify-upstream-provenance.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { entries } = JSON.parse(readFileSync(new URL('../native-source-ownership.json', import.meta.url), 'utf8'));

test('pure-AFYX provenance passes and rejects any upstream classification or third-party notice', () => {
  verifyReviewedProvenance(root, entries);
  const entry = entries.find(item => item.path.endsWith('/ui-server/static.ts'));
  assert.equal(entry?.classification, 'AFYX_NATIVE_IMPLEMENTATION');
  assert.throws(() => verifyReviewedProvenance(root, [{ ...entry, classification: 'DERIVED_MIT_UPSTREAM' }]), /Disallowed upstream/);

  const tempDir = mkdtempSync(join(tmpdir(), 'afyx-pure-prov-'));
  try {
    writeFileSync(join(tempDir, 'THIRD_PARTY_NOTICES.md'), 'forbidden');
    assert.throws(() => verifyReviewedProvenance(tempDir, []), /Forbidden third-party notice/);
    rmSync(join(tempDir, 'THIRD_PARTY_NOTICES.md'));
    writeFileSync(join(tempDir, 'LICENSE'), 'Copyright (c) 2026 Elsewhere\n');
    assert.throws(() => verifyReviewedProvenance(tempDir, []), /Missing canonical Afyx copyright|Non-AFYX copyright/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('audit recognizes credential URLs, config literals, unsafe YAML, and dynamic SQL without exposing literals', () => {
  const cases = [
    ['config.yml', 'dsn: postgres://demo:fixture-data@db.invalid/demo', 'SEC-SECRET-01'],
    ['config.yml', 'dsn: mongodb+srv://demo:fixture-data@db.invalid/demo', 'SEC-SECRET-01'],
    ['config.yml', 'dsn: redis://:fixture-data@db.invalid', 'SEC-SECRET-01'],
    ['app.toml', 'token = "fixture-data"', 'SEC-SECRET-01'],
    ['infra.tf', 'password = "fixture-data"', 'SEC-SECRET-01'],
    ['loader.py', 'data = yaml.load(stream, Loader=yaml.Loader)', 'SEC-EVAL-01'],
    ['queries.py', 'query = f"SELECT name FROM demo WHERE id = {record_id}"', 'SEC-SQL-01'],
    ['queries.py', 'query = f"UPDATE demo SET active = 1 WHERE id = {record_id}"', 'SEC-SQL-01'],
    ['queries.py', 'query = f"INSERT INTO demo (id) VALUES ({record_id})"', 'SEC-SQL-01'],
    ['queries.js', 'query = "DELETE FROM demo WHERE id = " + recordId;', 'SEC-SQL-01'],
    ['queries.js', 'query = `SELECT name FROM demo WHERE id = ${recordId}`;', 'SEC-SQL-01'],
  ];
  for (const [path, content, rule] of cases) {
    const results = auditContent(content, path);
    assert.ok(results.some(result => result.ruleId === rule), rule + ' at ' + path);
    assert.ok(results.every(result => result.snippet === '[REDACTED: source line]'));
    assert.ok(!JSON.stringify(results).includes('fixture-data'));
  }
  for (const content of [
    'yaml.safe_load(stream)',
    'yaml.load(stream, Loader=yaml.SafeLoader)',
    'query = "SELECT name FROM demo WHERE id = ?"',
    'const msg = `Please select an option for ${user}`;',
    'const msg = `Failed to update ${filePath}`;',
    'const msg = `Cannot delete ${item.name}`;',
    'msg = f"Update {count} files"',
  ]) {
    assert.deepEqual(auditContent(content, 'fixture.py'), []);
  }
});

test('SEC-SQL-01 labeled corpus achieves full precision and recall across single-line, multiline, and syntax variations', () => {
  const positives = [
    ['p1.py', 'q = f"SELECT name FROM users WHERE id = {uid}"'],
    ['p2.py', 'q = f"SELECT * FROM users WHERE name = \'{name}\'"'],
    ['p3.py', 'q = f"SELECT {col} FROM users"'],
    ['p4.py', 'q = f"INSERT OR IGNORE INTO users (id) VALUES ({uid})"'],
    ['p5.py', 'q = f"UPDATE {table} SET active = 1"'],
    ['p6.py', 'q = f"UPDATE OR REPLACE users SET active = 1 WHERE id = {uid}"'],
    ['p7.py', 'q = "DELETE FROM users WHERE id = %s" % uid'],
    ['p8.py', 'q = "SELECT id FROM users WHERE name = {}".format(name)'],
    ['p9.js', 'const q = `SELECT ${col} FROM users WHERE id = ${uid}`;'],
    ['p10.js', 'const q = "WITH c AS (SELECT 1) SELECT * FROM c WHERE id = " + uid;'],
    ['p11.js', 'const q = "SELECT id FROM users " + "WHERE id = " + uid;'],
    ['p12.js', 'const q = `SELECT id\n  FROM users\n  WHERE id = ${uid}`;'],
    ['p13.py', 'q = f"""\nSELECT id\nFROM users\nWHERE id = {uid}\n"""'],
    ['p14.py', "q = f'''\nUPDATE users\nSET name = '{name}'\nWHERE id = 1\n'''"],
    ['p15.js', 'const q = "SELECT " + col + " FROM users WHERE id = " + uid;'],
    ['p16.js', 'const q = "UPDATE " + table + " SET active = 1";'],
    ['p17.py', 'q = "SELECT * " + "FROM users WHERE id = " + uid'],
    ['p18.py', "q = 'select ' + col + ' from users'"],
    ['p19.js', 'const q = "SELECT " + columns +'],
    ['p20.py', 'q = f"EXPLAIN SELECT id FROM users WHERE id = {uid}"'],
    ['p21.py', 'q = f" AND id IN (SELECT id FROM users WHERE name = {name})"'],
    ['p22.py', 'q = f"SELECT pg_sleep({seconds})"'],
  ];
  const negatives = [
    ['n1.py', 'q = "SELECT name FROM users WHERE id = ?"'],
    ['n2.py', 'cur.execute("SELECT name FROM users WHERE id = %s", (uid,))'],
    ['n3.js', 'const q = "SELECT id FROM users " + "WHERE active = 1";'],
    ['n4.js', 'const msg = `Please select one item from the list for ${user}`;'],
    ['n5.js', 'const msg = `Please select an option for ${user}`;'],
    ['n6.js', 'const msg = `Failed to update ${filePath}`;'],
    ['n7.js', 'const msg = `Cannot delete ${item.name}`;'],
    ['n8.py', 'msg = f"Insert {count} items into cart"'],
    ['n9.py', 'msg = f"Update {count} files from backup"'],
    ['n10.js', '// const q = `SELECT id FROM users WHERE id = ${uid}`;'],
    ['n11.js', 'const q = `SELECT id FROM users WHERE id = {uid}`;'],
    ['n13.js', 'const msg = "Select " + name + " to continue";'],
    ['n14.js', 'const msg = "Update " + count + " files";'],
    ['n15.js', 'const q = "SELECT * " + "FROM users";'],
    ['n12.js', 'const text = `\nPlease select one item\nfrom the list for ${user}\n`;'],
  ];

  let tp = 0, fn = 0, fp = 0, tn = 0;
  for (const [file, src] of positives) {
    const hit = auditContent(src, file).some((r) => r.ruleId === 'SEC-SQL-01');
    if (hit) tp++; else fn++;
  }
  for (const [file, src] of negatives) {
    const hit = auditContent(src, file).some((r) => r.ruleId === 'SEC-SQL-01');
    if (hit) fp++; else tn++;
  }
  const precision = tp / (tp + fp);
  const recall = tp / (tp + fn);
  assert.equal(tp, positives.length, `expected all ${positives.length} positives (fn=${fn})`);
  assert.equal(fp, 0, `expected 0 false positives (fp=${fp})`);
  assert.equal(precision, 1);
  assert.equal(recall, 1);
});
