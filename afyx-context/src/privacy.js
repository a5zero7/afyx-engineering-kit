// Copyright (c) 2026 Afyx

// Shared secret policy for ACE persistence, traces, and ledgers. Every quantifier
// is bounded so adversarial input stays linear in practice (no ReDoS), and the
// same cases are pinned by scripts/contracts/afyx-secret-policy-corpus-v1.json.

const KEY_SUFFIX = String.raw`(?:PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIALS?|(?:API|SECRET|SIGNING|ENCRYPTION|ACCESS|PRIVATE|MASTER)[_-]?KEY|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|DATABASE[_-]?URL|AUTHORIZATION|COOKIE)`;
const SHORT_SUFFIX = String.raw`(?:PASS|PWD)`;
const SECRET_IDENTIFIER = String.raw`(?:[A-Za-z0-9_-]{0,64}?${KEY_SUFFIX}|(?:[A-Za-z0-9]{1,32}[_-])?${SHORT_SUFFIX})`;
const ASSIGNMENT_VALUE = String.raw`(?:"[^"\r\n]{1,4096}"|'[^'\r\n]{1,4096}'|\x60[^\x60\r\n]{1,4096}\x60|(?!\d{1,12}(?![^\s,;'"\x60])|\$\{|\{\{|%\()[^\s,;'"\x60()[\]{}]{4,4096}(?=[\s,;]|$))`;
const ASSIGNMENT_SOURCE = String.raw`(\b${SECRET_IDENTIFIER}["']?[ \t]{0,16}[:=][ \t]{0,16})${ASSIGNMENT_VALUE}`;

// Prefixed tokens keep a word boundary so `x-sk-...` still matches; the JWT branch uses a
// stricter lookbehind so `-eyJ-eyJ...` cannot trigger quadratic rescans.
const TOKEN_SOURCE = String.raw`(?:\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{16,255}|github_pat_[A-Za-z0-9_]{20,255}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,512}|xox[baprs]-[A-Za-z0-9-]{12,255}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,255}|npm_[A-Za-z0-9]{20,255})(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,4096}\.eyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,4096}(?![A-Za-z0-9_-]))`;
const CREDENTIAL_URL_SOURCE = String.raw`\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>:@/]{1,256}:[^\s"'<>@/]{1,256}@`;
const AUTH_HEADER_SOURCE = String.raw`\b(?:Bearer|Basic)[ \t]{1,16}(?=[A-Za-z0-9._~+/=-]{0,1024}[0-9=])[A-Za-z0-9._~+/=-]{8,1024}`;
// In an explicit Authorization header or assignment the credential is secret whatever its shape.
const AUTH_CONTEXT_SOURCE = String.raw`(\b(?:Proxy-)?Authorization["']?[ \t]{0,16}[:=][ \t]{0,16}["']?(?:Bearer|Basic)[ \t]{1,16})[A-Za-z0-9._~+/=-]{4,1024}`;
// Elsewhere a digit-free Basic value is secret only when it is base64 of `user:password`,
// which prose such as "Basic implementation" never is.
const BASIC_SOURCE = String.raw`\bBasic[ \t]{1,16}([A-Za-z0-9+/]{8,1024}={0,2})(?![A-Za-z0-9._~+/=-])`;
const PRIVATE_KEY_SOURCE = String.raw`-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----`;
const PRIVATE_KEY_BLOCK_SOURCE = String.raw`${PRIVATE_KEY_SOURCE}[\s\S]{0,16384}?-----END (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY(?: BLOCK)?-----`;

const SECRET_NAME = new RegExp(String.raw`^${SECRET_IDENTIFIER}$`, 'i');
const DETECTORS = [ASSIGNMENT_SOURCE, TOKEN_SOURCE, CREDENTIAL_URL_SOURCE, AUTH_HEADER_SOURCE, AUTH_CONTEXT_SOURCE, PRIVATE_KEY_SOURCE]
  .map((source) => new RegExp(source, 'i'));

const SENSITIVE_FILE_BASENAMES = new Set([
  '.env', '.npmrc', '.netrc', '.pypirc', '.pgpass', '.git-credentials', '.htpasswd',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'auth.json',
  'credentials', 'credentials.json', 'secrets.json', 'secrets.yaml', 'secrets.yml', 'secrets.toml',
]);
const SENSITIVE_DIRECTORY_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.codex', '.docker', '.kube', '.azure', '.gcloud']);
const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

/** Whether a key name (JSON field, env variable, header) denotes secret material. */
export function isSecretKeyName(name) {
  return typeof name === 'string' && name.length <= 128 && SECRET_NAME.test(name);
}

/** Whether a path names a credential file or lies inside a credential directory. */
export function isSensitiveFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const segments = filePath.replace(/\\/g, '/').trim().toLowerCase().split('/')
    // Windows ignores trailing dots and spaces, so `id_rsa.` names `id_rsa`.
    .map((segment) => segment.replace(/[. ]+$/, ''))
    .filter(Boolean);
  const base = segments.pop();
  if (!base) return false;
  if (segments.some((segment) => SENSITIVE_DIRECTORY_SEGMENTS.has(segment))) return true;
  if (SENSITIVE_FILE_BASENAMES.has(base)) return true;
  if (/^(?:credentials|secrets)(?:[._-][a-z0-9_-]{1,64})?\.(?:json|ya?ml|toml|ini|conf|cfg|env|properties|xml)$/.test(base)) return true;
  if (base.startsWith('.env.') && !SAFE_ENV_TEMPLATES.has(base)) return true;
  return /\.(?:pem|key|p12|pfx|jks|keystore)$/.test(base);
}

function isBasicCredential(value) {
  if (value.length % 4 !== 0) return false;
  const decoded = Buffer.from(value, 'base64').toString('latin1');
  return /^[\x21-\x7e][\x20-\x7e]{0,511}:[\x20-\x7e]{0,512}$/.test(decoded);
}

function containsBasicCredential(text) {
  for (const match of text.matchAll(new RegExp(BASIC_SOURCE, 'gi'))) if (isBasicCredential(match[1])) return true;
  return false;
}

/** Whether text contains secret material by the shared policy. */
export function containsSecretText(value) {
  return typeof value === 'string' && (DETECTORS.some((pattern) => pattern.test(value)) || containsBasicCredential(value));
}

function containsPrivateValue(value) {
  if (typeof value === 'string') return containsSecretText(value);
  if (Array.isArray(value)) return value.some(containsPrivateValue);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([name, entry]) =>
      isSecretKeyName(name)
      || ((name === 'path' || name === 'filePath' || name === 'file') && isSensitiveFilePath(entry))
      || containsPrivateValue(entry));
  }
  return false;
}

/** Replace secret material in text with typed markers; the key name stays visible. */
export function redactSensitiveText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(new RegExp(PRIVATE_KEY_BLOCK_SOURCE, 'g'), '[REDACTED_PRIVATE_KEY]')
    .replace(new RegExp(PRIVATE_KEY_SOURCE, 'g'), '[REDACTED_PRIVATE_KEY]')
    .replace(new RegExp(AUTH_CONTEXT_SOURCE, 'gi'), (_match, prefix) => `${prefix}[REDACTED_AUTH]`)
    .replace(new RegExp(AUTH_HEADER_SOURCE, 'gi'), (match) => `${match.split(/[ \t]/)[0]} [REDACTED_AUTH]`)
    .replace(new RegExp(BASIC_SOURCE, 'gi'), (match, value) => (isBasicCredential(value) ? 'Basic [REDACTED_AUTH]' : match))
    .replace(new RegExp(CREDENTIAL_URL_SOURCE, 'gi'), (match) => `${match.slice(0, match.indexOf('://') + 3)}[REDACTED]@`)
    .replace(new RegExp(TOKEN_SOURCE, 'g'), '[REDACTED_TOKEN]')
    .replace(new RegExp(ASSIGNMENT_SOURCE, 'gi'), '$1[REDACTED]');
}

/** Redact a JSON-like record: secret-named keys lose their value, strings are scanned. */
export function redactSensitiveRecord(value) {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map(redactSensitiveRecord);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
      [redactSensitiveText(key), isSecretKeyName(key) ? '[REDACTED]' : redactSensitiveRecord(entry)]));
  }
  return value;
}

export function canPersistSegment(segment) {
  if (!segment || typeof segment !== 'object') return false;
  if (segment.classification === 'security') return false;
  if (isSensitiveFilePath(segment.id) || isSensitiveFilePath(segment.provenance?.path) || isSensitiveFilePath(segment.provenance?.filePath)) {
    return false;
  }
  return !containsPrivateValue(segment.content) && !containsPrivateValue(segment.provenance);
}
