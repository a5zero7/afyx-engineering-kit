import { compilePathPattern } from './path-pattern';

export interface AfyxIgnoreMatcher {
  add(patterns: string | readonly string[]): AfyxIgnoreMatcher;
  ignores(candidate: string): boolean;
}

interface IgnoreRule {
  negative: boolean;
  directoryOnly: boolean;
  hasSlash: boolean;
  matcher: RegExp;
}

function trimUnescapedTrailingSpaces(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === ' ') {
    let slashes = 0;
    for (let at = end - 2; at >= 0 && value[at] === '\\'; at--) slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  return value.slice(0, end).replace(/\\ /g, ' ');
}

function parseRule(source: string): IgnoreRule | null {
  let pattern = trimUnescapedTrailingSpaces(source.replace(/\r$/, ''));
  if (!pattern || pattern[0] === '#') return null;

  let negative = false;
  if (pattern[0] === '!') {
    negative = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith('\\!') || pattern.startsWith('\\#')) {
    pattern = pattern.slice(1);
  }
  if (!pattern) return null;

  const directoryOnly = pattern.endsWith('/');
  if (directoryOnly) pattern = pattern.slice(0, -1);
  const rooted = pattern.startsWith('/');
  if (rooted) pattern = pattern.slice(1);
  const hasSlash = rooted || pattern.includes('/');
  const core = compilePathPattern(pattern).source.slice(1, -1);
  return {
    negative,
    directoryOnly,
    hasSlash,
    matcher: new RegExp(hasSlash ? `^${core}(?:/|$)` : `(?:^|/)${core}(?:/|$)`),
  };
}

function ruleMatches(rule: IgnoreRule, candidate: string, isDirectory: boolean): boolean {
  const match = rule.matcher.exec(candidate);
  if (!match) return false;
  if (!rule.directoryOnly) return true;
  const matched = match[0].replace(/^\//, '');
  return matched.endsWith('/') || isDirectory || matched.length < candidate.length;
}

/** Rules tried as one expression first: most paths match none, and a workspace can have thousands. */
const GROUP_SIZE = 64;
/** Directories whose answer is kept: a listing asks about the same few for every file in them. */
const MAX_KNOWN_DIRECTORIES = 20_000;

class Matcher implements AfyxIgnoreMatcher {
  private readonly rules: IgnoreRule[] = [];
  /** {@link rules} in order, in groups; null after a change. */
  private groups: { any: RegExp; rules: IgnoreRule[] }[] | null = null;
  private readonly ignoredDirectories = new Map<string, boolean>();

  add(patterns: string | readonly string[]): AfyxIgnoreMatcher {
    const lines = typeof patterns === 'string' ? patterns.split(/\n/) : patterns;
    for (const line of lines) {
      const rule = parseRule(line);
      if (rule) this.rules.push(rule);
    }
    this.groups = null;
    this.ignoredDirectories.clear();
    return this;
  }

  private groupRules(): { any: RegExp; rules: IgnoreRule[] }[] {
    const groups = [];
    for (let at = 0; at < this.rules.length; at += GROUP_SIZE) {
      const rules = this.rules.slice(at, at + GROUP_SIZE);
      groups.push({ any: new RegExp(rules.map(({ matcher }) => matcher.source).join('|')), rules });
    }
    return groups;
  }

  private directlyIgnored(candidate: string, isDirectory: boolean): boolean {
    let ignored = false;
    for (const { any, rules } of this.groups ??= this.groupRules()) {
      if (!any.test(candidate)) continue;
      for (const rule of rules) {
        if (ruleMatches(rule, candidate, isDirectory)) ignored = !rule.negative;
      }
    }
    return ignored;
  }

  ignores(candidate: string): boolean {
    const isDirectory = /[\\/]$/.test(candidate);
    const normalized = candidate.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    if (!normalized || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
      return false;
    }
    return this.directlyIgnored(normalized, isDirectory) || this.insideIgnoredDirectory(normalized);
  }

  /** Git cannot re-include an entry below a directory that remains ignored. */
  private insideIgnoredDirectory(candidate: string): boolean {
    const end = candidate.lastIndexOf('/');
    if (end < 0) return false;
    const directory = candidate.slice(0, end);
    let ignored = this.ignoredDirectories.get(directory);
    if (ignored === undefined) {
      ignored = this.directlyIgnored(directory, true) || this.insideIgnoredDirectory(directory);
      if (this.ignoredDirectories.size >= MAX_KNOWN_DIRECTORIES) this.ignoredDirectories.clear();
      this.ignoredDirectories.set(directory, ignored);
    }
    return ignored;
  }
}

export function createIgnoreMatcher(): AfyxIgnoreMatcher {
  return new Matcher();
}
