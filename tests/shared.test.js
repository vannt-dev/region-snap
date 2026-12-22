const assert = require("node:assert/strict");
const test = require("node:test");

const shared = require("../shared.js");

test("shared communication contract is immutable and internally consistent", () => {
  assert.equal(Object.isFrozen(shared), true);
  assert.equal(Object.isFrozen(shared.MESSAGE), true);
  assert.equal(Object.isFrozen(shared.STATE), true);
  assert.deepEqual(Object.values(shared.COMMAND_TO_MESSAGE).sort(), [
    shared.MESSAGE.CAPTURE_FULL_PAGE,
    shared.MESSAGE.DO_CAPTURE,
    shared.MESSAGE.RECAPTURE_REGION,
    shared.MESSAGE.START_PICKING,
  ]);
  assert.equal(new Set(shared.ALLOWED_PROTOCOLS).size, shared.ALLOWED_PROTOCOLS.length);
});

test("stored settings fall back to defaults field by field", () => {
  assert.deepEqual(shared.normalizeSettings(undefined), shared.DEFAULT_SETTINGS);
  assert.deepEqual(shared.normalizeSettings("garbage"), shared.DEFAULT_SETTINGS);
  assert.deepEqual(
    shared.normalizeSettings({
      captureDelay: 4,
      defaultAction: "upload",
      fileNamePrefix: 42,
      format: "gif",
      roundedCorners: "yes",
      unknown: true,
    }),
    shared.DEFAULT_SETTINGS,
  );
  assert.deepEqual(
    shared.normalizeSettings({ defaultAction: "copy", format: "webp", roundedCorners: false }),
    {
      autoHideTypes: ["email", "phone", "card", "ip", "token"],
      burstCount: 5,
      burstInterval: 1,
      captureDelay: 0,
      defaultAction: "copy",
      fileNamePrefix: "region-snap",
      format: "webp",
      frame: false,
      frameBackground: "ocean",
      frameColor: "#e2e8f0",
      framePadding: 32,
      frameRadius: 12,
      frameShadow: true,
      roundedCorners: false,
      watchLimit: 10,
    },
  );
  // Only the offered delays pass, and only as numbers: a form value arrives as text.
  assert.equal(shared.normalizeSettings({ captureDelay: 5 }).captureDelay, 5);
  assert.equal(shared.normalizeSettings({ captureDelay: "5" }).captureDelay, 0);
  assert.equal(shared.normalizeSettings({ captureDelay: -3 }).captureDelay, 0);
  assert.deepEqual(
    Object.keys(shared.DEFAULT_SHORTCUTS).sort(),
    [...Object.keys(shared.COMMAND_TO_MESSAGE)].sort(),
  );
  // A lookup on the prototype chain must not pass for a format name.
  assert.equal(shared.normalizeSettings({ format: "toString" }).format, "png");
});

test("file name prefixes are safe on every platform", () => {
  const prefix = (value) => shared.normalizeSettings({ fileNamePrefix: value }).fileNamePrefix;
  assert.equal(prefix("  my shot  "), "my shot");
  assert.equal(prefix('a<b>c:d"e/f\\g|h?i*j'), "abcdefghij");
  assert.equal(prefix("../../etc/passwd"), "etcpasswd");
  assert.equal(prefix("tab\there\nnewline"), "tabherenewline");
  assert.equal(prefix("trailing. . "), "trailing");
  assert.equal(prefix("???"), "region-snap");
  assert.equal(prefix(""), "region-snap");
  assert.equal(prefix("ảnh chụp"), "ảnh chụp");
  assert.equal(prefix("x".repeat(200)).length, shared.FILE_NAME_PREFIX_MAX_LENGTH);
});

test("file names carry the prefix, a local timestamp and the format's extension", () => {
  const date = new Date(2026, 0, 5, 9, 7, 3);
  assert.equal(
    shared.buildFileName(shared.DEFAULT_SETTINGS, date),
    "region-snap-20260105-090703.png",
  );
  assert.equal(
    shared.buildFileName({ fileNamePrefix: "shot", format: "jpeg" }, date),
    "shot-20260105-090703.jpg",
  );
  assert.equal(shared.buildFileName({ format: "webp" }, date), "region-snap-20260105-090703.webp");
});

test("burst and capture-on-change settings only take the offered values", () => {
  const settings = shared.normalizeSettings({ burstCount: 10, burstInterval: 2, watchLimit: 25 });
  assert.equal(settings.burstCount, 10);
  assert.equal(settings.burstInterval, 2);
  assert.equal(settings.watchLimit, 25);
  const odd = shared.normalizeSettings({ burstCount: 7, burstInterval: "2", watchLimit: 1e6 });
  assert.equal(odd.burstCount, shared.DEFAULT_SETTINGS.burstCount);
  assert.equal(odd.burstInterval, shared.DEFAULT_SETTINGS.burstInterval);
  assert.equal(odd.watchLimit, shared.DEFAULT_SETTINGS.watchLimit);
  for (const [key, allowed] of [
    ["burstCount", shared.BURST_COUNTS],
    ["burstInterval", shared.BURST_INTERVALS],
    ["watchLimit", shared.WATCH_LIMITS],
  ]) {
    assert.ok(allowed.includes(shared.DEFAULT_SETTINGS[key]), `${key} default is offered`);
  }
});

test("the shots of a series share a timestamp and carry their number", () => {
  const date = new Date(2026, 0, 5, 9, 7, 3);
  assert.equal(
    shared.buildFileName(shared.DEFAULT_SETTINGS, date, "03"),
    "region-snap-20260105-090703-03.png",
  );
  assert.equal(
    shared.buildFileName({ format: "jpeg" }, date, "10"),
    "region-snap-20260105-090703-10.jpg",
  );
});

test("the last mark colour is stored apart from the settings page's settings", () => {
  assert.equal(typeof shared.MARK_COLOR_KEY, "string");
  assert.notEqual(shared.MARK_COLOR_KEY, shared.SETTINGS_KEY);
  assert.equal(Object.hasOwn(shared.normalizeSettings(null), shared.MARK_COLOR_KEY), false);
});

test("the highlighter's colour is stored apart from the other marks' colour", () => {
  assert.equal(typeof shared.HIGHLIGHT_COLOR_KEY, "string");
  assert.notEqual(shared.HIGHLIGHT_COLOR_KEY, shared.MARK_COLOR_KEY);
  assert.notEqual(shared.HIGHLIGHT_COLOR_KEY, shared.SETTINGS_KEY);
});

test("the beautify frame is off by default, so exports stay as they were", () => {
  const settings = shared.normalizeSettings(undefined);
  assert.equal(settings.frame, false);
  assert.ok(shared.FRAME_BACKGROUNDS.includes(settings.frameBackground));
  assert.ok(shared.FRAME_PADDINGS.includes(settings.framePadding));
  assert.ok(shared.FRAME_RADII.includes(settings.frameRadius));
  assert.equal(settings.frameShadow, true);
  assert.match(settings.frameColor, /^#[0-9a-f]{6}$/);
});

test("frame settings only take the offered values, each on its own", () => {
  const chosen = shared.normalizeSettings({
    frame: true,
    frameBackground: "solid",
    frameColor: "#1E293B",
    framePadding: 64,
    frameRadius: 0,
    frameShadow: false,
  });
  assert.deepEqual(
    [
      chosen.frame,
      chosen.frameBackground,
      chosen.frameColor,
      chosen.framePadding,
      chosen.frameRadius,
      chosen.frameShadow,
    ],
    [true, "solid", "#1e293b", 64, 0, false],
  );
  const odd = shared.normalizeSettings({
    frame: "yes",
    frameBackground: "toString",
    frameColor: "red; background: url(x)",
    framePadding: "64",
    frameRadius: 7,
    frameShadow: 1,
  });
  for (const key of [
    "frame",
    "frameBackground",
    "frameColor",
    "framePadding",
    "frameRadius",
    "frameShadow",
  ]) {
    assert.equal(odd[key], shared.DEFAULT_SETTINGS[key], `${key} falls back to its default`);
  }
  for (const value of ["#fff", "#12345g", "1e293b", "#1e293b00", 0x1e293b]) {
    assert.equal(shared.normalizeSettings({ frameColor: value }).frameColor, "#e2e8f0", value);
  }
});

test("every gradient background has its colour stops, and solid uses the chosen colour", () => {
  assert.equal(shared.FRAME_BACKGROUNDS[0], "solid");
  for (const name of shared.FRAME_BACKGROUNDS.slice(1)) {
    const stops = shared.FRAME_GRADIENTS[name];
    assert.ok(Array.isArray(stops) && stops.length >= 2, `${name} has stops`);
    for (const stop of stops) assert.match(stop, /^#[0-9a-f]{6}$/);
  }
  assert.equal(Object.hasOwn(shared.FRAME_GRADIENTS, "solid"), false);
  assert.deepEqual(
    Object.keys(shared.FRAME_GRADIENTS).sort(),
    shared.FRAME_BACKGROUNDS.slice(1).sort(),
  );
});

test("auto-hide covers all five types by default", () => {
  assert.deepEqual(shared.DEFAULT_SETTINGS.autoHideTypes, [
    "email",
    "phone",
    "card",
    "ip",
    "token",
  ]);
  assert.deepEqual(
    shared.normalizeSettings(null).autoHideTypes,
    shared.DEFAULT_SETTINGS.autoHideTypes,
  );
});

test("auto-hide types keep known ids once, in the fixed order", () => {
  const normalize = (autoHideTypes) => shared.normalizeSettings({ autoHideTypes }).autoHideTypes;
  assert.deepEqual(normalize(["ip", "email", "ip", "bogus"]), ["email", "ip"]);
  assert.deepEqual(normalize("email"), shared.DEFAULT_SETTINGS.autoHideTypes);
  assert.deepEqual(normalize([]), []);
});
