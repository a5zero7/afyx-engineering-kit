/**
 * Recognizes an explore query about who depends on ONE named symbol. The
 * ranked, source-heavy explore answer is the wrong shape for it: on a
 * 1,656-file project it spent 25 KB and named about half of the direct callers,
 * where the caller list needs 1-3 KB and names all of them. Hosts that defer
 * tools often show the agent only `afyx_graph_explore`, so the question arrives
 * here instead of at `afyx_graph_callers`.
 *
 * `only` separates "callers of X" from "callers of X that pass null". The list
 * is the whole answer to the first; the second needs the list and the source,
 * and so does a question that may be about something else. Null keeps the explore answer as it is: no single symbol, a request for source
 * or an explanation, or a question about what the symbol itself uses.
 */

export interface RelationQuestion {
  symbol: string;
  depth: number;
  /** Nothing but the callers of this symbol is asked. */
  only: boolean;
}

/** Levels for "what breaks if X changes", and for "transitively", which has no end. */
const IMPACT_REACH = 3;
const FULL_REACH = 5;
const TOKEN = /[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*/g;
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5,
};
const NUMBER = String.raw`(\d+|${Object.keys(NUMBER_WORDS).join('|')})`;

/**
 * Words that only shape a question about callers. Any other word is the symbol,
 * or asks for something that a list of callers does not show.
 */
const QUESTION_WORDS = new Set(`
  who what which where when how if is are was were be been being do does did can could would should will may might has have
  a an the this that these those it its there here i we me us my our please you he they them their
  all any every each other others another only just also still currently now already actually really then so both
  and or of to in on from at by for with within up through as via about before after besides over across throughout around plus
  anyone someone anybody somebody everyone nobody everything anything something everywhere anywhere somewhere else
  list lists find show name names give get gets got tell see check verify confirm identify enumerate locate return report
  need needs want wants know help make let look looking search
  many much number numbers count total complete completely full fully entire whole distinct unique exact exactly exhaustive
  place places part parts location locations position positions line lines file files path paths folder directory
  code codebase project repo repository workspace package packages module modules library app application system
  function functions method methods class classes component components hook hooks helper helpers utility util utils
  constructor routine type types interface service services symbol symbols test tests script scripts entry point points
  call calls called calling caller callers invoke invokes invoked invoking invocation invocations
  instantiate instantiates instantiated use uses used using usage usages reference references referenced referencing
  site sites expression expressions statement statements consumer consumers client clients
  reach reaches reached reaching lead leads leading depend depends dependent dependents depending rely relies relying
  impact impacts impacted affected blast radius break breaks broken analysis hierarchy relation relations relationship relationships
  change changes changed changing modify modifies modified modifying touch touching
  rename renamed renaming remove removed removing delete deleted deleting edit edited editing
  direct directly indirect indirectly transitive transitively recursive recursively incoming inbound upstream reverse
  ancestor ancestors downstream ripple effect effects consequence consequences eventually ultimately inside
  graph tree depth deep level levels hop hops end ends defined declared imported importing import imports resolving
  include including current uncommitted work python javascript typescript java rust php ruby
  siapa siapapun apa mana di yang dari ke oleh pada ada adalah ini itu semua semuanya setiap seluruh saja masih juga lagi
  saya kami kita mau ingin perlu tolong cek periksa lihat tahu nama baris nomor lokasi tempat jalur lengkap
  fungsi metode berkas modul kelas kode proyek repo repositori paket komponen
  memanggil dipanggil pemanggil panggilan memakai dipakai pemakai pakai menggunakan digunakan pengguna bergantung
  dampak dampaknya terdampak terpengaruh rusak perubahan mengubah diubah berubah jika kalau bila langsung tidak dan atau
  tingkat sampai hingga kedalaman berapa banyak sebutkan cari temukan tampilkan daftar daftarkan
  ${Object.keys(NUMBER_WORDS).join(' ')}
`.trim().split(/\s+/));

/** The answer needs source, a walk between symbols, or what the symbol itself uses. */
const OTHER_QUESTION =
  /\b(?:how(?! many\b)|why|explain|source|implementation|trace|flow|between|call paths?|callees?|bagaimana|mengapa|jelaskan|alur)\b/i;
/** `§` stands for the symbol. "what does § call", "called by §", "calls inside §", "what affects §", "impact on §". */
const OUTGOING = new RegExp([
  String.raw`§\W+(?:(?!who|what|which|that|siapa|yang)\w+\W+){0,2}?(?:calls?(?! (?:sites?|levels?|graph|tree|hierarchy)\b)|uses?|reach(?:es)?|depends?|invokes?|needs?|imports?|memanggil|memakai|menggunakan)\b`,
  String.raw`\b(?:what|which|that|does|do|everything|anything|functions|symbols)\b[^§]*§ references?\b`,
  String.raw`\b(?:called|used|invoked|reached|dipanggil|dipakai) (?:by|oleh) §`,
  String.raw`\b(?:inside|within|affects?|impacts|impact\b[^.?!§]* on|memengaruhi) §`,
  String.raw`§ (?:makes|performs)\b`,
].join('|'), 'i');
const INCOMING = new RegExp([
  String.raw`\b(?:callers?|call sites?|call levels?|invocations?|dependents?|ancestors|upstream of|blast radius|impact|impacted|affected|reverse call (?:graph|tree))\b`,
  String.raw`\b(?:effects?|consequences?) of (?:a |the )?(?:chang|modif|remov|renam|delet)\w+`,
  String.raw`\b(?:who|what|which|anything)(?: \w+){0,2} breaks?\b`,
  String.raw`\b(?:call(?:s|ing)?|us(?:es?|ing)|invok(?:es?|ing)|instantiates?|references?|reach(?:es|ing)?|leads? to|depends? on|rel(?:y|ies) on|usages?|calls to)\W+(?:\w+\W+){0,3}?(?:§|it\b|this\b|that\b)`,
  String.raw`§\W+(?:\w+\W+){0,2}?(?:used|called|invoked|instantiated|referenced|dipanggil|dipakai|digunakan)\b`,
  String.raw`§\W+(?:usages?|references)\b`,
  String.raw`§\W+(?:who|siapa(?: yang)?)\W+(?:calls?|uses?|memanggil|memakai|pakai)\b`,
  String.raw`\b(?:used|called|invoked|referenced)\W+§`,
  String.raw`\b(?:every|all|each)\W+(?:direct\W+)?(?:calls?|usages?)\b`,
  String.raw`\b(?:pemanggil|dampak(?:nya)?|terdampak|terpengaruh|rusak)\b`,
  String.raw`\b(?:memanggil|memakai|pakai|menggunakan|bergantung pada)\W+(?:\w+\W+){0,2}?§`,
].join('|'), 'i');
/** Ordinary question words that ask for the symbol itself: "what does § do", "used for", "show § and its callers". */
const ASKS_MORE = new RegExp([
  String.raw`\b(?:do|does) § do\b`,
  String.raw`\bwhat(?:'s| is) §\W*(?:$|and\b)`,
  String.raw`\b(?:used|called|invoked) (?:for|with|as)\b`,
  String.raw`\b(?:show|find|get|give|locate|tampilkan)(?: me)?(?: the)? §\W*(?:$|and\b|with\b|dan\b)`,
  String.raw`§ (?:code|kode)\b`,
  String.raw`\breturn (?:type|value)s?\b`,
].join('|'), 'i');

/** A plain word ("render") right after one of these is the symbol, whatever else is asked. */
const NAMED_BY_GRAMMAR = /\b(?:callers? of|calls to|(?:who|what) calls|usages? of|pemanggil(?: dari)?|(?:siapa|apa) (?:yang )?memanggil)\W+([A-Za-z_$][\w$]*)/i;
/** Else a plain word is a function for certain only in a question about calls: "what depends on logging" may mean the subject. */
const ABOUT_CALLS = /\bcall|\binvo[ck]|[pm]anggil/i;
/** "functions that open files", "which callers open a file": the word is a verb or an adjective. */
const NOT_A_NAME = /\b(?:that|which|who|can|functions|methods|files|modules|classes) §|§ (?:an?|the|all|any|every|each|files?|functions|methods|modules|classes)\b/i;
const SECOND_NAME = /([A-Za-z_$][\w$]*)\s*(?:[,&/]|\b(?:and|or|dan|atau)\b)\s*§|§\s*(?:[,&/]|\b(?:and|or|dan|atau)\b)\s*([A-Za-z_$][\w$]*)/i;

const REACHES_ALL = /\b(?:transitive(?:ly)?|indirect(?:ly)?|recursive(?:ly)?|ends? up|tidak langsung|tree|hierarchy|ancestors|eventually|ultimately|reverse call graph)\b/i;
const REACHES_FURTHER =
  /\b(?:reach(?:es|ing)?|leads? to|depends? on|dependents?|upstream|blast radius|impact|impacted|affected|breaks?|effects?|consequences?|dampak(?:nya)?|terdampak|terpengaruh|rusak|bergantung)\b/i;
/** "callers of X and callers of those callers" */
const SECOND_LEVEL = /\bcallers? of (?:\w+ )?callers?\b/i;
const STATED_REACH = new RegExp(
  String.raw`\b${NUMBER}[\s-]+(?:(?:call|caller)[\s-]+)?(?:levels?|hops?|deep|tingkat)\b|\b(?:depth|kedalaman)\W*(?:of\W+)?${NUMBER}\b`, 'i');

const isQuestionWord = (word: string): boolean => QUESTION_WORDS.has(word.toLowerCase());
const isCodeShaped = (token: string): boolean =>
  /[a-z][A-Z]|[A-Za-z0-9]_[A-Za-z0-9]|^_|\.|::/.test(token);

function requestedDepth(query: string): number {
  const stated = STATED_REACH.exec(query);
  const number = stated?.[1] ?? stated?.[2];
  if (number) return Number(number) || NUMBER_WORDS[number.toLowerCase()]!;
  if (REACHES_ALL.test(query)) return FULL_REACH;
  if (REACHES_FURTHER.test(query)) return IMPACT_REACH;
  return SECOND_LEVEL.test(query) ? 2 : 1;
}

/** The word of "open in src/image.py", "open (src/image.py)": a plain word next to the path of its file. */
export function wordBeforePath(rawQuery: string): string | null {
  return /([A-Za-z_$][\w$]*)(?:\(\))?`?\s+(?:(?:in|from|di|pada|dari)\s+)?[`'"]*(?:[\w@.()[\]-]+[\\/])*[\w@.()[\]-]+\.\w+/i.exec(rawQuery)?.[1] ?? null;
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
  const marked = new Set([...query.matchAll(/`([^`\s()]+)(?:\(\))?`|([A-Za-z_$][\w$]*)\(\)/g)].map((match) => match[1] ?? match[2]));
  const named = tokens.filter((token) => (marked.has(token) || isCodeShaped(token)) && isSymbol(token));
  const plain = named.length === 0;
  let certain = true;
  if (plain) {
    let word = [inFile, NAMED_BY_GRAMMAR.exec(query)?.[1]].find((candidate) => candidate && isSymbol(candidate));
    if (!word) {
      const others = tokens.filter((token) => !isQuestionWord(token));
      if (others.length === 1 && isSymbol(others[0]!)) word = others[0]!;
      certain = ABOUT_CALLS.test(query) || STATED_REACH.test(query);
    }
    if (word) named.push(word);
  }
  if (named.length !== 1) return null;

  const symbol = named[0]!;
  const shape = query.replace(TOKEN, (token) => token === symbol ? '§' : token).replaceAll('`', '').replaceAll('§()', '§');
  if (OUTGOING.test(shape) || !INCOMING.test(shape) || (plain && NOT_A_NAME.test(shape))) return null;
  const second = SECOND_NAME.exec(shape);
  const other = second?.[1] ?? second?.[2];
  if (other && !isQuestionWord(other) && isSymbol(other)) return null;

  // "X will raise. Who calls it?": only the sentence that asks counts.
  const asked = shape.split(/[.?!;]\s+|\n/).filter((sentence) => INCOMING.test(sentence));
  const only = certain && asked.length > 0 && !ASKS_MORE.test(shape)
    && asked.every((sentence) => (sentence.match(TOKEN) ?? []).every(isQuestionWord));
  return { symbol, depth: requestedDepth(query), only };
}
