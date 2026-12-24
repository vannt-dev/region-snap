const assert = require("node:assert/strict");
const test = require("node:test");

const { SENSITIVE_TYPES, findSensitive } = require("../sensitive.js");

const ALL = [...SENSITIVE_TYPES];
// The matched strings of one type, in order.
const found = (text, type) =>
  findSensitive(text, ALL)
    .filter((match) => match.type === type)
    .map((match) => text.slice(match.start, match.end));

test("lists the five types", () => {
  assert.deepEqual([...SENSITIVE_TYPES], ["email", "phone", "card", "ip", "token"]);
});

test("finds an email address exactly", () => {
  assert.deepEqual(found("mail jane.doe+qa@example.co.uk now.", "email"), [
    "jane.doe+qa@example.co.uk",
  ]);
});

test("finds phone numbers in common formats", () => {
  for (const phone of ["+84 912 345 678", "0912.345.678", "(028) 3822 1234", "+1-415-555-0132"]) {
    assert.deepEqual(found(`Call ${phone} today`, "phone"), [phone], phone);
  }
});

test("finds phone numbers with brackets, no-break spaces and typographic dashes", () => {
  for (const phone of [
    "+1 (415) 555-2671",
    "(+84) 912 345 678",
    "+84 (0)912 345 678",
    "+44 (0)20 7946 0958",
    "0912\u00a0345\u00a0678",
    "0912\u2013345\u2013678",
    "0170 123 456 78",
  ]) {
    assert.deepEqual(found(`Call ${phone} today`, "phone"), [phone], phone);
  }
});

test("finds both of two phone numbers side by side", () => {
  assert.deepEqual(found("0912345678/0987654321", "phone"), ["0912345678", "0987654321"]);
  assert.deepEqual(found("0912 345 678 / 0987 654 321", "phone"), ["0912 345 678", "0987 654 321"]);
  assert.deepEqual(found("0912 345 678 0987 654 321", "phone"), ["0912 345 678", "0987 654 321"]);
  assert.deepEqual(found("+84 912 345 678 0987 654 321", "phone"), [
    "+84 912 345 678",
    "0987 654 321",
  ]);
});

test("does not take a date with its time for a phone number", () => {
  for (const text of [
    "05.12.2026 08:30",
    "05-12-2026 14:30",
    "05/12/2026 08:30",
    "2026-12-05 08:30",
  ]) {
    assert.deepEqual(findSensitive(text, ALL), [], text);
  }
});

test("finds a card number grouped with no-break spaces", () => {
  const card = "4111\u00a01111\u00a01111\u00a01111";
  assert.deepEqual(found(`Card ${card}`, "card"), [card]);
});

test("finds an IPv6 address next to a colon", () => {
  assert.deepEqual(found("64 bytes from 2001:db8::1: icmp_seq=1", "ip"), ["2001:db8::1"]);
  assert.deepEqual(found("addr:2001:db8::1", "ip"), ["2001:db8::1"]);
  for (const text of ["std::dec", "foo::bad::c", "time:12:30:45"]) {
    assert.deepEqual(found(text, "ip"), [], text);
  }
});

test("finds a bearer token in any case, not a word after Bearer", () => {
  assert.deepEqual(found("authorization: bearer abc.DEF_123-xyz", "token"), ["abc.DEF_123-xyz"]);
  assert.deepEqual(found("Bearer authentication is used", "token"), []);
});

test("stays fast on long text", () => {
  const started = performance.now();
  findSensitive(`Bearer${" ".repeat(200_000)}`, ALL);
  assert.equal(findSensitive("10.0.0.1 ".repeat(40_000), ALL).length, 40_000);
  const took = performance.now() - started;
  assert.ok(took < 2000, `took ${Math.round(took)} ms`);
});

test("does not take dates, times, versions, money or ids for phone numbers", () => {
  for (const text of [
    "22/12/2026",
    "14:39:38",
    "version 1.11.1",
    "1,250.00 USD",
    "order 20261222",
    "v2026.12.22",
    "2026-12-22",
  ]) {
    assert.deepEqual(findSensitive(text, ALL), [], text);
  }
});

test("finds card numbers that pass the Luhn check", () => {
  for (const card of ["4111 1111 1111 1111", "5500-0000-0000-0004", "378282246310005"]) {
    assert.deepEqual(found(`Card: ${card}.`, "card"), [card], card);
    assert.deepEqual(found(`Card: ${card}.`, "phone"), [], card);
  }
  assert.deepEqual(findSensitive("Card: 4111 1111 1111 1112.", ["card"]), []);
});

test("finds IPv4 and IPv6 addresses", () => {
  assert.deepEqual(found("host 192.168.1.20 up", "ip"), ["192.168.1.20"]);
  assert.deepEqual(found("v6 2001:db8::8a2e:370:7334 up", "ip"), ["2001:db8::8a2e:370:7334"]);
  for (const text of ["999.1.1.1", "1.2.3", "at 12:30"]) {
    assert.deepEqual(found(text, "ip"), [], text);
  }
});

test("finds tokens and keys", () => {
  const tokens = [
    `ghp_${"a1B2".repeat(9)}`,
    `github_pat_11ABCDEFG0${"x9".repeat(20)}`,
    `glpat-${"Ab3".repeat(7)}`,
    `sk-${"Q7w".repeat(11)}`,
    `sk_live_${"4eC3".repeat(6)}`,
    "AKIAIOSFODNN7EXAMPLE",
    "xoxb-1234-5678-abcDEF",
    `AIza${"SyD-9".repeat(7)}`,
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ];
  for (const token of tokens) {
    assert.deepEqual(found(`key=${token};`, "token"), [token], token);
  }
  assert.deepEqual(found("Authorization: Bearer abc.DEF_123-xyz", "token"), ["abc.DEF_123-xyz"]);
  for (const text of ["sky-high", "task-12", "a risk-free plan"]) {
    assert.deepEqual(findSensitive(text, ALL), [], text);
  }
});

test("reports only the types asked for", () => {
  const text = "a@b.co and 4111 1111 1111 1111";
  assert.deepEqual(
    findSensitive(text, ["email"]).map((match) => match.type),
    ["email"],
  );
  assert.deepEqual(findSensitive(text, ["nope"]), []);
  assert.deepEqual(findSensitive(text, []), []);
});

test("returns sorted matches that do not overlap", () => {
  const text = "x@y.io 4111 1111 1111 1111 10.0.0.1 x@z.io";
  const matches = findSensitive(text, ALL);
  assert.deepEqual(
    matches.map((match) => match.type),
    ["email", "card", "ip", "email"],
  );
  for (let index = 1; index < matches.length; index += 1) {
    assert.ok(matches[index].start >= matches[index - 1].end);
  }
});

test("does not report a card inside a longer digit run", () => {
  assert.deepEqual(findSensitive("ref 41111111111111110", ALL), []);
});

test("copes with empty and odd input", () => {
  assert.deepEqual(findSensitive("", ALL), []);
  assert.deepEqual(findSensitive(undefined, ALL), []);
  assert.deepEqual(findSensitive("plain words only", undefined), []);
});

test("uses the same type ids as the settings", () => {
  assert.deepEqual([...SENSITIVE_TYPES], [...require("../shared.js").AUTO_HIDE_TYPES]);
});
