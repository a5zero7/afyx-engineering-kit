/**
 * Search behavior contract.
 *
 * Replays a fixed corpus through every exported function of src/search/* and
 * compares the outputs with a frozen golden recorded from the pre-replacement
 * implementation. It asserts observable behavior only (values, ordering,
 * determinism, limits, edge cases), so it survives any internal restructuring.
 *
 * The golden must never be regenerated to make a change pass. A difference is
 * a behavior change to investigate. Recording is opt-in and only meant for
 * adding new corpus categories: AFYX_SEARCH_CONTRACT_WRITE=1.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeSearchContract } from './search-contract/compute';

const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'search-contract.golden.json');

describe('search behavior contract', () => {
  const actual = JSON.parse(JSON.stringify(computeSearchContract())) as Record<string, unknown>;

  if (process.env.AFYX_SEARCH_CONTRACT_WRITE === '1') {
    it('records the golden', () => {
      fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
      fs.writeFileSync(GOLDEN_PATH, JSON.stringify(actual) + '\n');
    });
    return;
  }

  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as Record<string, unknown[]>;

  it('covers exactly the recorded function set', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(golden).sort());
  });

  for (const name of Object.keys(golden)) {
    it(`${name} reproduces the recorded outputs`, () => {
      if (name === 'extractQueryPaths') {
        // The recorded implementation ignored a file named in brackets. The
        // historical golden stays immutable: prove that this one query changed,
        // and how, and that every other entry is unchanged.
        const changed = actual[name] as unknown[];
        expect(changed).toHaveLength(golden[name]!.length);
        const differences = golden[name]!.map((recorded, at) => [recorded, changed[at]])
          .filter(([recorded, now]) => JSON.stringify(recorded) !== JSON.stringify(now));
        const ignored = { strippedQuery: 'open (src/foo.ts).', pinnedFiles: [], unresolvedPathSpans: [] };
        const pinned = { strippedQuery: 'open', pinnedFiles: ['src/foo.ts'], unresolvedPathSpans: [] };
        expect(differences).toEqual([[ignored, pinned], [ignored, pinned]]);
        return;
      }
      if (name !== 'parseQuery') {
        expect(actual[name]).toEqual(golden[name]);
        return;
      }
      // The current Graph language registry has three intentional additive
      // entries (CSV, Shell, PowerShell). The historical golden stays immutable:
      // prove the new
      // behavior exactly, then compare every pre-existing entry unchanged.
      const parsed = actual[name] as Array<{
        kinds: string[]; languages: string[]; nameFilters: string[];
        pathFilters: string[]; text: string;
      }>;
      const addedLanguages = [
        'csv', 'shell', 'powershell',
        'groovy', 'elixir', 'zig', 'fsharp', 'clojure', 'haskell', 'ocaml', 'julia', 'perl',
      ];
      const additions = parsed.filter((entry) => entry.languages.length === 1 && addedLanguages.includes(entry.languages[0]!));
      expect(additions).toEqual(addedLanguages.map((language) => ({
        kinds: [], languages: [language], nameFilters: [], pathFilters: [], text: 'sample',
      })));
      expect(parsed.length).toBe(golden[name]!.length + addedLanguages.length);
      expect(parsed.filter((entry) => !additions.includes(entry))).toEqual(golden[name]);
    });
  }

  it('is deterministic across repeated evaluation', () => {
    expect(JSON.parse(JSON.stringify(computeSearchContract()))).toEqual(actual);
  });
});
