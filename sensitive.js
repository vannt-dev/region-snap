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

  // Known key formats, a JWT, and the value after "Bearer".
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
    /(?<=\bBearer\s+)[A-Za-z0-9._~+/-]{8,}=*/g,
  ];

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
  const IPV6_CANDIDATE = /(?<![\w:])[0-9A-Fa-f:]{2,39}(?![\w:])/g;

  // An international number (+84 …), a number with an area code in brackets ((028) …) or a
  // national number starting with 0, with spaces, dots or dashes between the digits.
  const PHONE =
    /(?<![\w+./-])(?:\+\d{1,3}[ .-]?|\(0\d{1,3}\)[ .-]?|0)\d(?:[ .-]?\d){7,12}(?![\w/-]|\.\d)/g;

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
    card: {
      patterns: CARDS,
      keep: (text) => {
        const digits = digitsOf(text);
        return CARD_LENGTHS.has(digits.length) && passesLuhn(digits);
      },
    },
    ip: { patterns: [IPV4] },
    ipv6: { patterns: [IPV6_CANDIDATE], keep: isIpv6, type: "ip" },
    phone: {
      patterns: [PHONE],
      keep: (text) => {
        const count = digitsOf(text).length;
        return count >= 9 && count <= 15;
      },
    },
  };

  function matchesOf(text, check) {
    const { patterns, keep } = CHECKS[check];
    const type = CHECKS[check].type || check;
    const matches = [];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        if (keep && !keep(match[0])) continue;
        matches.push({ start: match.index, end: match.index + match[0].length, type });
      }
    }
    return matches;
  }

  // The finds of the asked types in `text`, sorted by position and never overlapping.
  function findSensitive(text, types) {
    if (typeof text !== "string" || !text || !Array.isArray(types)) return [];
    const wanted = PRIORITY.filter((type) => types.includes(type));
    const kept = [];
    for (const check of wanted.flatMap((type) => (type === "ip" ? ["ip", "ipv6"] : [type]))) {
      for (const match of matchesOf(text, check)) {
        if (kept.some((other) => match.start < other.end && other.start < match.end)) continue;
        kept.push(match);
      }
    }
    return kept.sort((a, b) => a.start - b.start);
  }

  const api = Object.freeze({ SENSITIVE_TYPES, findSensitive });
  scope.RegionSnapSensitive = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
