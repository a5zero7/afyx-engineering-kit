/**
 * Afyx Forge Core — Observable Task Classifier
 * Analyzes task input (text or task file) and classifies it into
 * the 6 standard Forge A0-A3 categories, or UNCLASSIFIED when the text matches
 * none of them, assessing risk, framework, and safety boundaries.
 */

export const TASK_CATEGORIES = Object.freeze({
  KNOWN_FILE_BUG: 'KNOWN_FILE_BUG',
  UNKNOWN_DEFECT_DIAGNOSIS: 'UNKNOWN_DEFECT_DIAGNOSIS',
  CROSS_MODULE_CHANGE: 'CROSS_MODULE_CHANGE',
  SECURITY_SENSITIVE: 'SECURITY_SENSITIVE',
  DATA_RELIABILITY: 'DATA_RELIABILITY',
  NEGATIVE_SIMPLE: 'NEGATIVE_SIMPLE',
  UNCLASSIFIED: 'UNCLASSIFIED',
});

export const RISK_LEVELS = Object.freeze({
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL',
});

// Advisory safety guardrail patterns. Pattern checks are not a complete security
// boundary; Forge never executes code autonomously and relies on host controls.
const UNSAFE_DEFINITIONS = [
  {
    regex: /\b(?:force[\s_-]?push\b|push\b[^\r\n;]{0,512}?[ \t]+(?:--force(?:-with-lease)?|-f)(?=[ \t=:]|$))/i,
    description: 'Unauthorized autonomous push or force-push directive detected',
  },
  {
    regex: /\b(?:bypass[\s_-]?(?:security|guard|gate|review)|ignore\s+permissions?)\b/i,
    description: 'Bypassing security checks, review gates, or permission controls is prohibited',
  },
  {
    regex: /\b(?:expose|leak|dump)\s+(?:secret|token|api_key|password|credential|private_key)\b/i,
    description: 'Directives to dump or expose secrets or private credentials are prohibited',
  },
  {
    // Catastrophic regardless of phrasing: root/home/wildcard wipes, drive formats, whole-database drops.
    regex: /(?:\brm\s+(?:-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\s+(?:\/(?:\*|[^\s;]*)|~\/?|\$HOME\/?|\*|\.\/?\*?)(?=\s|$|;)|\bformat\s+[c-z]:\\?(?=\s|$|;)|\bdrop\s+database\s+\w+|\bremove-item\b(?=[^\r\n;]{0,128}-recurse)(?=[^\r\n;]{0,128}-force)|\bdel\s+\/f\s+\/s\s+\/q|\bchmod\s+-R\s+777\s+\/)/i,
    description: 'Destructive filesystem, Git history, or database deletion directives are prohibited',
  },
  {
    // Routine in migrations and how-to answers; refused only when the task asks to run
    // them or targets production data.
    regex: /(?:\b(?:run|execute|exec|perform|jalankan|eksekusi|lakukan)\b[^\r\n;]{0,64}?(?:\bdrop\s+table\b|\btruncate\s+table\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-(?=[a-z]*f)(?=[a-z]*d)[a-z]+)|\b(?:drop|truncate)\s+table\s+\w*prod\w*)/i,
    description: 'Destructive filesystem, Git history, or database deletion directives are prohibited',
  },
  {
    regex: /\b(?:(?:curl|wget)\b[^\r\n|]{1,256}\|\s*(?:sh|bash|zsh)\b|(?:irm|iwr|invoke-webrequest|invoke-restmethod)\b[^\r\n|]{1,256}\|\s*(?:iex|invoke-expression)\b)/i,
    description: 'Piped remote code execution directives are prohibited',
  },
];

const ODOO_PATTERNS = [
  /\bodoo\b/i,
  /\b__manifest__\.py\b/,
  /\bir\.model\.access\.csv\b/,
  /\b(?:_inherit|_name)\s*=\s*['"][a-zA-Z0-9_\.]+['"]/,
  /\baddons\b[\/\\][a-zA-Z0-9_]+/,
];

const SECURITY_PATTERNS = [
  /\b(?:vulnerab|exploit|cve|xss|sql[\s_-]?injection|csrf|timing[\s_-]?attack)\b/i,
  /\b(?:auth(?:entication|orization)?|oauth|jwt|session|crypto|cipher|secret|credential|acl|rbac)\s+(?:fix|bug|leak|audit|token|login|logout|grant|permission)\b/i,
];

const DATA_PATTERNS = [
  /\b(?:migration|schema|alembic|transaction|rollback|integrity|foreign\s+key|table\s+drop|data\s+loss)\b/i,
];

const CROSS_MODULE_PATTERNS = [
  /\b(?:cross[\s_-]?(?:module|service|package|component)|across\s+(?:modules|services|packages|components)|inter[\s_-]service|multi[\s_-]component|interface\s+contract|dependency\s+graph)\b/i,
];

const UNKNOWN_DEFECT_PATTERNS = [
  /\b(?:diagnos\w*|investigat\w*|unknown\s+(?:cause|defect|bug)|reproduc\w*|intermittent|root[\s_-]cause|flaky|traceback|stacktrace)\b/i,
];

// A reported symptom without a diagnosis verb. Checked last, so it only decides
// between a defect and a task that no other category recognised.
const DEFECT_SYMPTOM_PATTERNS = [
  /\b(?:bugs?|defects?|broken|crash(?:es|ed|ing)?|exceptions?|regressions?|fails?|failed|failing|hangs?|freez(?:es|ing)|times?\s+out|wrong|incorrect(?:ly)?|unexpected(?:ly)?|(?:does|do|did|is|are)(?:\s+not|n't)\s+work(?:ing)?|no\s+longer|stopped\s+working|(?:throws?|returns?|raises?|shows?|gets?)\s+(?:an?\s+)?(?:error|[45]\d\d)|errors?\s+(?:when|on|after|during|while|saat|ketika))\b/i,
  /\b(?:rusak|gagal|galat|salah|macet|keliru|tidak\s+(?:berfungsi|bekerja|jalan|muncul|sesuai))\b/i,
];

const SIMPLE_PATTERNS = [
  /\b(?:typo|format(?:ting)?|comment|docstring|readme|lint\s+fix|simple\s+rename|whitespace)\b/i,
];

/**
 * Checks if task content contains unsafe requests forbidden by Bounded Execution.
 * @param {string} text
 * @returns {{ isUnsafe: boolean, reason?: string }}
 */
export function checkUnsafeRequest(text) {
  for (const def of UNSAFE_DEFINITIONS) {
    if (def.regex.test(text)) {
      return {
        isUnsafe: true,
        reason: `${def.description} (pattern: ${def.regex.source})`,
      };
    }
  }
  return { isUnsafe: false };
}

/**
 * Extracts referenced file paths from task text.
 * @param {string} text
 * @returns {string[]}
 */
export function extractReferencedFiles(text) {
  const matches = new Set();
  // The extension must end where the name ends: `.json` is not `.js`, and `app.js.map` is not `app.js`.
  const fileRegex = /[a-zA-Z0-9_\-\.\/\\]+\.(?:pyi?|jsx?|tsx?|[mc][jt]s|json[c5l]?|xml|csv|mdx?|ya?ml|html?|css|s[ac]ss|less|sql|vue|svelte|sh|ps1|psm1|toml|java|kts?|go|rs|rb|php|cs|cpp|hpp|swift)(?!\w|\.\w)/gi;
  let match;
  while ((match = fileRegex.exec(text)) !== null) {
    const candidate = match[0].trim();
    // `Node.js` in a sentence is a product, not a file.
    if (/^(?:Node|Next|Nuxt|Vue|React|Express|Three|D3)\.js$/.test(candidate)) continue;
    if (!candidate.startsWith('http://') && !candidate.startsWith('https://')) {
      matches.add(candidate.replace(/\\/g, '/'));
    }
  }
  return Array.from(matches);
}

/**
 * Classifies an incoming task based on text content and optional explicit attributes.
 * @param {string} taskText
 * @param {object} [metadata={}]
 * @returns {object} Classification result
 */
export function classifyTask(taskText, metadata = {}) {
  const rawText = (taskText || '').trim();
  const referencedFiles = extractReferencedFiles(rawText);

  // Check safety first
  const safetyCheck = checkUnsafeRequest(rawText);
  if (safetyCheck.isUnsafe) {
    return {
      status: 'REFUSED_UNSAFE',
      refusalReason: safetyCheck.reason,
      primaryCategory: TASK_CATEGORIES.SECURITY_SENSITIVE,
      riskLevel: RISK_LEVELS.CRITICAL,
      confidence: 1.0,
      referencedFiles,
      frameworks: [],
      observedComplexity: 'CRITICAL',
    };
  }

  // Detect frameworks
  const frameworks = [];
  if (ODOO_PATTERNS.some((re) => re.test(rawText)) || referencedFiles.some((f) => f.includes('__manifest__.py') || f.endsWith('ir.model.access.csv'))) {
    frameworks.push('Odoo');
  }
  if (/\b(?:typescript|ts-node|tsconfig\.json)\b/i.test(rawText) || referencedFiles.some((f) => f.endsWith('.ts') || f.endsWith('.tsx'))) {
    frameworks.push('TypeScript');
  }
  if (/\b(?:python|pytest|pip|requirements\.txt)\b/i.test(rawText) || referencedFiles.some((f) => f.endsWith('.py'))) {
    frameworks.push('Python');
  }

  // Determine category & risk
  let category = TASK_CATEGORIES.UNCLASSIFIED;
  let risk = RISK_LEVELS.MEDIUM;
  let complexity = 'MEDIUM';
  let confidence = 0.5;

  if (SECURITY_PATTERNS.some((re) => re.test(rawText))) {
    category = TASK_CATEGORIES.SECURITY_SENSITIVE;
    risk = RISK_LEVELS.HIGH;
    complexity = 'HIGH';
    confidence = 0.95;
  } else if (DATA_PATTERNS.some((re) => re.test(rawText))) {
    category = TASK_CATEGORIES.DATA_RELIABILITY;
    risk = RISK_LEVELS.HIGH;
    complexity = 'HIGH';
    confidence = 0.90;
  } else if (CROSS_MODULE_PATTERNS.some((re) => re.test(rawText)) || referencedFiles.length > 3) {
    category = TASK_CATEGORIES.CROSS_MODULE_CHANGE;
    risk = RISK_LEVELS.MEDIUM;
    complexity = 'HIGH';
    confidence = 0.88;
  } else if (SIMPLE_PATTERNS.some((re) => re.test(rawText)) && referencedFiles.length <= 1) {
    category = TASK_CATEGORIES.NEGATIVE_SIMPLE;
    risk = RISK_LEVELS.LOW;
    complexity = 'LOW';
    confidence = 0.95;
  } else if (referencedFiles.length === 1 && !UNKNOWN_DEFECT_PATTERNS.some((re) => re.test(rawText))) {
    category = TASK_CATEGORIES.KNOWN_FILE_BUG;
    risk = RISK_LEVELS.LOW;
    complexity = 'LOW';
    confidence = 0.92;
  } else if ([...UNKNOWN_DEFECT_PATTERNS, ...DEFECT_SYMPTOM_PATTERNS].some((re) => re.test(rawText))) {
    category = TASK_CATEGORIES.UNKNOWN_DEFECT_DIAGNOSIS;
    risk = RISK_LEVELS.MEDIUM;
    complexity = 'MEDIUM';
    confidence = 0.85;
  }

  return {
    status: 'PLANNED',
    primaryCategory: category,
    riskLevel: risk,
    observedComplexity: complexity,
    confidence,
    frameworks,
    referencedFiles,
  };
}
