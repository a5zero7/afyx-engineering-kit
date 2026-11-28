// Copyright (c) 2026 Afyx

const SECRET_NAME = /^(?:password|passwd|pwd|secret|client[_-]?secret|jwt[_-]?secret|signing[_-]?key|token|auth[_-]?token|session[_-]?token|access[_-]?token|refresh[_-]?token|github[_-]?token|npm[_-]?token|credential|credentials|api[_-]?key|openai[_-]?api[_-]?key|anthropic[_-]?api[_-]?key|aws[_-]?secret[_-]?access[_-]?key|authorization|bearer|cookie|private[_-]?key|db[_-]?password|database[_-]?url)$/i;

const TOKEN_PATTERN = /\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/;
const CREDENTIAL_URL_PATTERN = /\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>:@/]+:[^\s"'<>@/]+@[^\s"'<>]+/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;
const AUTH_HEADER_PATTERN = /\b(?:Bearer|Basic)\s+[^\s,;"'`]+/i;
const ASSIGNMENT_PATTERN = /(?:\b(?:[A-Z0-9_]*?(?:PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|API[_-]?KEY|PRIVATE[_-]?KEY|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|DATABASE[_-]?URL)|password|passwd|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|credential|api[_-]?key|authorization|cookie|private[_-]?key)\s*["']?\s*[:=]\s*(?:"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|[^\s,;'"`]+))/i;

const SENSITIVE_FILE_BASENAMES = new Set([
  '.env', '.npmrc', '.netrc', '.pypirc', '.pgpass',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
  'credentials.json', 'secrets.json', 'secrets.yaml', 'secrets.yml',
]);

export function isSensitiveFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const normalized = filePath.replace(/\\/g, '/').trim();
  const base = normalized.split('/').pop().toLowerCase();
  if (!base) return false;
  if (SENSITIVE_FILE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.') && base !== '.env.example' && base !== '.env.sample' && base !== '.env.template') return true;
  if (/\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(base)) return true;
  return false;
}

function containsPrivateValue(value) {
  if (typeof value === 'string') {
    return AUTH_HEADER_PATTERN.test(value)
      || TOKEN_PATTERN.test(value)
      || CREDENTIAL_URL_PATTERN.test(value)
      || PRIVATE_KEY_PATTERN.test(value)
      || ASSIGNMENT_PATTERN.test(value);
  }
  if (Array.isArray(value)) return value.some(containsPrivateValue);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([name, entry]) =>
      SECRET_NAME.test(name)
      || ((name === 'path' || name === 'filePath' || name === 'file') && isSensitiveFilePath(entry))
      || containsPrivateValue(entry));
  }
  return false;
}

export function redactSensitiveText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'`]+/gi, '[REDACTED_AUTH]')
    .replace(/\b(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>:@/]+:[^\s"'<>@/]+@([^\s"'<>]+)/gi, '[REDACTED_URL]@$1')
    .replace(/\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g, '[REDACTED_TOKEN]')
    .replace(/(\b(?:[A-Z0-9_]*?(?:PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|API[_-]?KEY|PRIVATE[_-]?KEY|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|DATABASE[_-]?URL)|password|passwd|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|credential|api[_-]?key|authorization|cookie|private[_-]?key)\s*["']?\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|[^\s,;'"`]+)/gi, '$1[REDACTED]');
}

export function canPersistSegment(segment) {
  if (!segment || typeof segment !== 'object') return false;
  if (segment.classification === 'security') return false;
  if (isSensitiveFilePath(segment.id) || isSensitiveFilePath(segment.provenance?.path) || isSensitiveFilePath(segment.provenance?.filePath)) {
    return false;
  }
  return !containsPrivateValue(segment.content) && !containsPrivateValue(segment.provenance);
}
