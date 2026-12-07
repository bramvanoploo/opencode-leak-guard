import assert from "node:assert/strict";
import test from "node:test";

import { customRulesCache, redactSecrets, scanTextForSecrets } from "../src/secrets.js";

test("scanTextForSecrets detects common API keys, tokens, and private keys", () => {
  const payload = [
    "aws=AKIAIOSFODNN7EXAMPLE",
    "gh=ghp_1234567890abcdefghijklmnop",
    "key=-----BEGIN OPENSSH PRIVATE KEY-----",
    "env: API_KEY=super_secret_value_12345",
  ].join("\n");

  const matches = scanTextForSecrets(payload);
  const names = matches.map((m) => m.name);
  assert.ok(names.includes("aws-access-key"));
  assert.ok(names.includes("github-token"));
  assert.ok(names.includes("private-key"));
  assert.ok(names.includes("env-secret-assignment"));
  for (const m of matches) {
    assert.ok(!m.preview.includes("1234567890abcdefghijklmnop"));
  }
});

test("redactSecrets replaces detected secrets and supports customPatterns", () => {
  const text = "token=ghp_1234567890abcdefghijklmnop corp=CORP-SECRET-998877";
  const { redacted, matches } = redactSecrets(text, ["CORP-SECRET-[0-9]+"]);

  assert.equal(matches.length, 2);
  assert.ok(redacted.includes("[REDACTED:github-token]"));
  assert.ok(redacted.includes("[REDACTED:custom-1]"));
  assert.ok(!redacted.includes("ghp_1234567890abcdefghijklmnop"));
  assert.ok(!redacted.includes("CORP-SECRET-998877"));
});

test("scanTextForSecrets ignores invalid customPatterns and empty text", () => {
  assert.deepEqual(scanTextForSecrets(""), []);
  const matches = scanTextForSecrets("safe text", ["[unclosed-regex"]);
  assert.deepEqual(matches, []);
});

test("redactSecrets preserves JSON quotes and ignores empty-matching or ReDoS customPatterns", () => {
  const payload = JSON.stringify({ prompt: "API_KEY=super_secret_value_12345" });
  const { redacted, matches } = redactSecrets(payload, ["a*", "(a+)+$"]);
  assert.equal(matches.length, 1);
  const parsed = JSON.parse(redacted) as { prompt: string };
  assert.equal(parsed.prompt, "[REDACTED:env-secret-assignment]");
});

test("bearer-token rule skips short prose matches but catches realistic tokens", () => {
  const prose = scanTextForSecrets(
    "Use Bearer authentication for the API.\nThe Bearer token is stored in the environment.\nRequests go out with Bearer auth headers.",
  );
  assert.equal(prose.filter((m) => m.name === "bearer-token").length, 0);

  const withToken = scanTextForSecrets("Authorization: Bearer dGhpcy1pcy1hLWxvbmctYmVhcmVyLXRva2Vu");
  assert.ok(withToken.some((m) => m.name === "bearer-token"));
});

test("zero-length regex matches are skipped instead of looping", () => {
  // "a*" is rejected at compile time (it matches ""), so it never reaches the
  // scan loop. "\b" compiles fine but matches the empty string inside real
  // text — the !value guard must advance lastIndex rather than spin.
  assert.deepEqual(scanTextForSecrets("abc def", ["a*", "\\b"]), []);
  const { redacted, matches } = redactSecrets("abc def", ["\\b"]);
  assert.deepEqual(matches, []);
  assert.equal(redacted, "abc def");
});

test("custom rule cache is bounded at 64 entries", () => {
  customRulesCache.clear();
  for (let i = 0; i < 70; i++) {
    scanTextForSecrets("nothing to see", [`pat${i}-[0-9]{4}`]);
  }
  // Once the cache hits 64 entries the oldest is evicted on every new insert.
  assert.equal(customRulesCache.size, 64);
  customRulesCache.clear();
});
