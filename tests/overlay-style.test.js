const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const projectRoot = path.resolve(__dirname, "..");
const contentSource = fs.readFileSync(path.join(projectRoot, "content.js"), "utf8");
const overlaySource = fs.readFileSync(path.join(projectRoot, "overlay.css"), "utf8");

// The overlay resets every inherited style, so a toolbar button without a colour of its own is
// drawn in black on the dark toolbar.
test("every toolbar button has a colour of its own", () => {
  const rules = [
    ...overlaySource.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g),
  ]
    .filter(([, , body]) => /(?:^|[;\s])color:/.test(body))
    .flatMap(([, selectors]) => selectors.split(",").map((selector) => selector.trim()));
  const buttons = [...contentSource.matchAll(/<button class="(region-snap-[a-z-]+)"/g)].map(
    ([, name]) => name,
  );
  assert.ok(buttons.length > 10, "the toolbar buttons were found");
  const swatches = ["region-snap-color"];
  const missing = buttons.filter(
    (name) => !swatches.includes(name) && !rules.includes(`#region-snap-root .${name}`),
  );
  assert.deepEqual(missing, []);
});
