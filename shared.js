/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
((scope) => {
  const MESSAGE = Object.freeze({
    CAPTURE_FULL_PAGE: "CAPTURE_FULL_PAGE",
    CAPTURE_TAB: "CAPTURE_TAB",
    DO_CAPTURE: "DO_CAPTURE",
    GET_ACTIVE_STATUS: "GET_ACTIVE_STATUS",
    OPEN_QR_LINK: "OPEN_QR_LINK",
    PING: "PING",
    READ_IMAGE_TEXT: "READ_IMAGE_TEXT",
    READ_QR_CODE: "READ_QR_CODE",
    RECAPTURE_REGION: "RECAPTURE_REGION",
    RECOGNIZE_TEXT: "RECOGNIZE_TEXT",
    REMEMBER_REGION: "REMEMBER_REGION",
    RUN_COMMAND: "RUN_COMMAND",
    START_PICKING: "START_PICKING",
  });

  // Messages for the offscreen document carry this target, so the popup, the options page and
  // the editor, which hear every runtime message too, leave them alone.
  const OFFSCREEN_TARGET = "region-snap-ocr";

  const STATE = Object.freeze({
    DRAGGING: "dragging",
    HOVERING: "hovering",
    IDLE: "idle",
    LOCKED: "locked",
    UNSUPPORTED: "unsupported",
  });

  const COMMAND_TO_MESSAGE = Object.freeze({
    "capture-full-page": MESSAGE.CAPTURE_FULL_PAGE,
    "capture-region": MESSAGE.DO_CAPTURE,
    "recapture-region": MESSAGE.RECAPTURE_REGION,
    "toggle-picker": MESSAGE.START_PICKING,
  });

  const DEFAULT_SHORTCUTS = Object.freeze({
    "capture-full-page": "Alt+Shift+F",
    "capture-region": "Alt+Shift+C",
    "recapture-region": "Alt+Shift+L",
    "toggle-picker": "Alt+Shift+S",
  });

  const SETTINGS_KEY = "settings";
  // The colour last picked in the overlay's toolbar, kept apart from the settings page's
  // settings, which that page writes whole.
  const MARK_COLOR_KEY = "markColor";
  // The highlighter keeps its own colour, yellow until another is picked for it.
  const HIGHLIGHT_COLOR_KEY = "highlightColor";

  const IMAGE_FORMATS = Object.freeze({
    png: Object.freeze({ extension: "png", mime: "image/png" }),
    jpeg: Object.freeze({ extension: "jpg", mime: "image/jpeg" }),
    webp: Object.freeze({ extension: "webp", mime: "image/webp" }),
  });

  const CAPTURE_ACTIONS = Object.freeze(["download", "copy"]);

  // Seconds counted down before a region is captured; 0 captures at once.
  const CAPTURE_DELAYS = Object.freeze([0, 3, 5, 10]);

  // A burst takes this many shots, this many seconds apart (never closer than Chrome allows).
  const BURST_COUNTS = Object.freeze([3, 5, 10, 20]);
  const BURST_INTERVALS = Object.freeze([1, 2, 5]);
  // Capturing on change stops by itself after this many shots.
  const WATCH_LIMITS = Object.freeze([5, 10, 25, 50]);

  // The beautify frame puts an export on a padded background. "solid" uses the chosen colour;
  // the others are gradients, drawn from the top-left corner to the bottom-right one.
  const FRAME_GRADIENTS = Object.freeze({
    ocean: Object.freeze(["#38bdf8", "#6366f1"]),
    sunset: Object.freeze(["#fb923c", "#ec4899"]),
    mint: Object.freeze(["#6ee7b7", "#0ea5e9"]),
    dusk: Object.freeze(["#1e293b", "#7c3aed"]),
  });
  const FRAME_BACKGROUNDS = Object.freeze(["solid", ...Object.keys(FRAME_GRADIENTS)]);
  // Padding and corner radius in CSS pixels; the export scales them to its own pixels.
  const FRAME_PADDINGS = Object.freeze([16, 32, 48, 64]);
  const FRAME_RADII = Object.freeze([0, 8, 12, 16, 24]);
  const HEX_COLOR = /^#[0-9a-f]{6}$/i;
  // What the Auto-hide button looks for in the page text; sensitive.js uses the same ids.
  const AUTO_HIDE_TYPES = Object.freeze(["email", "phone", "card", "ip", "token"]);

  const DEFAULT_SETTINGS = Object.freeze({
    autoHideTypes: AUTO_HIDE_TYPES,
    burstCount: 5,
    burstInterval: 1,
    captureDelay: 0,
    defaultAction: "download",
    fileNamePrefix: "region-snap",
    format: "png",
    // Off, so exports stay as they were until the frame is turned on.
    frame: false,
    frameBackground: "ocean",
    frameColor: "#e2e8f0",
    framePadding: 32,
    frameRadius: 12,
    frameShadow: true,
    roundedCorners: true,
    watchLimit: 10,
  });

  const FILE_NAME_PREFIX_MAX_LENGTH = 60;

  // Keeps a prefix usable as a file name on Windows, macOS and Linux.
  function cleanFileNamePrefix(value) {
    if (typeof value !== "string") return DEFAULT_SETTINGS.fileNamePrefix;
    const cleaned = Array.from(value)
      .filter((character) => character.charCodeAt(0) >= 32 && !'<>:"/\\|?*'.includes(character))
      .join("")
      .trim()
      .replace(/^\.+/, "")
      .replace(/[. ]+$/, "")
      .slice(0, FILE_NAME_PREFIX_MAX_LENGTH)
      .trim();
    return cleaned || DEFAULT_SETTINGS.fileNamePrefix;
  }

  // Stored settings are untrusted: an older version, a sync conflict or a hand edit can leave
  // anything there, so every field falls back to its default on its own.
  function normalizeSettings(raw) {
    const value = raw && typeof raw === "object" ? raw : {};
    const pick = (key, allowed) =>
      allowed.includes(value[key]) ? value[key] : DEFAULT_SETTINGS[key];
    const flag = (key) => (typeof value[key] === "boolean" ? value[key] : DEFAULT_SETTINGS[key]);
    return {
      autoHideTypes: Array.isArray(value.autoHideTypes)
        ? AUTO_HIDE_TYPES.filter((type) => value.autoHideTypes.includes(type))
        : [...AUTO_HIDE_TYPES],
      burstCount: pick("burstCount", BURST_COUNTS),
      burstInterval: pick("burstInterval", BURST_INTERVALS),
      captureDelay: CAPTURE_DELAYS.includes(value.captureDelay)
        ? value.captureDelay
        : DEFAULT_SETTINGS.captureDelay,
      defaultAction: CAPTURE_ACTIONS.includes(value.defaultAction)
        ? value.defaultAction
        : DEFAULT_SETTINGS.defaultAction,
      fileNamePrefix: cleanFileNamePrefix(value.fileNamePrefix),
      format: Object.hasOwn(IMAGE_FORMATS, value.format) ? value.format : DEFAULT_SETTINGS.format,
      frame: flag("frame"),
      frameBackground: pick("frameBackground", FRAME_BACKGROUNDS),
      frameColor:
        typeof value.frameColor === "string" && HEX_COLOR.test(value.frameColor)
          ? value.frameColor.toLowerCase()
          : DEFAULT_SETTINGS.frameColor,
      framePadding: pick("framePadding", FRAME_PADDINGS),
      frameRadius: pick("frameRadius", FRAME_RADII),
      frameShadow: flag("frameShadow"),
      roundedCorners:
        typeof value.roundedCorners === "boolean"
          ? value.roundedCorners
          : DEFAULT_SETTINGS.roundedCorners,
      watchLimit: pick("watchLimit", WATCH_LIMITS),
    };
  }

  // `shot` numbers one image of a series; the series shares the date of its first shot.
  function buildFileName(settings, date, shot = "") {
    const pad = (number) => String(number).padStart(2, "0");
    const stamp =
      `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
      `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    const { fileNamePrefix, format } = normalizeSettings(settings);
    const suffix = shot ? `-${shot}` : "";
    return `${fileNamePrefix}-${stamp}${suffix}.${IMAGE_FORMATS[format].extension}`;
  }

  const api = Object.freeze({
    ALLOWED_PROTOCOLS: Object.freeze(["http:", "https:", "file:"]),
    AUTO_HIDE_TYPES,
    BURST_COUNTS,
    BURST_INTERVALS,
    CAPTURE_ACTIONS,
    CAPTURE_DELAYS,
    COMMAND_TO_MESSAGE,
    DEFAULT_SETTINGS,
    DEFAULT_SHORTCUTS,
    FILE_NAME_PREFIX_MAX_LENGTH,
    FRAME_BACKGROUNDS,
    FRAME_GRADIENTS,
    FRAME_PADDINGS,
    FRAME_RADII,
    HIGHLIGHT_COLOR_KEY,
    IMAGE_FORMATS,
    MARK_COLOR_KEY,
    MESSAGE,
    OFFSCREEN_TARGET,
    SETTINGS_KEY,
    STATE,
    WATCH_LIMITS,
    buildFileName,
    normalizeSettings,
  });

  scope.RegionSnapShared = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
