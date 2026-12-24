const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const projectRoot = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, "manifest.json"), "utf8"));

test("manifest uses MV3 and on-demand injection", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.name, "__MSG_extensionName__");
  assert.deepEqual(manifest.permissions.sort(), ["activeTab", "offscreen", "scripting", "storage"]);
  assert.equal(manifest.content_scripts, undefined);
});

test("all extension entry files exist", () => {
  const requiredFiles = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_ui.page,
    "options.js",
    "options.css",
    "shared.js",
    "geometry.js",
    "annotations.js",
    "sensitive.js",
    "schedule.js",
    "gif.js",
    "content.js",
    "ocr.html",
    "ocr-offscreen.js",
    "ocr-text.js",
    "qr-code.js",
    "overlay.css",
    "popup.js",
    "popup.css",
    "editor.html",
    "editor.js",
    "editor.css",
    "_locales/en/messages.json",
    "_locales/vi/messages.json",
  ];

  for (const file of requiredFiles) {
    assert.equal(fs.existsSync(path.join(projectRoot, file)), true, `${file} is missing`);
  }
});

test("every keyboard command is known to the shared contract and has a description", () => {
  const shared = require("../shared.js");
  const english = JSON.parse(
    fs.readFileSync(path.join(projectRoot, "_locales/en/messages.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(manifest.commands).sort(), Object.keys(shared.COMMAND_TO_MESSAGE));
  for (const [name, command] of Object.entries(manifest.commands)) {
    assert.equal(command.suggested_key.default, shared.DEFAULT_SHORTCUTS[name]);
    const key = /^__MSG_(.+)__$/.exec(command.description)?.[1];
    assert.ok(key && english[key]?.message, `${name} has no description`);
  }
});
