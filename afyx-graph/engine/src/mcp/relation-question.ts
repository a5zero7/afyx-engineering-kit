/**
 * Recognizes an explore query that asks one thing only: who depends on ONE
 * named symbol. The ranked, source-heavy explore answer is the wrong shape for
 * it: on a 1,656-file project it spent 25 KB and named about half of the direct
 * callers, where the caller list needs 1-3 KB and names all of them. Hosts that
 * defer tools often show the agent only `afyx_graph_explore`, so the question
 * arrives here instead of at `afyx_graph_callers`.
 *
 * Every doubt returns null, which keeps the full explore answer: more than one
 * symbol, a request for source or an explanation, or a question about what the
 * symbol itself uses.
 */

export interface RelationQuestion {
  symbol: string;
  depth: number;
}

const DEFAULT_REACH = 3;
const TOKEN = /[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*/g;
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5,
};

/** The answer needs source, a walk between symbols, or what the symbol itself uses. */
const OTHER_QUESTION =
  /\b(?:how|why|explain|source|implementation|trace|flow|between|callees?|bagaimana|mengapa|jelaskan|alur)\b/i;
/** `§` stands for the symbol. "what does § call", "called by §", "what affects §", "impact on §". */
const OUTGOING =
  /§\W+(?:\w+\W+){0,2}?(?:calls?|uses?|reach(?:es)?|depends?|invokes?|references?|needs?|imports?|memanggil|memakai|menggunakan)\b|\b(?:called|used|invoked|reached|dipanggil|dipakai) (?:by|oleh) §|\b(?:affects?|impacts|impact\b[^.?!§]* on|memengaruhi) §|§ (?:makes|performs)\b/i;
const INCOMING = new RegExp([
  String.raw`\b(?:callers?|call sites?|call levels?|blast radius|impact|impacted|affected|(?:what|which|anything)(?: \w+){0,2} breaks?)\b`,
  String.raw`\b(?:calls?|uses?|invokes?|references?|reach(?:es)?|depends? on|relies on|usages? of|calls to)\W+(?:\w+\W+){0,3}?(?:§|it\b|this\b|that\b)`,
  String.raw`§\W+(?:\w+\W+){0,2}?(?:used|called|invoked|referenced|dipanggil|dipakai|digunakan)\b`,
  String.raw`\b(?:used|called|invoked|referenced)\W+§`,
  String.raw`\b(?:every|all|each)\W+(?:direct\W+)?(?:calls?|usages?)\b`,
  String.raw`\b(?:pemanggil|dampak|terdampak|terpengaruh)\b`,
  String.raw`\b(?:memanggil|memakai|menggunakan|bergantung pada)\W+(?:\w+\W+){0,2}?§`,
].join('|'), 'i');
/** A plain word ("render") is taken as the symbol only right after one of these. */
const NAMED_BY_GRAMMAR = /\b(?:callers? of|calls to|(?:who|what) calls|usages? of|pemanggil(?: dari)?|(?:siapa|apa) (?:yang )?memanggil)\W+([A-Za-z_$][\w$]*)/i;
const REACHES_FURTHER =
  /\b(?:transitive(?:ly)?|indirect(?:ly)?|reach(?:es)?|blast radius|impact|impacted|affected|breaks?|dampak|terdampak|terpengaruh)\b/i;

const isCodeShaped = (token: string): boolean =>
  /[a-z][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]|^_|\.|::/.test(token);

function requestedDepth(query: string): number {
  const stated = /\b(\d+|one|two|three|four|five|satu|dua|tiga|empat|lima)[\s-]+(?:(?:call|caller)[\s-]+)?(?:levels?|hops?|tingkat)\b/i.exec(query);
  if (stated) return Number(stated[1]) || NUMBER_WORDS[stated[1]!.toLowerCase()]!;
  return REACHES_FURTHER.test(query) ? DEFAULT_REACH : 1;
}

/** The word of "open in src/image.py": a plain word next to the path of its file. */
export function wordBeforePath(rawQuery: string): string | null {
  return /([A-Za-z_$][\w$]*)`?\s+(?:in|from|di|pada|dari)\s+[`'"]?(?:[\w@.()[\]-]+[\\/])*[\w@.()[\]-]+\.\w+/i.exec(rawQuery)?.[1] ?? null;
}

/**
 * `query` has file paths already removed; `isSymbol` checks a token against the
 * index. `inFile` is a plain word that the named file is known to define.
 */
export function parseRelationQuestion(
  query: string,
  isSymbol: (token: string) => boolean,
  inFile: string | null = null,
): RelationQuestion | null {
  if (OTHER_QUESTION.test(query)) return null;
  const tokens = [...new Set(query.match(TOKEN) ?? [])];
  const quoted = new Set([...query.matchAll(/`([^`\s]+)`/g)].map((match) => match[1]!));
  let named = tokens.filter((token) => (quoted.has(token) || isCodeShaped(token)) && isSymbol(token));
  if (named.length === 0) {
    const word = inFile ?? NAMED_BY_GRAMMAR.exec(query)?.[1];
    if (word && isSymbol(word)) named = [word];
  }
  if (named.length !== 1) return null;
  const symbol = named[0]!;
  const shape = query.replace(TOKEN, (token) => token === symbol ? '§' : token).replaceAll('`', '');
  if (OUTGOING.test(shape) || !INCOMING.test(shape)) return null;
  return { symbol, depth: requestedDepth(query) };
}
