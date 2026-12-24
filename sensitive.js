/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
// Finds text worth hiding before a screenshot is shared: email addresses, phone numbers, card
// numbers, IP addresses and tokens. It only reads the string it is given; nothing is sent or kept.
((scope) => {
  const SENSITIVE_TYPES = Object.freeze(["email", "phone", "card", "ip", "token"]);
  // When two finds overlap, the type earlier in this list keeps the text: a token or an address
  // is a stronger signal than a run of digits that could be a phone number.
  const PRIORITY = Object.freeze(["token", "email", "card", "ip", "phone"]);

  const EMAIL =
    /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/g;

  // Known key formats and a JWT.
  const TOKENS = [
    /(?<![\w-])gh[pousr]_[A-Za-z0-9]{36,}(?![\w-])/g,
    /(?<![\w-])github_pat_[A-Za-z0-9_]{22,}(?![\w-])/g,
    /(?<![\w-])glpat-[A-Za-z0-9_-]{20,}(?![\w-])/g,
    /(?<![\w-])sk-[A-Za-z0-9_-]{20,}(?![\w-])/g,
    /(?<![\w-])[spr]k_(?:live|test)_[A-Za-z0-9]{16,}(?![\w-])/g,
    /(?<![\w-])AKIA[0-9A-Z]{16}(?![\w-])/g,
    /(?<![\w-])xox[abprs]-[A-Za-z0-9-]{10,}(?![\w-])/g,
    /(?<![\w-])AIza[0-9A-Za-z_-]{35}(?![\w-])/g,
    /(?<![\w-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?![\w-])/g,
  ];
  // The value after "Bearer". A plain word there ("Bearer authentication") is not a token.
  const BEARER = /\bBearer\s+([A-Za-z0-9._~+/-]{8,}=*)/gi;

  // Four groups of four (one more group of three for 19 digits), the 4-6-5 layout of a 15-digit
  // card, or the digits written without gaps.
  const CARDS = [
    /(?<![\d-])\d{4}([ -])\d{4}\1\d{4}\1\d{4}(?:\1\d{3})?(?![\d-])/g,
    /(?<![\d-])\d{4}([ -])\d{6}\1\d{5}(?![\d-])/g,
    /(?<![\d-])\d{13,19}(?!\d)/g,
  ];
  const CARD_LENGTHS = new Set([13, 14, 15, 16, 19]);

  const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
  const IPV4 = new RegExp(`(?<!\\d|\\d\\.)(?:${OCTET}\\.){3}${OCTET}(?!\\d|\\.\\d)`, "g");
  // A label may stand right before it ("addr:2001:db8::1") and a colon right after it.
  const IPV6_CANDIDATE = /(?<!\w|(?<![G-Zg-z]):)[0-9A-Fa-f:]{2,40}(?![\w:])/g;

  // An international number (+84 …, (+84) …, +44 (0)20 …), a number with an area code in brackets
  // ((028) …) or a national number starting with 0, with spaces, dots or dashes between the
  // digits. Two numbers may be split by a slash. When another whole number follows after a space,
  // the shorter match that stops before it is taken.
  const PHONE = new RegExp(
    [
      "(?<![\\w+.-]|(?<!\\d{3})\\/)",
      "(?:\\(?\\+\\d{1,3}\\)?[ .-]?(?:\\(\\d{1,4}\\)[ .-]?)?|\\(0\\d{1,3}\\)[ .-]?|0)\\d",
      "(?:(?:[ .-]?\\d){5,12}(?= +(?:0\\d{8}|0\\d{2,3}[ .-]\\d{3}[ .-]\\d{3}|\\+\\d))",
      "|(?:[ .-]?\\d){5,12}(?![\\w-]|\\.\\d|\\/(?! ?[0+]\\d)))",
    ].join(""),
    "g",
  );
  // "05.12.2026 08" of a date with its time is no phone number.
  const STARTS_WITH_DATE = /^\d{2}([.-])\d{2}\1(?:19|20)\d{2}(?!\d)/;

  const digitsOf = (text) => text.replace(/\D/g, "");

  function passesLuhn(digits) {
    let sum = 0;
    for (let index = 0; index < digits.length; index += 1) {
      let digit = Number(digits[digits.length - 1 - index]);
      if (index % 2 === 1) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
    }
    return sum % 10 === 0;
  }

  function isIpv6(text) {
    if ((text.match(/:/g) || []).length < 2) return false;
    const halves = text.split("::");
    if (halves.length > 2) return false;
    const groups = halves.flatMap((half) => (half ? half.split(":") : []));
    if (!groups.length || !groups.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group))) return false;
    return halves.length === 2 ? groups.length < 8 : groups.length === 8;
  }

  const CHECKS = {
    email: { patterns: [EMAIL] },
    token: { patterns: TOKENS },
    bearer: {
      patterns: [BEARER],
      keep: (text) => /\d/.test(text) || text.length >= 20,
      type: "token",
    },
    card: {
      patterns: CARDS,
      keep: (text) => {
        const digits = digitsOf(text);
        return CARD_LENGTHS.has(digits.length) && passesLuhn(digits);
      },
    },
    ip: { patterns: [IPV4] },
    ipv6: {
      patterns: [IPV6_CANDIDATE],
      trim: (text) => text.replace(/([^:]):$/, "$1"),
      keep: isIpv6,
      type: "ip",
    },
    phone: {
      patterns: [PHONE],
      keep: (text) => {
        if (STARTS_WITH_DATE.test(text)) return false;
        const count = digitsOf(text).length;
        return count >= 9 && count <= 15;
      },
    },
  };

  const CHECKS_OF = { ip: ["ip", "ipv6"], token: ["token", "bearer"] };

  function matchesOf(text, check) {
    const { patterns, keep, trim } = CHECKS[check];
    const type = CHECKS[check].type || check;
    const matches = [];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        // A pattern with a group finds the group, which ends the match.
        const found = match[1] !== undefined && check === "bearer" ? match[1] : match[0];
        const start = match.index + match[0].length - found.length;
        const kept = trim ? trim(found) : found;
        if (keep && !keep(kept)) continue;
        matches.push({ start, end: start + kept.length, type });
      }
    }
    return matches;
  }

  // The finds of the asked types in `text`, sorted by position and never overlapping.
  function findSensitive(text, types) {
    if (typeof text !== "string" || !text || !Array.isArray(types)) return [];
    // Pages group digits with no-break spaces and typographic dashes too. Each is one character,
    // so the positions stay those of `text`.
    const plain = text.replace(/[\u00a0\u2007\u2009\u202f]/g, " ").replace(/[\u2010-\u2013]/g, "-");
    const wanted = PRIORITY.filter((type) => types.includes(type));
    const kept = [];
    const taken = new Uint8Array(plain.length);
    for (const check of wanted.flatMap((type) => CHECKS_OF[type] || [type])) {
      for (const match of matchesOf(plain, check)) {
        if (taken.subarray(match.start, match.end).includes(1)) continue;
        taken.fill(1, match.start, match.end);
        kept.push(match);
      }
    }
    return kept.sort((a, b) => a.start - b.start);
  }

  const api = Object.freeze({ SENSITIVE_TYPES, findSensitive });
  scope.RegionSnapSensitive = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
