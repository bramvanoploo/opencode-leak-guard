export interface SecretMatch {
  name: string;
  preview: string;
}

interface SecretRule {
  name: string;
  pattern: RegExp;
}

const BUILTIN_SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private-key",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    name: "aws-access-key",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    name: "github-token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  },
  {
    name: "github-pat",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    name: "anthropic-key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    name: "openai-key",
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    name: "slack-token",
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    name: "google-api-key",
    pattern: /\bAIza[0-9A-Za-z\-_]{35}\b/g,
  },
  {
    name: "jwt-token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    name: "bearer-token",
    // Minimum length keeps prose like "use Bearer authentication" from matching; real tokens are long.
    pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]{20,}=*\b/g,
  },
  {
    name: "env-secret-assignment",
    pattern:
      /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|PASSWORD|DB_PASSWORD|AWS_SECRET_ACCESS_KEY)\b\s*[:=]\s*(?:"[A-Za-z0-9/+=._-]{12,}"|'[A-Za-z0-9/+=._-]{12,}'|[A-Za-z0-9/+=._-]{12,})/gi,
  },
];

const MAX_CUSTOM_PATTERN_LENGTH = 512;
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*{]/;
// Exported for tests: the eviction below is only observable via the cache itself.
export const customRulesCache = new Map<string, readonly SecretRule[]>();

function compileCustomRules(customPatterns: readonly string[]): readonly SecretRule[] {
  if (customPatterns.length === 0) return [];
  const cacheKey = customPatterns.join("\0");
  const cached = customRulesCache.get(cacheKey);
  if (cached) return cached;

  const rules: SecretRule[] = [];
  for (let i = 0; i < customPatterns.length; i++) {
    const raw = customPatterns[i]?.trim();
    if (!raw || raw.length > MAX_CUSTOM_PATTERN_LENGTH) continue;
    if (NESTED_QUANTIFIER_RE.test(raw)) continue;
    try {
      const pattern = new RegExp(raw, "g");
      if (pattern.test("")) continue;
      pattern.lastIndex = 0;
      rules.push({
        name: `custom-${i + 1}`,
        pattern,
      });
    } catch {
      // Ignore invalid user regex rather than crashing the request pipeline.
    }
  }

  if (customRulesCache.size >= 64) {
    const oldest = customRulesCache.keys().next().value;
    if (oldest !== undefined) customRulesCache.delete(oldest);
  }
  customRulesCache.set(cacheKey, rules);
  return rules;
}

function maskPreview(match: string): string {
  const trimmed = match.trim();
  if (trimmed.length <= 8) return "***";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-2)}`;
}

function getAllRules(customPatterns: readonly string[]): readonly SecretRule[] {
  const custom = compileCustomRules(customPatterns);
  return custom.length === 0 ? BUILTIN_SECRET_RULES : [...BUILTIN_SECRET_RULES, ...custom];
}

export function scanTextForSecrets(
  text: string,
  customPatterns: readonly string[] = [],
): SecretMatch[] {
  if (!text) return [];
  const rules = getAllRules(customPatterns);
  const matches: SecretMatch[] = [];
  const seen = new Set<string>();

  for (const rule of rules) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(text)) !== null) {
      const value = m[0];
      if (!value) {
        rule.pattern.lastIndex++;
        continue;
      }
      const key = `${rule.name}:${value}`;
      if (!seen.has(key)) {
        seen.add(key);
        matches.push({
          name: rule.name,
          preview: maskPreview(value),
        });
      }
    }
  }

  return matches;
}

export function redactSecrets(
  text: string,
  customPatterns: readonly string[] = [],
): { redacted: string; matches: SecretMatch[] } {
  if (!text) return { redacted: text, matches: [] };
  const rules = getAllRules(customPatterns);
  const matches: SecretMatch[] = [];
  const seen = new Set<string>();
  let redacted = text;

  for (const rule of rules) {
    rule.pattern.lastIndex = 0;
    let matchedRule = false;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(redacted)) !== null) {
      const value = m[0];
      if (!value) {
        rule.pattern.lastIndex++;
        continue;
      }
      matchedRule = true;
      const key = `${rule.name}:${value}`;
      if (!seen.has(key)) {
        seen.add(key);
        matches.push({
          name: rule.name,
          preview: maskPreview(value),
        });
      }
    }
    if (matchedRule) {
      rule.pattern.lastIndex = 0;
      redacted = redacted.replace(rule.pattern, `[REDACTED:${rule.name}]`);
    }
  }

  return { redacted, matches };
}
