import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import QRCode from "qrcode";
import { DIST_DIR, ROOT } from "./project-config.mjs";

const profile = await fs.mkdtemp(path.join(os.tmpdir(), "region-snap-smoke-"));
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html>
    <html style="cursor: wait">
      <body style="margin: 0; padding: 80px; background: #eef4ff">
        <main id="target" style="width: 420px; height: 240px; background: white; border-radius: 18px">
          <h1 style="padding: 32px">Smoke target</h1>
        </main>
      </body>
    </html>`);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const { port } = server.address();
// The image the desktop OCR test reads: four lines of English and Vietnamese text.
const OCR_FIXTURE = await fs.readFile(path.join(ROOT, "tests", "fixtures", "ocr-en-vi.png"));
const OCR_LINES = [
  /Region Snap copies text offline\./,
  /Invoice total: 1,250\.00 USD/,
  /Tiếng Việt có dấu: Xin chào thế giới/,
  /Ảnh chụp màn hình được lưu\./,
];
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  args: [
    `--disable-extensions-except=${DIST_DIR}`,
    `--load-extension=${DIST_DIR}`,
    // No host but the local test server resolves, so text recognition can only work with the
    // files inside the extension: a CDN fallback would fail the run.
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
  ],
});

try {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
  const extensionId = new URL(worker.url()).host;
  const targetPage = await context.newPage();
  await targetPage.goto(`http://127.0.0.1:${port}`);
  await targetPage.addStyleTag({ path: path.join(DIST_DIR, "overlay.css") });
  const client = await context.newCDPSession(targetPage);
  const frameTree = await client.send("Page.getFrameTree");
  const isolatedWorld = await client.send("Page.createIsolatedWorld", {
    frameId: frameTree.frameTree.frame.id,
    worldName: "region-snap-smoke",
  });
  async function evaluateIsolated(expression, awaitPromise = false) {
    const result = await client.send("Runtime.evaluate", {
      contextId: isolatedWorld.executionContextId,
      expression,
      awaitPromise,
    });
    assert.equal(
      result.exceptionDetails,
      undefined,
      result.exceptionDetails?.exception?.description || "isolated-world evaluation failed",
    );
    return result;
  }
  const runtimeSources = await Promise.all(
    [
      "shared.js",
      "geometry.js",
      "annotations.js",
      "sensitive.js",
      "schedule.js",
      "gif.js",
      "content.js",
    ].map((file) => fs.readFile(path.join(DIST_DIR, file), "utf8")),
  );
  const pngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==";
  await evaluateIsolated(`
      globalThis.chrome = {
        i18n: { getMessage: (key) => key },
        runtime: {
          getManifest: () => ({ version: "1.12.0" }),
          onMessage: {
            addListener: (listener) => { globalThis.__regionSnapListener = listener; },
            removeListener: (listener) => {
              if (globalThis.__regionSnapListener === listener) globalThis.__regionSnapListener = null;
            }
          },
          sendMessage: async (message) => {
            // Handed to the real service worker by the test (relayTextRead below).
            if (message.type === "READ_IMAGE_TEXT") {
              return new Promise((resolve) => {
                globalThis.__readTextRequest = { dataUrl: message.dataUrl, resolve };
              });
            }
            // Handed to the real service worker by the test (relayWorkerRequest below).
            if (message.type === "READ_QR_CODE" || message.type === "OPEN_QR_LINK") {
              return new Promise((resolve) => {
                globalThis.__workerRequest = { message, resolve };
              });
            }
            if (message.type === "REMEMBER_REGION") {
              (globalThis.__rememberedRegions ||= []).push(message.region);
              return { ok: true };
            }
            if (message.type !== "CAPTURE_TAB") return { ok: true };
            if (globalThis.__delayCapture) {
              return new Promise((resolve) => {
                globalThis.__resolveCapture = () => resolve({ dataUrl: ${JSON.stringify(pngDataUrl)} });
              });
            }
            if (globalThis.__captureFactory) return { dataUrl: globalThis.__captureFactory() };
            return { dataUrl: globalThis.__captureDataUrl || ${JSON.stringify(pngDataUrl)} };
          }
        }
      };
      ${runtimeSources.join("\n")}
    `);
  await evaluateIsolated(
    `new Promise((resolve) =>
      globalThis.__regionSnapListener({ type: "START_PICKING" }, {}, resolve)
    )`,
    true,
  );
  const overlay = targetPage.locator("#region-snap-root");
  await overlay.waitFor();
  await targetPage.locator("#target").click({ position: { x: 200, y: 120 } });
  await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();
  assert.equal(
    await targetPage.evaluate(
      () => globalThis.document.activeElement?.classList.contains("region-snap-grip") || false,
    ),
    true,
    "move grip should receive focus when a region locks",
  );
  assert.equal(
    await targetPage.evaluate(() => globalThis.document.documentElement.style.cursor),
    "wait",
    "the page cursor should be restored after selection",
  );
  assert.deepEqual(
    await targetPage.evaluate(() => {
      const style = globalThis.getComputedStyle(
        globalThis.document.querySelector(".region-snap-capture"),
      );
      return [style.backgroundColor, style.color];
    }),
    ["rgb(37, 99, 235)", "rgb(255, 255, 255)"],
    "the Capture button keeps its own colours over the toolbar's button reset",
  );

  let downloadCount = 0;
  targetPage.on("download", () => {
    downloadCount += 1;
  });
  await targetPage.evaluate(() =>
    globalThis.document.querySelector(".region-snap-capture").click(),
  );
  await targetPage.waitForTimeout(300);
  assert.equal(downloadCount, 0, "synthetic page clicks must not trigger a capture");

  await evaluateIsolated("globalThis.__delayCapture = true");
  await targetPage.locator(".region-snap-capture").click();
  await evaluateIsolated(
    `new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (typeof globalThis.__resolveCapture === "function") return resolve();
        if (Date.now() >= deadline) return reject(new Error("capture request did not start"));
        globalThis.setTimeout(poll, 10);
      };
      poll();
    })`,
    true,
  );
  await evaluateIsolated(
    `new Promise((resolve) =>
      globalThis.__regionSnapListener({ type: "START_PICKING" }, {}, resolve)
    )`,
    true,
  );
  await evaluateIsolated(`
      globalThis.__delayCapture = false;
      globalThis.__resolveCapture();
    `);
  await targetPage.waitForTimeout(300);
  assert.equal(downloadCount, 0, "a capture from a reset session must be discarded");
  await targetPage.locator('#region-snap-root[data-mode="hovering"]').waitFor();
  await targetPage.locator("#target").click({ position: { x: 200, y: 120 } });
  await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();

  const downloadPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^region-snap-\d{8}-\d{6}\.png$/);
  const downloadPath = await download.path();
  const signature = (await fs.readFile(downloadPath)).subarray(0, 8).toString("hex");
  assert.equal(signature, "89504e470d0a1a0a");

  // Marks: a tool takes the pointer inside the region, draws on a drag, and gives the page
  // back on Escape. The capture then carries the marks at the image's own resolution.
  const root = targetPage.locator("#region-snap-root");
  const region = await targetPage.locator(".region-snap-border").boundingBox();
  const at = (fx, fy) => ({ x: region.x + region.width * fx, y: region.y + region.height * fy });
  const drag = async (from, to) => {
    await targetPage.mouse.move(from.x, from.y);
    await targetPage.mouse.down();
    await targetPage.mouse.move(to.x, to.y, { steps: 4 });
    await targetPage.mouse.up();
  };
  const tool = (name) => targetPage.locator(`.region-snap-tool[data-tool="${name}"]`);

  assert.equal(await root.getAttribute("data-tool"), "none");
  assert.equal(await targetPage.locator(".region-snap-undo").isDisabled(), true);
  await tool("arrow").click();
  assert.equal(await root.getAttribute("data-tool"), "arrow");
  assert.equal(await tool("arrow").getAttribute("aria-pressed"), "true");
  await drag(at(0.2, 0.25), at(0.6, 0.25));
  assert.equal(await targetPage.locator(".region-snap-mark-svg line").count(), 1);
  assert.equal(await targetPage.locator(".region-snap-mark-svg polygon").count(), 1);

  await tool("box").click();
  await drag(at(0.1, 0.6), at(0.3, 0.9));
  assert.equal(await targetPage.locator(".region-snap-mark-svg rect").count(), 1);

  await tool("hide").click();
  await drag(at(0.5, 0.6), at(0.9, 0.9));
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 1);
  await drag(at(0.05, 0.05), at(0.06, 0.06));
  assert.equal(
    await targetPage.locator(".region-snap-hide").count(),
    1,
    "a drag of a few pixels must not leave a mark",
  );
  await drag(at(0.4, 0.1), at(0.45, 0.2));
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 2);
  await targetPage.keyboard.press("Control+z");
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 1, "Ctrl+Z undoes a mark");

  await targetPage.keyboard.press("Escape");
  assert.equal(await root.getAttribute("data-tool"), "none");
  assert.equal(await root.getAttribute("data-mode"), "locked", "Escape only puts the tool down");
  await drag(at(0.2, 0.45), at(0.6, 0.45));
  assert.equal(
    await targetPage.locator(".region-snap-mark-svg line").count(),
    1,
    "without a tool a drag belongs to the page",
  );

  // A white screenshot with one black column inside the hidden area, the size of the viewport.
  const viewport = targetPage.viewportSize();
  const stripeX = Math.round(at(0.7, 0).x);
  await evaluateIsolated(`(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = ${viewport.width};
    canvas.height = ${viewport.height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000000";
    context.fillRect(${stripeX}, 0, 2, canvas.height);
    globalThis.__captureDataUrl = canvas.toDataURL("image/png");
  })()`);
  const markedPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const marked = await markedPromise;
  const markedBase64 = (await fs.readFile(await marked.path())).toString("base64");
  await evaluateIsolated("globalThis.__captureDataUrl = null");
  const probes = {
    arrow: at(0.4, 0.25),
    boxEdge: at(0.1, 0.75),
    boxInside: at(0.2, 0.75),
    hiddenStripe: { x: stripeX + 1, y: at(0, 0.75).y },
    visibleStripe: { x: stripeX + 1, y: at(0, 0.4).y },
  };
  const pixels = await targetPage.evaluate(
    async ({ base64, points, origin }) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const result = { width: bitmap.width, height: bitmap.height };
      for (const [name, point] of Object.entries(points)) {
        result[name] = Array.from(
          context.getImageData(Math.round(point.x - origin.x), Math.round(point.y - origin.y), 1, 1)
            .data,
        );
      }
      return result;
    },
    { base64: markedBase64, points: probes, origin: { x: region.x, y: region.y } },
  );
  assert.equal(pixels.width, Math.round(region.width));
  assert.equal(pixels.height, Math.round(region.height));
  assert.deepEqual(pixels.arrow, [239, 68, 68, 255], "the arrow is drawn in the image");
  assert.deepEqual(pixels.boxEdge, [239, 68, 68, 255], "the box outline is drawn in the image");
  assert.deepEqual(pixels.boxInside, [255, 255, 255, 255], "a box is an outline, not a fill");
  assert.deepEqual(pixels.visibleStripe, [0, 0, 0, 255], "outside the hidden area nothing changes");
  assert.ok(
    pixels.hiddenStripe[0] > 150 && pixels.hiddenStripe[0] < 255,
    `the hidden area must average the stripe away, got ${pixels.hiddenStripe}`,
  );

  await targetPage.locator(".region-snap-undo").click();
  await targetPage.locator(".region-snap-undo").click();
  await targetPage.locator(".region-snap-undo").click();
  assert.equal(await targetPage.locator(".region-snap-undo").isDisabled(), true);
  assert.equal(await targetPage.locator(".region-snap-mark-svg > *").count(), 0);
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 0);

  // Numbered steps: each click drops the next number, and after an undo the numbering carries
  // on from the steps that are left.
  const click = (point) => targetPage.mouse.click(point.x, point.y);
  const stepNumbers = () => targetPage.locator(".region-snap-mark-svg text").allTextContents();
  await tool("step").click();
  for (const fx of [0.15, 0.3, 0.45]) await click(at(fx, 0.3));
  assert.deepEqual(await stepNumbers(), ["1", "2", "3"]);
  await targetPage.locator(".region-snap-undo").click();
  assert.deepEqual(await stepNumbers(), ["1", "2"]);
  await click(at(0.6, 0.3));
  assert.deepEqual(await stepNumbers(), ["1", "2", "3"], "undo hands the last number back");

  // Text: a click opens a note, Escape drops it, Enter keeps it, Shift+Enter adds a line, and
  // none of the typing reaches the page.
  await targetPage.evaluate(() => {
    globalThis.__pageKeys = 0;
    globalThis.addEventListener("keydown", () => (globalThis.__pageKeys += 1));
  });
  await tool("text").click();
  const editorBox = targetPage.locator(".region-snap-text-editor");
  const notes = targetPage.locator(".region-snap-text");
  await click(at(0.1, 0.6));
  await editorBox.waitFor();
  await targetPage.keyboard.type("Draft");
  await targetPage.keyboard.press("Escape");
  assert.equal(await editorBox.count(), 0, "Escape closes the note");
  assert.equal(await notes.count(), 0, "a cancelled note is not kept");
  assert.equal(await root.getAttribute("data-tool"), "text", "Escape only cancels the typing");
  assert.equal(await root.getAttribute("data-mode"), "locked");

  await targetPage.locator(".region-snap-text-size").click();
  assert.equal(
    await targetPage.locator(".region-snap-text-size").getAttribute("data-size"),
    "large",
  );
  await click(at(0.1, 0.6));
  await editorBox.waitFor();
  await targetPage.keyboard.type("Hello");
  await targetPage.keyboard.press("Shift+Enter");
  await targetPage.keyboard.type("World");
  await targetPage.keyboard.press("Enter");
  assert.equal(await editorBox.count(), 0, "Enter keeps the note");
  assert.deepEqual(await notes.allTextContents(), ["Hello\nWorld"]);
  assert.match(await notes.getAttribute("style"), /28px/, "the note has the large size");
  assert.equal(await targetPage.evaluate(() => globalThis.__pageKeys), 0, "typing stays out");

  const noteBefore = await notes.boundingBox();
  await drag(
    { x: noteBefore.x + 5, y: noteBefore.y + 5 },
    { x: noteBefore.x + 35, y: noteBefore.y + 15 },
  );
  const noteAfter = await notes.boundingBox();
  assert.ok(Math.abs(noteAfter.x - noteBefore.x - 30) < 1, "a dragged note moves");
  assert.ok(Math.abs(noteAfter.y - noteBefore.y - 10) < 1);
  assert.equal(await editorBox.count(), 0, "a drag does not open the note");
  await click({ x: noteAfter.x + 5, y: noteAfter.y + 5 });
  await editorBox.waitFor();
  assert.equal(await editorBox.inputValue(), "Hello\nWorld");
  await targetPage.keyboard.type("!");
  await targetPage.keyboard.press("Enter");
  assert.deepEqual(await notes.allTextContents(), ["Hello\nWorld!"], "a click edits the note");

  // The note and the steps are drawn into the image at its own resolution.
  await evaluateIsolated(`(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = ${viewport.width};
    canvas.height = ${viewport.height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    globalThis.__captureDataUrl = canvas.toDataURL("image/png");
  })()`);
  const noteBox = await notes.boundingBox();
  const annotatedPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const annotated = await annotatedPromise;
  const annotatedBase64 = (await fs.readFile(await annotated.path())).toString("base64");
  await evaluateIsolated("globalThis.__captureDataUrl = null");
  const stepCentre = await targetPage
    .locator(".region-snap-mark-svg circle")
    .first()
    .evaluate((circle) => {
      const bounds = circle.getBoundingClientRect();
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    });
  const annotatedPixels = await targetPage.evaluate(
    async ({ base64, origin, step, note }) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixel = (x, y) =>
        Array.from(
          context.getImageData(Math.round(x - origin.x), Math.round(y - origin.y), 1, 1).data,
        );
      const area = context.getImageData(
        Math.round(note.x - origin.x),
        Math.round(note.y - origin.y),
        Math.round(note.width),
        Math.round(note.height),
      ).data;
      let red = 0;
      for (let index = 0; index < area.length; index += 4) {
        if (area[index] > 200 && area[index + 1] < 120 && area[index + 2] < 120) red += 1;
      }
      return { stepRing: pixel(step.x + 8, step.y), stepOutside: pixel(step.x + 20, step.y), red };
    },
    {
      base64: annotatedBase64,
      origin: { x: region.x, y: region.y },
      step: stepCentre,
      note: noteBox,
    },
  );
  assert.deepEqual(annotatedPixels.stepRing, [239, 68, 68, 255], "the step circle is in the image");
  assert.deepEqual(annotatedPixels.stepOutside, [255, 255, 255, 255], "a step is a small circle");
  assert.ok(annotatedPixels.red > 50, `the note is in the image, ${annotatedPixels.red} red px`);

  await targetPage.keyboard.press("Escape");
  assert.equal(await root.getAttribute("data-tool"), "none");
  for (let left = 4; left > 0; left -= 1) await targetPage.locator(".region-snap-undo").click();
  assert.equal(await targetPage.locator(".region-snap-undo").isDisabled(), true);

  // Colours and the highlighter: the colours show while a tool that uses one is held, the pick
  // is stored for the next page, and a highlight tints the image without hiding what is under it.
  // The highlighter starts yellow and keeps its own colour; the other tools start red.
  await evaluateIsolated(`
    globalThis.__stored = {};
    globalThis.chrome.storage = {
      local: {
        get: async () => ({}),
        set: async (items) => Object.assign(globalThis.__stored, items),
      },
    };
  `);
  const colors = targetPage.locator(".region-snap-colors");
  const swatch = (name) => targetPage.locator(`.region-snap-color[data-color="${name}"]`);
  assert.equal(await colors.isVisible(), false, "no colours without a tool");
  await tool("hide").click();
  assert.equal(await colors.isVisible(), false, "a hidden area has no colour");
  await tool("highlight").click();
  assert.equal(await root.getAttribute("data-tool"), "highlight");
  assert.equal(await colors.isVisible(), true, "the colours show with the highlighter");
  assert.equal(await swatch("yellow").getAttribute("aria-pressed"), "true", "a yellow highlighter");
  assert.equal(await swatch("red").getAttribute("aria-pressed"), "false");
  const stored = async () =>
    JSON.parse((await evaluateIsolated("JSON.stringify(globalThis.__stored)")).result.value);
  const stripeY = Math.round(at(0, 0.3).y);
  await drag(at(0.1, 0.2), at(0.5, 0.4));
  const highlightRect = targetPage.locator(".region-snap-mark-svg rect.region-snap-highlight");
  assert.equal(await highlightRect.count(), 1);
  assert.ok(
    Number(
      await highlightRect.evaluate((element) => globalThis.getComputedStyle(element).fillOpacity),
    ) < 0.6,
    "the highlight is see-through on the page",
  );
  await tool("box").click();
  assert.equal(await swatch("red").getAttribute("aria-pressed"), "true", "a box starts red");
  await swatch("blue").click();
  assert.equal(await swatch("blue").getAttribute("aria-pressed"), "true");
  assert.deepEqual(await stored(), { markColor: "#3b82f6" }, "the colour is remembered");
  await drag(at(0.6, 0.6), at(0.9, 0.9));
  assert.equal(await targetPage.locator(".region-snap-mark-svg rect").count(), 2);
  await tool("highlight").click();
  assert.equal(
    await swatch("yellow").getAttribute("aria-pressed"),
    "true",
    "picking blue for a box leaves the highlighter yellow",
  );

  // A white screenshot with one black row of "text" running through the highlight.
  await evaluateIsolated(`(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = ${viewport.width};
    canvas.height = ${viewport.height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000000";
    context.fillRect(0, ${stripeY}, canvas.width, 6);
    globalThis.__captureDataUrl = canvas.toDataURL("image/png");
  })()`);
  const colouredPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const coloured = await colouredPromise;
  const colouredBase64 = (await fs.readFile(await coloured.path())).toString("base64");
  await evaluateIsolated("globalThis.__captureDataUrl = null");
  const colourProbes = {
    highlight: at(0.3, 0.25),
    textUnderHighlight: { x: at(0.3, 0).x, y: stripeY + 3 },
    outsideHighlight: at(0.3, 0.5),
    blueBox: at(0.6, 0.75),
  };
  const colourPixels = await targetPage.evaluate(
    async ({ base64, points, origin }) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const result = {};
      for (const [name, point] of Object.entries(points)) {
        result[name] = Array.from(
          context.getImageData(Math.round(point.x - origin.x), Math.round(point.y - origin.y), 1, 1)
            .data,
        );
      }
      return result;
    },
    { base64: colouredBase64, points: colourProbes, origin: { x: region.x, y: region.y } },
  );
  // Yellow (250, 204, 21) at 35% over white is about (253, 237, 173).
  const [hr, hg, hb] = colourPixels.highlight;
  assert.ok(
    hr > 240 && hg > 225 && hg < 250 && hb > 150 && hb < 195,
    `the highlight tints the image yellow, got ${colourPixels.highlight}`,
  );
  assert.ok(
    colourPixels.textUnderHighlight.slice(0, 3).every((channel) => channel < 120),
    `the text under a highlight stays dark, got ${colourPixels.textUnderHighlight}`,
  );
  assert.deepEqual(colourPixels.outsideHighlight, [255, 255, 255, 255]);
  assert.deepEqual(colourPixels.blueBox, [59, 130, 246, 255], "the box is drawn in blue");

  // A colour picked with the highlighter held is the highlighter's alone.
  await swatch("green").click();
  assert.deepEqual(await stored(), { markColor: "#3b82f6", highlightColor: "#22c55e" });
  await tool("arrow").click();
  assert.equal(await swatch("blue").getAttribute("aria-pressed"), "true", "the arrow stays blue");

  await targetPage.keyboard.press("Escape");
  await targetPage.locator(".region-snap-undo").click();
  await targetPage.locator(".region-snap-undo").click();
  assert.equal(await targetPage.locator(".region-snap-undo").isDisabled(), true);

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const downloadsBeforeCopy = downloadCount;
  await targetPage.locator(".region-snap-copy").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayCopied" }).waitFor();
  const clipboardTypes = await targetPage.evaluate(async () => {
    const items = await globalThis.navigator.clipboard.read();
    return items.flatMap((item) => item.types);
  });
  assert.deepEqual(clipboardTypes, ["image/png"]);
  assert.equal(downloadCount, downloadsBeforeCopy, "a successful copy must not also download");

  // Eyedropper: a click reads the colour of the screenshot's pixel under it, shows its HEX and
  // rgb() and copies the HEX. It draws nothing, Esc puts it down, and I takes it up from the grip.
  const pickedHex = targetPage.locator(".region-snap-picked-hex");
  const readPickedColor = () =>
    targetPage.evaluate(() => globalThis.navigator.clipboard.readText());
  const splitX = Math.round(at(0.5, 0).x);
  await evaluateIsolated(`(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = ${viewport.width};
    canvas.height = ${viewport.height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#123456";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#abcdef";
    context.fillRect(${splitX}, 0, canvas.width - ${splitX}, canvas.height);
    globalThis.__captureDataUrl = canvas.toDataURL("image/png");
  })()`);
  await tool("eyedropper").click();
  assert.equal(await root.getAttribute("data-tool"), "eyedropper");
  assert.equal(
    await targetPage.locator(".region-snap-colors").isVisible(),
    false,
    "the eyedropper takes no mark colour",
  );
  await click(at(0.25, 0.5));
  await pickedHex.filter({ hasText: "#123456" }).waitFor();
  assert.equal(await targetPage.locator(".region-snap-picked-rgb").innerText(), "rgb(18, 52, 86)");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayColorCopied" }).waitFor();
  assert.equal(await readPickedColor(), "#123456", "the HEX is copied by the click");
  await click(at(0.75, 0.5));
  await pickedHex.filter({ hasText: "#abcdef" }).waitFor();
  assert.equal(await targetPage.locator(".region-snap-picked").count(), 1, "one panel at a time");
  await targetPage.locator(".region-snap-picked-copy-rgb").click();
  await targetPage.waitForFunction(
    async () => (await globalThis.navigator.clipboard.readText()) === "rgb(171, 205, 239)",
  );
  assert.equal(await targetPage.locator(".region-snap-undo").isDisabled(), true, "no mark made");
  await targetPage.keyboard.press("Escape");
  assert.equal(await root.getAttribute("data-tool"), "none");
  assert.equal(await targetPage.locator(".region-snap-picked").count(), 0, "Esc closes the panel");
  assert.equal(await root.getAttribute("data-mode"), "locked", "Esc only puts the tool down");
  await targetPage.locator(".region-snap-grip").focus();
  await targetPage.keyboard.press("i");
  assert.equal(await root.getAttribute("data-tool"), "eyedropper", "I takes up the eyedropper");
  await targetPage.keyboard.press("i");
  assert.equal(await root.getAttribute("data-tool"), "none", "and I puts it down again");
  await evaluateIsolated("globalThis.__captureDataUrl = null");

  // Stored settings drive the format, the corners, the file name and the default action.
  const storeSettings = (settings) =>
    evaluateIsolated(`
      globalThis.chrome.storage = {
        local: { get: async () => ({ settings: ${JSON.stringify(settings)} }) }
      };
    `);
  await storeSettings({
    defaultAction: "download",
    fileNamePrefix: "shot",
    format: "jpeg",
    roundedCorners: false,
  });
  const jpegPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const jpeg = await jpegPromise;
  assert.match(jpeg.suggestedFilename(), /^shot-\d{8}-\d{6}\.jpg$/);
  const jpegSignature = (await fs.readFile(await jpeg.path())).subarray(0, 3).toString("hex");
  assert.equal(jpegSignature, "ffd8ff");
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySaved" }).waitFor();

  // The beautify frame: the export sits on a padded background with rounded corners, sized in
  // CSS pixels like the corners. A white screenshot shows where the image ends.
  await evaluateIsolated(`(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = ${viewport.width};
    canvas.height = ${viewport.height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    globalThis.__captureDataUrl = canvas.toDataURL("image/png");
  })()`);
  const framedShot = async (settings, points) => {
    await storeSettings({ defaultAction: "download", ...settings });
    const downloadPromise = targetPage.waitForEvent("download");
    await targetPage.locator(".region-snap-capture").click();
    const base64 = (await fs.readFile(await (await downloadPromise).path())).toString("base64");
    const mime = settings.format === "jpeg" ? "image/jpeg" : "image/png";
    return targetPage.evaluate(
      async ({ data, type, probes }) => {
        const blob = await (await globalThis.fetch(`data:${type};base64,${data}`)).blob();
        const bitmap = await globalThis.createImageBitmap(blob);
        const canvas = globalThis.document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d");
        context.drawImage(bitmap, 0, 0);
        const result = { width: bitmap.width, height: bitmap.height };
        for (const [name, [x, y]] of Object.entries(probes)) {
          const px = x < 0 ? bitmap.width + x : x;
          const py = y < 0 ? bitmap.height + y : y;
          result[name] = Array.from(context.getImageData(px, py, 1, 1).data);
        }
        return result;
      },
      { data: base64, type: mime, probes: points },
    );
  };
  const shotWidth = Math.round(region.width);
  const shotHeight = Math.round(region.height);
  const solid = await framedShot(
    {
      format: "png",
      frame: true,
      frameBackground: "solid",
      frameColor: "#112233",
      framePadding: 32,
      frameRadius: 12,
      frameShadow: false,
    },
    {
      corner: [0, 0],
      cutCorner: [33, 33],
      image: [32 + 6, 32 + Math.round(shotHeight / 2)],
      centre: [32 + Math.round(shotWidth / 2), 32 + Math.round(shotHeight / 2)],
      farCorner: [-1, -1],
    },
  );
  assert.equal(solid.width, shotWidth + 64, "the padding is added on both sides");
  assert.equal(solid.height, shotHeight + 64);
  assert.deepEqual(solid.corner, [17, 34, 51, 255], "the background is the chosen colour");
  assert.deepEqual(solid.farCorner, [17, 34, 51, 255]);
  assert.deepEqual(solid.cutCorner, [17, 34, 51, 255], "the image's corners are rounded");
  assert.deepEqual(solid.image, [255, 255, 255, 255], "the image sits inside the padding");
  assert.deepEqual(solid.centre, [255, 255, 255, 255]);
  const near = (actual, expected, label) =>
    assert.ok(
      expected.every((channel, index) => Math.abs(actual[index] - channel) <= 12),
      `${label}: expected about ${expected}, got ${actual}`,
    );
  const gradient = await framedShot(
    {
      format: "jpeg",
      frame: true,
      frameBackground: "ocean",
      framePadding: 16,
      frameRadius: 0,
      frameShadow: false,
    },
    { start: [0, 0], end: [-1, -1], image: [16 + 4, 16 + 4] },
  );
  assert.equal(gradient.width, shotWidth + 32);
  near(gradient.start, [56, 189, 248], "the gradient starts top left");
  near(gradient.end, [99, 102, 241], "and ends bottom right");
  near(gradient.image, [255, 255, 255], "square corners leave the image whole");
  const shadowed = await framedShot(
    {
      format: "png",
      frame: true,
      frameBackground: "solid",
      frameColor: "#ffffff",
      framePadding: 64,
      frameShadow: true,
    },
    { below: [64 + Math.round(shotWidth / 2), 64 + shotHeight + 6], corner: [0, 0] },
  );
  assert.ok(shadowed.below[0] < 245, `a soft shadow falls below the image, got ${shadowed.below}`);
  assert.deepEqual(shadowed.corner, [255, 255, 255, 255], "the shadow fades out in the padding");
  await evaluateIsolated("globalThis.__captureDataUrl = null");

  await storeSettings({ defaultAction: "copy", format: "jpeg" });
  const downloadsBeforeDefaultCopy = downloadCount;
  await evaluateIsolated(
    `new Promise((resolve) =>
      globalThis.__regionSnapListener({ type: "DO_CAPTURE" }, {}, resolve)
    )`,
    true,
  );
  await targetPage.locator(".region-snap-toast", { hasText: "overlayCopied" }).waitFor();
  assert.equal(
    downloadCount,
    downloadsBeforeDefaultCopy,
    "the default action must copy when the setting says so",
  );

  // A capture delay counts down in the toast; Escape stops it and keeps the region.
  await storeSettings({ captureDelay: 3, defaultAction: "download" });
  const downloadsBeforeCountdown = downloadCount;
  await targetPage.locator(".region-snap-capture").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayCountdown" }).waitFor();
  await targetPage.keyboard.press("Escape");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayCountdownStopped" }).waitFor();
  assert.equal(await root.getAttribute("data-mode"), "locked", "Escape only stops the countdown");
  await targetPage.waitForTimeout(1300);
  assert.equal(downloadCount, downloadsBeforeCountdown, "a stopped countdown must not capture");

  const countdownStart = Date.now();
  const delayedPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  await delayedPromise;
  const waited = Date.now() - countdownStart;
  assert.ok(waited >= 2900, `the capture must wait out the delay, waited ${waited} ms`);

  // Burst: the shots of a series share one timestamp, carry their number, keep the interval
  // from the settings, and always download, even with copy as the default action.
  const seriesFiles = [];
  targetPage.on("download", (item) =>
    seriesFiles.push({ name: item.suggestedFilename(), at: Date.now() }),
  );
  const seriesDownloads = [];
  targetPage.on("download", (item) => seriesDownloads.push(item));
  // Each burst shot is a screen of its own colour, so the GIF's frames can be told apart.
  const burstColours = [
    [220, 38, 38],
    [22, 163, 74],
    [37, 99, 235],
  ];
  await evaluateIsolated(`(() => {
    const colours = ${JSON.stringify(burstColours)};
    let shot = 0;
    globalThis.__captureFactory = () => {
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = ${viewport.width};
      canvas.height = ${viewport.height};
      const context = canvas.getContext("2d");
      context.fillStyle = "rgb(" + colours[Math.min(shot, colours.length - 1)].join(",") + ")";
      shot += 1;
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    };
  })()`);
  // The beautify frame is on for the burst: the shots are framed, the GIF's frames are not.
  await storeSettings({
    burstCount: 3,
    burstInterval: 1,
    defaultAction: "copy",
    watchLimit: 5,
    frame: true,
  });
  const regionSize = (await targetPage.locator(".region-snap-size").innerText())
    .split(/\D+/)
    .filter(Boolean)
    .map(Number);
  await targetPage.locator(".region-snap-burst").click();
  await targetPage.locator('#region-snap-root[data-run="burst"]').waitFor();
  assert.equal(await targetPage.locator(".region-snap-burst").getAttribute("aria-pressed"), "true");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayBurstDone" }).waitFor({
    timeout: 10_000,
  });
  assert.equal(await root.getAttribute("data-run"), "none", "the indicator goes when it is done");
  assert.equal(seriesFiles.length, 3);
  const burstStamp = /^region-snap-(\d{8}-\d{6})-01\.png$/.exec(seriesFiles[0].name)?.[1];
  assert.ok(burstStamp, `unexpected burst file name ${seriesFiles[0].name}`);
  assert.deepEqual(
    seriesFiles.map((file) => file.name),
    ["01", "02", "03"].map((shot) => `region-snap-${burstStamp}-${shot}.png`),
  );
  for (let index = 1; index < seriesFiles.length; index += 1) {
    const gap = seriesFiles[index].at - seriesFiles[index - 1].at;
    assert.ok(gap >= 800, `burst shots keep the interval, gap was ${gap} ms`);
  }
  await evaluateIsolated("globalThis.__captureFactory = null");

  // Save as GIF: the panel offers the burst's shots with the burst's interval as the delay; the
  // GIF it saves is read back with Chromium's own decoder (ImageDecoder), not the encoder's.
  const gifPanel = targetPage.locator(".region-snap-gif");
  await gifPanel.waitFor();
  assert.equal(await gifPanel.locator(".region-snap-gif-delay").inputValue(), "1000");
  assert.equal(await gifPanel.locator(".region-snap-gif-loop").isChecked(), true);
  assert.deepEqual(await gifPanel.locator(".region-snap-gif-scale option").allTextContents(), [
    "100%",
    "75%",
    "50%",
  ]);
  assert.match(await gifPanel.locator(".region-snap-gif-note").innerText(), /overlayGifEstimate/);
  const framedSize = await targetPage.evaluate(
    async (data) => {
      const bytes = Uint8Array.from(globalThis.atob(data), (character) => character.charCodeAt(0));
      const bitmap = await globalThis.createImageBitmap(new globalThis.Blob([bytes]));
      return { width: bitmap.width, height: bitmap.height };
    },
    (await fs.readFile(await seriesDownloads[0].path())).toString("base64"),
  );
  await gifPanel.locator(".region-snap-gif-delay").fill("250");
  await gifPanel.locator(".region-snap-gif-scale").selectOption("50");
  const gifPromise = targetPage.waitForEvent("download");
  await gifPanel.locator(".region-snap-gif-save").click();
  const gifDownload = await gifPromise;
  assert.equal(gifDownload.suggestedFilename(), `region-snap-${burstStamp}.gif`);
  await targetPage.locator(".region-snap-toast", { hasText: "overlayGifSaved" }).waitFor();
  assert.equal(await gifPanel.count(), 0, "the panel closes once the GIF is saved");
  const gifBytes = await fs.readFile(await gifDownload.path());
  assert.equal(gifBytes.subarray(0, 6).toString("latin1"), "GIF89a");
  const decodedGif = await targetPage.evaluate(async (data) => {
    const bytes = Uint8Array.from(globalThis.atob(data), (character) => character.charCodeAt(0));
    const decoder = new globalThis.ImageDecoder({ data: bytes, type: "image/gif" });
    await decoder.tracks.ready;
    await decoder.completed;
    const track = decoder.tracks.selectedTrack;
    const frames = [];
    for (let frameIndex = 0; frameIndex < track.frameCount; frameIndex += 1) {
      const { image } = await decoder.decode({ frameIndex });
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = image.displayWidth;
      canvas.height = image.displayHeight;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const middle = context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
      const corner = context.getImageData(0, 0, 1, 1).data;
      frames.push({
        width: image.displayWidth,
        height: image.displayHeight,
        duration: image.duration,
        middle: [...middle],
        cornerAlpha: corner[3],
      });
      image.close();
    }
    return { frameCount: track.frameCount, repetitionCount: track.repetitionCount, frames };
  }, gifBytes.toString("base64"));
  assert.equal(decodedGif.frameCount, 3, "one GIF frame per burst shot");
  assert.equal(decodedGif.repetitionCount, Infinity, "the GIF loops forever");
  assert.ok(framedSize.width > regionSize[0], "the saved shots carry the beautify frame");
  for (const [index, frame] of decodedGif.frames.entries()) {
    assert.equal(frame.width, Math.round(regionSize[0] / 2), "50% of the unframed width");
    assert.equal(frame.height, Math.round(regionSize[1] / 2), "50% of the unframed height");
    assert.equal(frame.duration, 250_000, "the edited delay, in microseconds");
    assert.deepEqual(frame.middle, [...burstColours[index], 255], "frames keep the shot order");
    // With the frame on, the shot under it is cut square: the frame, not the GIF, rounds it.
    assert.equal(frame.cornerAlpha, 255, "the GIF frame is the plain, square shot");
  }
  await storeSettings({ burstCount: 3, burstInterval: 1, defaultAction: "copy", watchLimit: 5 });

  // Chromium's decoder also reads what a three-colour burst never reaches: 12-bit codes and
  // tables that fill and clear mid-frame (a noisy frame of 200 exact colours, checked pixel by
  // pixel), and a median-cut frame of far more than 256 colours.
  const largeCheck = await evaluateIsolated(
    `(async () => {
      const size = 320;
      const noisy = new Uint8ClampedArray(size * size * 4);
      const gradient = new Uint8ClampedArray(size * size * 4);
      let state = 11;
      for (let pixel = 0; pixel < size * size; pixel += 1) {
        state = (state * 1103515245 + 12345) & 0x7fffffff;
        const choice = (state >>> 12) % 200;
        noisy.set([(choice * 37) & 255, (choice * 91) & 255, (choice * 53) & 255, 255], pixel * 4);
        const x = pixel % size;
        const y = Math.floor(pixel / size);
        gradient.set([x & 255, y & 255, (x * y) & 255, 255], pixel * 4);
      }
      const encoder = globalThis.RegionSnapGif.createEncoder({ width: size, height: size });
      encoder.addFrame(noisy, 100);
      encoder.addFrame(gradient, 100);
      const decoder = new ImageDecoder({ data: encoder.finish(), type: "image/gif" });
      await decoder.completed;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const read = async (frameIndex) => {
        const { image } = await decoder.decode({ frameIndex });
        const shape = [image.displayWidth, image.displayHeight];
        context.clearRect(0, 0, size, size);
        context.drawImage(image, 0, 0);
        image.close();
        return { shape, data: context.getImageData(0, 0, size, size).data };
      };
      const first = await read(0);
      let mismatches = 0;
      for (let at = 0; at < noisy.length; at += 1) if (first.data[at] !== noisy[at]) mismatches += 1;
      const second = await read(1);
      return JSON.stringify({
        frames: decoder.tracks.selectedTrack.frameCount,
        mismatches,
        shapes: [first.shape, second.shape],
      });
    })()`,
    true,
  );
  assert.deepEqual(JSON.parse(largeCheck.result.value), {
    frames: 2,
    mismatches: 0,
    shapes: [
      [320, 320],
      [320, 320],
    ],
  });

  // Capture on change: a change inside the region is saved once it settles, a quick run of
  // changes is saved once, changes elsewhere are not, and it stops by itself at the limit.
  seriesFiles.length = 0;
  const changeRegion = (text) =>
    targetPage.evaluate((value) => {
      globalThis.document.querySelector("#target h1").textContent = value;
    }, text);
  await targetPage.locator(".region-snap-watch").click();
  await targetPage.locator('#region-snap-root[data-run="watch"]').waitFor();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayWatchArmed" }).waitFor();
  await targetPage.waitForTimeout(800);
  assert.equal(seriesFiles.length, 0, "arming alone saves nothing");
  for (let step = 0; step < 5; step += 1) {
    await changeRegion(`Change ${step}`);
    await targetPage.waitForTimeout(60);
  }
  await targetPage.waitForTimeout(1500);
  assert.equal(seriesFiles.length, 1, "a quick run of changes is saved once");
  assert.match(seriesFiles[0].name, /^region-snap-\d{8}-\d{6}-01\.png$/);
  assert.equal(await targetPage.locator(".region-snap-run").innerText(), "1/5");
  await targetPage.evaluate(() => {
    const outside = globalThis.document.createElement("p");
    outside.textContent = "elsewhere";
    globalThis.document.body.appendChild(outside);
  });
  await targetPage.waitForTimeout(1200);
  assert.equal(seriesFiles.length, 1, "a change outside the region is not saved");
  for (let step = 2; step <= 5; step += 1) {
    await changeRegion(`Change ${step}`);
    await targetPage.waitForTimeout(1200);
  }
  await targetPage.locator(".region-snap-toast", { hasText: "overlayWatchLimit" }).waitFor();
  assert.equal(seriesFiles.length, 5);
  assert.equal(await root.getAttribute("data-run"), "none", "the limit ends the watch");
  await changeRegion("After the limit");
  await targetPage.waitForTimeout(1200);
  assert.equal(seriesFiles.length, 5, "nothing is saved once the watch has ended");

  // Escape stops a watch and keeps the region.
  await targetPage.locator(".region-snap-watch").click();
  await targetPage.locator('#region-snap-root[data-run="watch"]').waitFor();
  await targetPage.keyboard.press("Escape");
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySeriesStopped" }).waitFor();
  assert.equal(await root.getAttribute("data-run"), "none");
  assert.equal(await root.getAttribute("data-mode"), "locked", "Escape only stops the watch");
  await changeRegion("Smoke target");
  await targetPage.waitForTimeout(1200);
  assert.equal(seriesFiles.length, 5, "a stopped watch saves nothing");

  // Full page: the document is photographed a viewport at a time and stitched. Each stub
  // screenshot is filled with a colour that encodes the scroll offset it was taken at.
  await storeSettings({ captureDelay: 0, defaultAction: "download", format: "png" });
  const pageMetrics = await targetPage.evaluate(() => {
    const { document } = globalThis;
    const add = (id, style) => {
      const element = document.createElement("div");
      element.id = id;
      element.style.cssText = style;
      document.body.appendChild(element);
    };
    add("smoke-sticky", "position: sticky; top: 10px; height: 20px; background: #0a0");
    add("smoke-tall", "height: 2000px");
    add("smoke-header", "position: fixed; top: 0; left: 0; width: 100%; height: 30px");
    add("smoke-footer", "position: fixed; bottom: 0; left: 0; width: 100%; height: 30px");
    globalThis.scrollTo(0, 300);
    const page = document.documentElement;
    return { height: page.scrollHeight, width: page.clientWidth, viewport: page.clientHeight };
  });
  const positions = [];
  for (let top = 0; top < pageMetrics.height; top += pageMetrics.viewport) {
    positions.push(Math.min(top, pageMetrics.height - pageMetrics.viewport));
  }
  assert.ok(positions.length >= 3, "the smoke page must need several slices");
  await evaluateIsolated(`
    globalThis.__captureLog = [];
    globalThis.__captureFactory = () => {
      const { document } = globalThis;
      const style = (id) => globalThis.getComputedStyle(document.getElementById(id));
      const top = Math.round(globalThis.scrollY);
      globalThis.__captureLog.push({
        top,
        header: style("smoke-header").visibility,
        footer: style("smoke-footer").visibility,
        sticky: style("smoke-sticky").position,
        overlay: globalThis.getComputedStyle(document.getElementById("region-snap-root")).opacity,
        at: Date.now(),
      });
      const canvas = document.createElement("canvas");
      canvas.width = globalThis.innerWidth;
      canvas.height = globalThis.innerHeight;
      const context = canvas.getContext("2d");
      context.fillStyle = "rgb(" + (top >> 8) + "," + (top & 255) + ",100)";
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    };
  `);
  const fullPagePromise = targetPage.waitForEvent("download");
  await evaluateIsolated(
    `new Promise((resolve) =>
      globalThis.__regionSnapListener({ type: "CAPTURE_FULL_PAGE" }, {}, resolve)
    )`,
    true,
  );
  const fullPage = await fullPagePromise;
  const fullPageBase64 = (await fs.readFile(await fullPage.path())).toString("base64");
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySaved" }).waitFor();
  const captureLog = JSON.parse(
    (await evaluateIsolated("JSON.stringify(globalThis.__captureLog)")).result.value,
  );
  await evaluateIsolated("globalThis.__captureFactory = null");
  const lastSlice = positions.length - 1;
  assert.deepEqual(
    captureLog.map((entry) => entry.top),
    positions,
    "one screenshot per viewport, the last flush with the page bottom",
  );
  assert.deepEqual(
    captureLog.map((entry) => entry.header),
    positions.map((_top, index) => (index === 0 ? "visible" : "hidden")),
    "a fixed header belongs to the first slice only",
  );
  assert.deepEqual(
    captureLog.map((entry) => entry.footer),
    positions.map((_top, index) => (index === lastSlice ? "visible" : "hidden")),
    "a fixed footer belongs to the last slice only",
  );
  assert.ok(
    captureLog.every((entry) => entry.sticky === "relative" && entry.overlay === "0"),
    "sticky elements sit in the flow and the overlay is hidden in every slice",
  );
  for (let index = 1; index < captureLog.length; index += 1) {
    const gap = captureLog[index].at - captureLog[index - 1].at;
    assert.ok(gap >= 550, `slices must respect Chrome's capture quota, gap was ${gap} ms`);
  }
  const sliceColour = (top) => [top >> 8, top & 255, 100, 255];
  const fullPagePixels = await targetPage.evaluate(
    async ({ base64, rows }) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return {
        width: bitmap.width,
        height: bitmap.height,
        rows: rows.map((y) => Array.from(context.getImageData(10, y, 1, 1).data)),
      };
    },
    {
      base64: fullPageBase64,
      rows: [5, pageMetrics.viewport + 5, positions[lastSlice] - 5, pageMetrics.height - 5],
    },
  );
  assert.equal(fullPagePixels.width, pageMetrics.width, "the scrollbar is not part of the image");
  assert.equal(fullPagePixels.height, pageMetrics.height);
  assert.deepEqual(fullPagePixels.rows, [
    sliceColour(positions[0]),
    sliceColour(positions[1]),
    sliceColour(positions[lastSlice - 1]),
    sliceColour(positions[lastSlice]),
  ]);
  assert.deepEqual(
    await targetPage.evaluate(() => {
      const style = (id) => globalThis.getComputedStyle(globalThis.document.getElementById(id));
      return {
        scrollY: globalThis.scrollY,
        header: style("smoke-header").visibility,
        footer: style("smoke-footer").visibility,
        sticky: style("smoke-sticky").position,
        inline: globalThis.document.getElementById("smoke-sticky").style.cssText,
      };
    }),
    {
      scrollY: 300,
      header: "visible",
      footer: "visible",
      sticky: "sticky",
      inline: "position: sticky; top: 10px; height: 20px; background: rgb(0, 170, 0);",
    },
    "the page is put back as it was",
  );
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached", timeout: 6000 });

  // Scrolling capture. With nothing that scrolls under the region it says so and does nothing.
  const startPicking = () =>
    evaluateIsolated(
      `new Promise((resolve) =>
        globalThis.__regionSnapListener({ type: "START_PICKING" }, {}, resolve)
      )`,
      true,
    );
  await targetPage.evaluate(() => globalThis.scrollTo(0, 0));
  await startPicking();
  await targetPage.locator("#target").click({ position: { x: 200, y: 120 } });
  await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();
  const downloadsBeforeNothing = downloadCount;
  await targetPage.locator(".region-snap-scroll").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayScrollNothing" }).waitFor();
  assert.equal(downloadCount, downloadsBeforeNothing);

  // Each stub screenshot is filled with a colour that encodes the scroll offset it was taken
  // at, read from the panel or from the page, and notes what the page looked like.
  const encodeScroll = (source) => `
    globalThis.__captureLog = [];
    globalThis.__captureFactory = () => {
      const { document } = globalThis;
      const style = (id) => globalThis.getComputedStyle(document.getElementById(id));
      const top = Math.round(${source});
      globalThis.__captureLog.push({
        top,
        header: style("smoke-header").visibility,
        sticky: style("smoke-sticky").position,
        panelHead: document.getElementById("smoke-panel-head")
          ? style("smoke-panel-head").position
          : null,
        overlay: globalThis.getComputedStyle(document.getElementById("region-snap-root")).opacity,
        at: Date.now(),
      });
      const canvas = document.createElement("canvas");
      canvas.width = globalThis.innerWidth;
      canvas.height = globalThis.innerHeight;
      const context = canvas.getContext("2d");
      context.fillStyle = "rgb(" + (top >> 8) + "," + (top & 255) + ",100)";
      context.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    };
  `;
  const plannedPositions = (start, end, windowHeight, maxScroll) => {
    const result = [];
    for (let top = Math.min(start, maxScroll); ; top = Math.min(top + windowHeight, maxScroll)) {
      if (result.at(-1) === top) break;
      result.push(top);
      if (top + windowHeight >= end) break;
    }
    return result;
  };
  const readRows = (base64, x, rows) =>
    targetPage.evaluate(
      async ({ data, column, ys }) => {
        const blob = await (await globalThis.fetch(`data:image/png;base64,${data}`)).blob();
        const bitmap = await globalThis.createImageBitmap(blob);
        const canvas = globalThis.document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d");
        context.drawImage(bitmap, 0, 0);
        return {
          width: bitmap.width,
          height: bitmap.height,
          rows: ys.map((y) => Array.from(context.getImageData(column, y, 1, 1).data)),
        };
      },
      { data: base64, column: x, ys: rows },
    );
  const readLog = async () =>
    JSON.parse((await evaluateIsolated("JSON.stringify(globalThis.__captureLog)")).result.value);
  const assertPaced = (log) => {
    for (let index = 1; index < log.length; index += 1) {
      const gap = log[index].at - log[index - 1].at;
      assert.ok(gap >= 550, `slices must respect Chrome's capture quota, gap was ${gap} ms`);
    }
  };

  // (a) A panel that scrolls inside the page, with a sticky heading of its own.
  const panelMetrics = await targetPage.evaluate(() => {
    const { document } = globalThis;
    const panel = document.createElement("div");
    panel.id = "smoke-panel";
    panel.style.cssText = "height: 200px; width: 300px; overflow: auto; background: #fff";
    panel.innerHTML =
      '<div id="smoke-panel-head" style="position: sticky; top: 0; height: 20px"></div>' +
      '<div id="smoke-panel-body" style="height: 1000px"></div>';
    document.getElementById("target").after(panel);
    panel.scrollTo({ top: 120, behavior: "instant" });
    panel.style.scrollBehavior = "smooth";
    const bounds = panel.getBoundingClientRect();
    return {
      x: bounds.x,
      y: bounds.y,
      scrollHeight: panel.scrollHeight,
      clientHeight: panel.clientHeight,
      clientWidth: panel.clientWidth,
    };
  });
  await startPicking();
  await targetPage.mouse.click(panelMetrics.x + 100, panelMetrics.y + 100);
  await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();
  await evaluateIsolated(encodeScroll('document.getElementById("smoke-panel").scrollTop'));
  const panelPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-scroll").click();
  const panelBase64 = (await fs.readFile(await (await panelPromise).path())).toString("base64");
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySaved" }).waitFor();
  const panelLog = await readLog();
  const panelPositions = plannedPositions(
    0,
    panelMetrics.scrollHeight,
    panelMetrics.clientHeight,
    panelMetrics.scrollHeight - panelMetrics.clientHeight,
  );
  assert.deepEqual(
    panelLog.map((entry) => entry.top),
    panelPositions,
    "one screenshot per panel height, the last flush with the panel's end",
  );
  assert.ok(
    panelLog.every((entry) => entry.panelHead === "relative" && entry.overlay === "0"),
    "the panel's sticky heading sits in the flow and the overlay is hidden",
  );
  assert.ok(
    panelLog.every((entry) => entry.header === "hidden"),
    "fixed elements outside the panel stay out of every slice",
  );
  assertPaced(panelLog);
  const lastPanel = panelPositions.at(-1);
  const panelImage = await readRows(panelBase64, 10, [
    5,
    panelMetrics.clientHeight + 5,
    lastPanel - 5,
    panelMetrics.scrollHeight - 5,
  ]);
  assert.equal(panelImage.width, panelMetrics.clientWidth, "the panel's scrollbar is left out");
  assert.equal(panelImage.height, panelMetrics.scrollHeight, "the whole panel content is there");
  assert.deepEqual(panelImage.rows, [
    sliceColour(panelPositions[0]),
    sliceColour(panelPositions[1]),
    sliceColour(panelPositions.at(-2)),
    sliceColour(lastPanel),
  ]);
  assert.deepEqual(
    await targetPage.evaluate(() => {
      const { document } = globalThis;
      return {
        panel: document.getElementById("smoke-panel").scrollTop,
        page: globalThis.scrollY,
        head: globalThis.getComputedStyle(document.getElementById("smoke-panel-head")).position,
        header: globalThis.getComputedStyle(document.getElementById("smoke-header")).visibility,
      };
    }),
    { panel: 120, page: 0, head: "sticky", header: "visible" },
    "the panel and the page are put back as they were",
  );
  assert.equal(await root.getAttribute("data-mode"), "locked", "the region stays locked");

  // Escape stops a scrolling capture part way: nothing is saved, the region stays, and the
  // panel is scrolled back.
  await evaluateIsolated(encodeScroll('document.getElementById("smoke-panel").scrollTop'));
  const downloadsBeforeStop = downloadCount;
  await targetPage.locator(".region-snap-scroll").click();
  await evaluateIsolated(
    `new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (globalThis.__captureLog.length > 0) return resolve();
        if (Date.now() >= deadline) return reject(new Error("the scrolling capture did not start"));
        globalThis.setTimeout(poll, 10);
      };
      poll();
    })`,
    true,
  );
  await targetPage.keyboard.press("Escape");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayScrollStopped" }).waitFor();
  await targetPage.waitForTimeout(700);
  assert.equal(downloadCount, downloadsBeforeStop, "a stopped scrolling capture saves nothing");
  assert.equal(await root.getAttribute("data-mode"), "locked", "Escape only stops the capture");
  assert.equal(
    await targetPage.evaluate(() => globalThis.document.getElementById("smoke-panel").scrollTop),
    120,
  );

  // (b) An element taller than the window, scrolled by the page itself.
  const tallMetrics = await targetPage.evaluate(() => {
    const { document } = globalThis;
    const tall = document.getElementById("smoke-tall");
    tall.style.background = "#ddd";
    const top = tall.getBoundingClientRect().top + globalThis.scrollY;
    globalThis.scrollTo(0, top - 200);
    const page = document.documentElement;
    return {
      top,
      height: tall.getBoundingClientRect().height,
      scrollY: globalThis.scrollY,
      viewport: page.clientHeight,
      maxScroll: page.scrollHeight - page.clientHeight,
    };
  });
  await startPicking();
  await targetPage.mouse.click(400, 450);
  await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();
  await targetPage.locator(".region-snap-border").waitFor();
  const tallRegion = await targetPage.locator(".region-snap-border").boundingBox();
  await evaluateIsolated(encodeScroll("globalThis.scrollY"));
  const tallPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-scroll").click();
  const tallBase64 = (await fs.readFile(await (await tallPromise).path())).toString("base64");
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySaved" }).waitFor();
  const tallLog = await readLog();
  await evaluateIsolated("globalThis.__captureFactory = null");
  const tallPositions = plannedPositions(
    tallMetrics.top,
    tallMetrics.top + tallMetrics.height,
    tallMetrics.viewport,
    tallMetrics.maxScroll,
  ).map(Math.round);
  assert.deepEqual(
    tallLog.map((entry) => entry.top),
    tallPositions,
  );
  assert.ok(
    tallLog.every(
      (entry) => entry.sticky === "relative" && entry.header === "hidden" && entry.overlay === "0",
    ),
    "sticky elements sit in the flow and fixed ones stay out while the page scrolls",
  );
  assertPaced(tallLog);
  const tallImage = await readRows(tallBase64, 10, [5, tallMetrics.height - 5]);
  assert.equal(tallImage.width, Math.round(tallRegion.width));
  assert.equal(tallImage.height, tallMetrics.height, "the element's full height is there");
  assert.deepEqual(tallImage.rows, [
    sliceColour(tallPositions[0]),
    sliceColour(tallPositions.at(-1)),
  ]);
  assert.equal(
    await targetPage.evaluate(() => globalThis.scrollY),
    tallMetrics.scrollY,
    "the page is scrolled back",
  );
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // Copy text reads the page's own text inside the region, in reading order, and leaves out
  // hidden text, password fields, text clipped by a scrolling box and words outside the region.
  await targetPage.evaluate(() => {
    const { document } = globalThis;
    document.body.style.cssText = "margin: 0; padding: 0; background: #fff";
    document.body.innerHTML = `
      <div style="position: absolute; left: 40px; top: 40px; width: 600px; font: 16px/20px sans-serif">
        <p style="margin: 0">Hello <b>wor</b>ld and <a href="#">links</a></p>
        <p style="margin: 0">Second line</p>
        <p style="margin: 20px 0 0">Tiếng Việt có dấu</p>
        <p style="margin: 0; visibility: hidden">Hidden secret</p>
        <div style="height: 20px; overflow: hidden"><div style="height: 20px">Shown</div><div>Clipped away</div></div>
        <input type="password" value="hunter2" style="display: block; width: 200px; height: 24px">
        <input value="Field value" style="display: block; width: 200px; height: 24px">
      </div>
      <p style="position: absolute; left: 40px; top: 400px; margin: 0">Outside the region</p>
      <div id="text-shadow" style="position: absolute; left: 40px; top: 300px; font: 16px/20px sans-serif"></div>`;
    document.getElementById("text-shadow").attachShadow({ mode: "open" }).innerHTML =
      "<span>From a shadow root</span>";
    globalThis.scrollTo(0, 0);
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const setClipboard = (text) =>
    targetPage.evaluate((value) => globalThis.navigator.clipboard.writeText(value), text);
  // Windows hands clipboard text back with CRLF line ends.
  const readClipboard = async () =>
    (await targetPage.evaluate(() => globalThis.navigator.clipboard.readText())).replace(
      /\r\n/g,
      "\n",
    );
  const selectArea = async (from, to) => {
    await startPicking();
    await targetPage.mouse.move(from.x, from.y);
    await targetPage.mouse.down();
    await targetPage.mouse.move(to.x, to.y, { steps: 6 });
    await targetPage.mouse.up();
    await targetPage.locator('#region-snap-root[data-mode="locked"]').waitFor();
  };
  const expectedText = [
    "Hello world and links",
    "Second line",
    "",
    "Tiếng Việt có dấu",
    "",
    "Shown",
    "",
    "Field value",
    "",
    "From a shadow root",
  ].join("\n");
  const downloadsBeforeText = downloadCount;
  await setClipboard("before");
  await selectArea({ x: 30, y: 30 }, { x: 700, y: 340 });
  await targetPage.locator(".region-snap-copy-text").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayTextCopied" }).waitFor();
  assert.equal(await readClipboard(), expectedText);
  assert.equal(downloadCount, downloadsBeforeText, "Copy text saves no image");
  assert.equal(
    await targetPage.locator('#region-snap-root[data-mode="locked"]').count(),
    1,
    "the region stays after Copy text",
  );

  // T on the grip does the same; without the async clipboard the hidden field is used.
  await setClipboard("before");
  await evaluateIsolated(
    'Object.defineProperty(globalThis.navigator, "clipboard", { value: undefined, configurable: true })',
  );
  await targetPage.locator(".region-snap-grip").focus();
  await targetPage.keyboard.press("t");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayTextCopied" }).waitFor();
  assert.equal(await readClipboard(), expectedText);
  await evaluateIsolated("delete globalThis.navigator.clipboard");
  assert.equal(
    await targetPage.locator(".region-snap-clipboard").count(),
    0,
    "the hidden field is removed",
  );

  // A region with no text leaves the clipboard alone and says so.
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });
  await setClipboard("unchanged");
  await selectArea({ x: 700, y: 450 }, { x: 900, y: 600 });
  await targetPage.locator(".region-snap-grip").focus();
  await targetPage.keyboard.press("t");
  await targetPage.locator(".region-snap-toast", { hasText: "overlayNoTextFound" }).waitFor();
  assert.equal(await readClipboard(), "unchanged");
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // Auto-hide covers sensitive page text in the region with hide marks the user can review:
  // an email, a card number, a token, a field and an email that wraps onto two lines are
  // covered; a date and an email outside the region are not.
  await targetPage.evaluate((token) => {
    const { document } = globalThis;
    document.body.style.cssText = "margin: 0; padding: 0; background: #fff";
    document.body.innerHTML = `
      <div style="position: absolute; left: 40px; top: 40px; width: 600px; font: 16px/20px monospace">
        <p style="margin: 0">Mail <span id="hide-email">jane.doe@example.com</span> today</p>
        <p style="margin: 0">Card 4111 1111 1111 1111 on file</p>
        <p style="margin: 0">Key ${token}</p>
        <p style="margin: 0">Date <span id="hide-date">22/12/2026</span> stays</p>
        <input value="a@b.co" style="display: block; width: 200px; height: 24px">
        <div style="width: 80px; word-break: break-all">ab@example.org</div>
      </div>
      <div id="hide-clipped" style="position: absolute; left: 340px; top: 180px; width: 120px; overflow: hidden; white-space: nowrap; font: 16px/20px monospace">${token}</div>
      <select id="hide-select" style="position: absolute; left: 340px; top: 220px; width: 240px"><option>me@example.com</option></select>
      <p style="position: absolute; left: 40px; top: 400px; margin: 0">outside@example.com</p>
      <p id="hide-edge" style="position: absolute; left: 600px; top: 260px; margin: 0; font: 16px/20px monospace">someone.with.a.long.name@example.com</p>`;
    const shadow = document.createElement("div");
    shadow.style.cssText = "position: absolute; left: 340px; top: 300px";
    shadow.attachShadow({ mode: "open" }).append("shadow@example.com");
    document.body.append(shadow);
    globalThis.scrollTo(0, 0);
  }, "ghp_a1B2a1B2a1B2a1B2a1B2a1B2a1B2a1B2a1B2");
  await selectArea({ x: 30, y: 30 }, { x: 700, y: 340 });
  const autoCovers = targetPage.locator(".region-snap-hide[data-auto]");
  await targetPage.locator(".region-snap-auto-hide").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayAutoHideDone" }).waitFor();
  assert.equal(
    await autoCovers.count(),
    10,
    "email, card, token, field, a wrapped email, a clipped token, a drop-down, shadow text and an email cut by the region's edge",
  );
  const emailBox = await targetPage.locator("#hide-email").boundingBox();
  const coverBoxes = await autoCovers.evaluateAll((covers) =>
    covers.map((cover) => cover.getBoundingClientRect().toJSON()),
  );
  const covering = (box) =>
    coverBoxes.some(
      (cover) =>
        cover.left <= box.x &&
        cover.top <= box.y &&
        cover.right >= box.x + box.width &&
        cover.bottom >= box.y + box.height,
    );
  assert.ok(covering(emailBox), "the email is covered whole");
  assert.ok(
    covering(await targetPage.locator("#hide-clipped").boundingBox()),
    "the part of a clipped token that shows is covered",
  );
  assert.ok(covering(await targetPage.locator("#hide-select").boundingBox()), "the drop-down");
  const edgeBox = await targetPage.locator("#hide-edge").boundingBox();
  assert.ok(covering({ ...edgeBox, width: 700 - edgeBox.x }), "the email up to the region's edge");
  const dateBox = await targetPage.locator("#hide-date").boundingBox();
  const dateCentre = { x: dateBox.x + dateBox.width / 2, y: dateBox.y + dateBox.height / 2 };
  assert.ok(
    coverBoxes.every(
      (cover) =>
        dateCentre.x < cover.left ||
        dateCentre.x > cover.right ||
        dateCentre.y < cover.top ||
        dateCentre.y > cover.bottom,
    ),
    "the date is not covered",
  );
  await targetPage.locator(".region-snap-auto-hide").click();
  assert.equal(await autoCovers.count(), 10, "a second press adds no duplicate covers");
  // With no tool held, a click on an automatic cover removes it.
  await targetPage.mouse.click(emailBox.x + emailBox.width / 2, emailBox.y + emailBox.height / 2);
  assert.equal(await autoCovers.count(), 9, "a click removes one automatic cover");
  assert.equal(
    await targetPage.locator('#region-snap-root[data-mode="locked"]').count(),
    1,
    "the region stays after removing a cover",
  );
  // A cover drawn by hand is still removed only by undo.
  await targetPage.locator('.region-snap-tool[data-tool="hide"]').click();
  await targetPage.mouse.move(400, 300);
  await targetPage.mouse.down();
  await targetPage.mouse.move(460, 330, { steps: 4 });
  await targetPage.mouse.up();
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 10);
  await targetPage.keyboard.press("Control+z");
  assert.equal(await targetPage.locator(".region-snap-hide").count(), 9);
  await targetPage.keyboard.press("Escape");
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // A region without sensitive text says so and adds nothing.
  await selectArea({ x: 700, y: 450 }, { x: 900, y: 600 });
  await targetPage.locator(".region-snap-auto-hide").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayAutoHideNone" }).waitFor();
  assert.equal(await autoCovers.count(), 0);
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // Text from image reads the pixels of the region, here a picture of text the page's own text
  // does not hold. The content script's request goes to the real service worker, which opens
  // the offscreen document and runs the bundled Tesseract on it.
  const relay = await context.newPage();
  await relay.goto(`chrome-extension://${extensionId}/popup.html`);
  const offscreenDocuments = () =>
    relay.evaluate(
      async () =>
        (await globalThis.chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] }))
          .length,
    );
  async function relayTextRead() {
    let dataUrl = "";
    for (let tries = 0; !dataUrl && tries < 200; tries += 1) {
      const { result } = await evaluateIsolated("globalThis.__readTextRequest?.dataUrl || ''");
      dataUrl = result.value;
      if (!dataUrl) await targetPage.waitForTimeout(25);
    }
    assert.ok(dataUrl.startsWith("data:image/png;base64,"), "the region is sent as a PNG");
    const started = Date.now();
    const response = await relay.evaluate(
      (image) => globalThis.chrome.runtime.sendMessage({ type: "READ_IMAGE_TEXT", dataUrl: image }),
      dataUrl,
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    await evaluateIsolated(
      `globalThis.__readTextRequest.resolve(${JSON.stringify(response)});
       globalThis.__readTextRequest = null;`,
    );
    return { response, seconds };
  }
  const fixtureSize = { width: OCR_FIXTURE.readUInt32BE(16), height: OCR_FIXTURE.readUInt32BE(20) };
  await targetPage.evaluate(
    (src) => {
      const { document } = globalThis;
      document.body.style.cssText = "margin: 0; padding: 0; background: #fff";
      document.body.innerHTML = `<img id="text-picture" alt="" src="${src}"
      style="position: absolute; left: 40px; top: 40px">`;
      globalThis.scrollTo(0, 0);
      return document.getElementById("text-picture").decode();
    },
    `data:image/png;base64,${OCR_FIXTURE.toString("base64")}`,
  );
  const screenshot = await targetPage.screenshot();
  await evaluateIsolated(
    `globalThis.__captureDataUrl = ${JSON.stringify(`data:image/png;base64,${screenshot.toString("base64")}`)}`,
  );
  const pictureArea = [
    { x: 30, y: 30 },
    { x: 50 + fixtureSize.width, y: 50 + fixtureSize.height },
  ];
  const downloadsBeforeOcr = downloadCount;
  await setClipboard("before");
  await selectArea(...pictureArea);
  await targetPage.locator(".region-snap-read-text").click();
  const firstRead = await relayTextRead();
  assert.equal(firstRead.response.error, undefined, firstRead.response.error);
  await targetPage.locator(".region-snap-toast", { hasText: "overlayTextCopied" }).waitFor();
  const recognized = await readClipboard();
  for (const line of OCR_LINES) assert.match(recognized, line);
  assert.equal(firstRead.response.lineCount, OCR_LINES.length);
  assert.equal(downloadCount, downloadsBeforeOcr, "Text from image saves no image");
  assert.equal(await targetPage.locator('#region-snap-root[data-capturing="false"]').count(), 1);
  assert.equal(await offscreenDocuments(), 0, "the offscreen document closes after reading");
  console.log(`Text from image read in ${firstRead.seconds} s:\n${recognized}`);

  // Shift+T on the grip does the same.
  await setClipboard("before");
  await targetPage.locator(".region-snap-grip").focus();
  await targetPage.keyboard.press("Shift+T");
  const secondRead = await relayTextRead();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayTextCopied" }).waitFor();
  assert.equal(await readClipboard(), recognized);
  assert.equal(secondRead.response.text, firstRead.response.text);
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // QR code: the region's pixels go to the real service worker, which decodes them with the
  // bundled jsQR. The text is shown as plain text; a web address shows its host and opens in a
  // new tab only on a click, through the worker again.
  async function relayWorkerRequest() {
    let request = null;
    for (let tries = 0; !request && tries < 200; tries += 1) {
      const { result } = await evaluateIsolated(
        "JSON.stringify(globalThis.__workerRequest?.message || null)",
      );
      request = JSON.parse(result.value);
      if (!request) await targetPage.waitForTimeout(25);
    }
    assert.ok(request, "the page asks the service worker");
    const response = await relay.evaluate(
      (message) => globalThis.chrome.runtime.sendMessage(message),
      request,
    );
    await evaluateIsolated(
      `globalThis.__workerRequest.resolve(${JSON.stringify(response)});
       globalThis.__workerRequest = null;`,
    );
    return { request, response };
  }
  async function showPicture(src) {
    await targetPage.evaluate((source) => {
      const { document } = globalThis;
      document.body.style.cssText = "margin: 0; padding: 0; background: #fff";
      document.body.innerHTML = `<img id="qr-picture" alt="" src="${source}"
      style="position: absolute; left: 40px; top: 40px">`;
      globalThis.scrollTo(0, 0);
      return document.getElementById("qr-picture").decode();
    }, src);
    const shot = await targetPage.screenshot();
    await evaluateIsolated(
      `globalThis.__captureDataUrl = ${JSON.stringify(`data:image/png;base64,${shot.toString("base64")}`)}`,
    );
    return targetPage.locator("#qr-picture").boundingBox();
  }
  const qrLink = `http://127.0.0.1:${port}/from-qr?menu=1`;
  const linkBox = await showPicture(await QRCode.toDataURL(qrLink, { margin: 4, scale: 5 }));
  const aroundPicture = (box) => [
    { x: box.x - 10, y: box.y - 10 },
    { x: box.x + box.width + 10, y: box.y + box.height + 10 },
  ];
  const downloadsBeforeQr = downloadCount;
  await setClipboard("before");
  await selectArea(...aroundPicture(linkBox));
  await targetPage.locator(".region-snap-read-qr").click();
  const linkRead = await relayWorkerRequest();
  assert.equal(linkRead.request.type, "READ_QR_CODE");
  assert.ok(linkRead.request.dataUrl.startsWith("data:image/png;base64,"));
  assert.equal(linkRead.response.text, qrLink);
  const qrPanel = targetPage.locator(".region-snap-qr");
  await qrPanel.waitFor();
  assert.equal(await qrPanel.locator(".region-snap-qr-host b").textContent(), `127.0.0.1:${port}`);
  assert.equal(await qrPanel.locator(".region-snap-qr-text").textContent(), qrLink);
  assert.equal(await readClipboard(), "before", "reading a code copies nothing by itself");
  assert.equal(downloadCount, downloadsBeforeQr, "reading a code saves no image");
  await qrPanel.locator(".region-snap-qr-copy").click();
  await targetPage.locator(".region-snap-toast", { hasText: "overlayQrCopied" }).waitFor();
  assert.equal(await readClipboard(), qrLink);
  const openedPromise = context.waitForEvent("page");
  await qrPanel.locator(".region-snap-qr-open").click();
  const openRequest = await relayWorkerRequest();
  assert.deepEqual(openRequest.request, { type: "OPEN_QR_LINK", url: qrLink });
  assert.equal(openRequest.response.ok, true);
  const opened = await openedPromise;
  await opened.waitForLoadState();
  assert.equal(opened.url(), qrLink, "the link opens in a new tab");
  await opened.close();
  // Esc closes the panel first and keeps the region.
  await targetPage.keyboard.press("Escape");
  await qrPanel.waitFor({ state: "detached" });
  assert.equal(await root.getAttribute("data-mode"), "locked");
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // Q on the grip reads a code too. Text that is not a web address, here a script address
  // holding markup, is shown as text with no Open button and nothing of it runs.
  const scriptText = "javascript:alert('<img src=x onerror=alert(1)>')";
  const textBox = await showPicture(await QRCode.toDataURL(scriptText, { margin: 4, scale: 5 }));
  await selectArea(...aroundPicture(textBox));
  await targetPage.locator(".region-snap-grip").focus();
  await targetPage.keyboard.press("q");
  await relayWorkerRequest();
  await qrPanel.waitFor();
  assert.equal(await qrPanel.locator(".region-snap-qr-text").textContent(), scriptText);
  assert.equal(await qrPanel.locator(".region-snap-qr-open").count(), 0);
  assert.equal(await qrPanel.locator(".region-snap-qr-host").count(), 0);
  assert.equal(await qrPanel.locator("img").count(), 0, "decoded text is never markup");
  await qrPanel.locator(".region-snap-qr-close").click();
  await qrPanel.waitFor({ state: "detached" });

  // A region with no code says so.
  await selectArea({ x: 600, y: 400 }, { x: 760, y: 520 });
  await targetPage.locator(".region-snap-read-qr").click();
  const blankRead = await relayWorkerRequest();
  assert.equal(blankRead.response.found, false);
  await targetPage.locator(".region-snap-toast", { hasText: "overlayNoQrFound" }).waitFor();
  assert.equal(await qrPanel.count(), 0);
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });
  await evaluateIsolated("globalThis.__captureDataUrl = null");

  // Recapture last region: a capture is remembered where it sits on the page, kept by the real
  // service worker, and taken again after the page has scrolled, with no selecting. The fake
  // screenshot draws one black box at a fixed place on the page, wherever the page is scrolled.
  const commands = await relay.evaluate(() => globalThis.chrome.commands.getAll());
  assert.equal(
    commands.find((command) => command.name === "recapture-region")?.shortcut,
    "Alt+Shift+L",
    "Chrome gives the recapture command its suggested shortcut",
  );
  await storeSettings({ defaultAction: "download", format: "png", roundedCorners: false });
  await targetPage.evaluate(() => {
    const { document } = globalThis;
    document.body.style.cssText = "margin: 0; padding: 0; background: #fff";
    document.body.innerHTML = '<div style="height: 3000px"></div>';
    globalThis.scrollTo(0, 1000);
  });
  await evaluateIsolated(`
    globalThis.__captureScrolls = [];
    globalThis.__rememberedRegions = [];
    globalThis.__captureFactory = () => {
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = globalThis.innerWidth;
      canvas.height = globalThis.innerHeight;
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#000000";
      context.fillRect(100 - globalThis.scrollX, 1200 - globalThis.scrollY, 200, 150);
      globalThis.__captureScrolls.push(globalThis.scrollY);
      return canvas.toDataURL("image/png");
    };
  `);
  // Counts the pixels of a saved PNG that are not black.
  const blackness = async (download) => {
    const base64 = (await fs.readFile(await download.path())).toString("base64");
    return targetPage.evaluate(async (data) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${data}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let light = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] > 40 || pixels[index + 1] > 40 || pixels[index + 2] > 40) light += 1;
      }
      return { width: bitmap.width, height: bitmap.height, light };
    }, base64);
  };
  const scrollTop = () => targetPage.evaluate(() => globalThis.scrollY);
  const recapture = (region) =>
    evaluateIsolated(
      `new Promise((resolve) =>
        globalThis.__regionSnapListener(
          { type: "RECAPTURE_REGION", region: ${JSON.stringify(region)} }, {}, resolve)
      )`,
      true,
    );

  await selectArea({ x: 100, y: 200 }, { x: 300, y: 350 });
  const firstShotPromise = targetPage.waitForEvent("download");
  await targetPage.locator(".region-snap-capture").click();
  const firstShot = await blackness(await firstShotPromise);
  assert.deepEqual(firstShot, { width: 200, height: 150, light: 0 });
  const { result: rememberedJson } = await evaluateIsolated(
    "JSON.stringify(globalThis.__rememberedRegions.at(-1) || null)",
  );
  const remembered = JSON.parse(rememberedJson.value);
  assert.deepEqual(remembered, {
    rect: { left: 100, top: 200, width: 200, height: 150 },
    scroll: { left: 0, top: 1000 },
  });
  // The real worker keeps it for the tab that sent it, in session storage.
  assert.equal(
    (
      await relay.evaluate(
        (region) => globalThis.chrome.runtime.sendMessage({ type: "REMEMBER_REGION", region }),
        remembered,
      )
    ).ok,
    true,
  );
  const kept = Object.values(
    await relay.evaluate(() => globalThis.chrome.storage.session.get(null)),
  );
  assert.deepEqual(kept, [
    { left: 100, top: 1200, width: 200, height: 150, scrollLeft: 0, scrollTop: 1000 },
  ]);
  const [lastRegion] = kept;
  await targetPage.keyboard.press("Escape");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached" });

  // Scrolled to the top the box is out of the window: the page is scrolled to it for the shot
  // and put back.
  await targetPage.evaluate(() => globalThis.scrollTo(0, 0));
  const downloadsBeforeRecapture = downloadCount;
  const recapturedPromise = targetPage.waitForEvent("download");
  await recapture(lastRegion);
  const recaptured = await blackness(await recapturedPromise);
  assert.deepEqual(recaptured, { width: 200, height: 150, light: 0 }, "the same part of the page");
  assert.equal(downloadCount, downloadsBeforeRecapture + 1);
  await targetPage.locator(".region-snap-toast", { hasText: "overlaySaved" }).waitFor();
  const { result: scrollsJson } = await evaluateIsolated(
    "JSON.stringify(globalThis.__captureScrolls)",
  );
  assert.equal(JSON.parse(scrollsJson.value).at(-1), 1000, "shot where the region was");
  assert.equal(await scrollTop(), 0, "the page is scrolled back");
  assert.equal(await targetPage.locator('#region-snap-root[data-mode="locked"]').count(), 0);

  // When the window shows the whole region it is taken where it is, with no scrolling.
  await targetPage.evaluate(() => globalThis.scrollTo(0, 1100));
  const inViewPromise = targetPage.waitForEvent("download");
  await recapture(lastRegion);
  assert.deepEqual(await blackness(await inViewPromise), { width: 200, height: 150, light: 0 });
  const { result: inViewJson } = await evaluateIsolated(
    "JSON.stringify(globalThis.__captureScrolls)",
  );
  assert.equal(JSON.parse(inViewJson.value).at(-1), 1100);
  assert.equal(await scrollTop(), 1100);

  // Nothing remembered, or a page too short to show the region again, saves nothing.
  const downloadsBeforeMissing = downloadCount;
  await recapture(null);
  await targetPage.locator(".region-snap-toast", { hasText: "overlayNoLastRegion" }).waitFor();
  await targetPage.evaluate(() => {
    globalThis.document.body.innerHTML = '<div style="height: 400px"></div>';
    globalThis.scrollTo(0, 0);
  });
  await recapture(lastRegion);
  await targetPage.locator(".region-snap-toast", { hasText: "overlayLastRegionGone" }).waitFor();
  await targetPage.waitForTimeout(300);
  assert.equal(downloadCount, downloadsBeforeMissing);
  await evaluateIsolated("globalThis.__captureFactory = null");
  await targetPage.locator("#region-snap-root").waitFor({ state: "detached", timeout: 5000 });
  await relay.close();

  // The editor page opens an image file or a pasted image under the same marking tools, and
  // saves it whole at its own resolution, not as a screenshot of the window.
  const editor = await context.newPage();
  const editorErrors = [];
  editor.on("pageerror", (error) => editorErrors.push(error.message));
  await editor.setViewportSize({ width: 1000, height: 700 });
  await editor.goto(`chrome-extension://${extensionId}/editor.html`);
  await editor.locator('body[data-view="start"]').waitFor();
  const makePng = (width, height) =>
    editor.evaluate(
      async ({ w, h }) => {
        const canvas = globalThis.document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, w, h);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return globalThis.btoa(binary);
      },
      { w: width, h: height },
    );
  const editorRoot = editor.locator('#region-snap-root[data-source="image"]');

  await editor.locator("#file-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an image"),
  });
  await editor.locator("#error-message:not([hidden])").waitFor();

  await editor.locator("#file-input").setInputFiles({
    name: "wide.png",
    mimeType: "image/png",
    buffer: Buffer.from(await makePng(1600, 800), "base64"),
  });
  await editorRoot.locator(".region-snap-toolbar").waitFor();
  assert.equal(await editorRoot.getAttribute("data-mode"), "locked");
  assert.equal(await editor.locator("#error-message").isHidden(), true);
  assert.equal(await editor.locator(".region-snap-size").innerText(), "1600 × 800");
  for (const hidden of ["grip", "scroll", "burst", "watch", "handle", "auto-hide"]) {
    assert.equal(await editor.locator(`.region-snap-${hidden}`).first().isHidden(), true, hidden);
  }
  const shown = await editor.locator(".stage__image").boundingBox();
  assert.ok(shown.width < 1000 && shown.height < 700, "a large image is shrunk to the window");
  assert.equal(Math.round((shown.width / shown.height) * 100), 200, "and keeps its shape");
  const imageAt = (fx, fy) => ({ x: shown.x + shown.width * fx, y: shown.y + shown.height * fy });
  await editor.locator('.region-snap-tool[data-tool="box"]').click();
  await editor.mouse.move(imageAt(0.25, 0.25).x, imageAt(0.25, 0.25).y);
  await editor.mouse.down();
  await editor.mouse.move(imageAt(0.75, 0.75).x, imageAt(0.75, 0.75).y, { steps: 4 });
  await editor.mouse.up();
  assert.equal(await editor.locator(".region-snap-mark-svg rect").count(), 1);
  // The eyedropper reads the opened image itself, not the marks over it: white under the box.
  await editor.locator('.region-snap-tool[data-tool="eyedropper"]').click();
  await editor.mouse.click(imageAt(0.25, 0.5).x, imageAt(0.25, 0.5).y);
  await editor.locator(".region-snap-picked-hex", { hasText: "#ffffff" }).waitFor();
  await editor.keyboard.press("Escape");
  assert.equal(await editorRoot.getAttribute("data-tool"), "none");
  assert.equal(await editor.locator(".region-snap-picked").count(), 0);
  const editorDownload = editor.waitForEvent("download");
  await editor.locator(".region-snap-capture").click();
  const savedImage = await editor.evaluate(
    async (data) => {
      const blob = await (await globalThis.fetch(`data:image/png;base64,${data}`)).blob();
      const bitmap = await globalThis.createImageBitmap(blob);
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixel = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data);
      return {
        width: bitmap.width,
        height: bitmap.height,
        corner: pixel(0, 0),
        edge: pixel(800, 200),
        middle: pixel(800, 400),
      };
    },
    (await fs.readFile(await (await editorDownload).path())).toString("base64"),
  );
  await editor.locator('.region-snap-toast[data-kind="success"]').waitFor();
  assert.equal(savedImage.width, 1600, "the image is saved at its own width");
  assert.equal(savedImage.height, 800, "and its own height");
  assert.deepEqual(savedImage.corner, [255, 255, 255, 255], "with square, untouched corners");
  assert.deepEqual(savedImage.middle, [255, 255, 255, 255]);
  assert.ok(
    savedImage.edge[0] > 200 && savedImage.edge[1] < 120 && savedImage.edge[2] < 120,
    `the box is drawn where it was marked, got ${savedImage.edge}`,
  );
  // Copy puts the same whole image on the clipboard, and nothing is downloaded.
  let editorDownloads = 0;
  editor.on("download", () => {
    editorDownloads += 1;
  });
  const copiedText = await editor.evaluate(() =>
    globalThis.chrome.i18n.getMessage("overlayCopied"),
  );
  await editor.locator(".region-snap-copy").click();
  await editor.locator(".region-snap-toast", { hasText: copiedText }).waitFor();
  const copiedSize = await editor.evaluate(async () => {
    const [item] = await globalThis.navigator.clipboard.read();
    const bitmap = await globalThis.createImageBitmap(await item.getType("image/png"));
    return [bitmap.width, bitmap.height];
  });
  assert.deepEqual(copiedSize, [1600, 800]);
  assert.equal(editorDownloads, 0, "a successful copy must not also download");

  // A pasted image replaces the one shown and starts with no marks.
  await editor.evaluate(
    async (data) => {
      const bytes = Uint8Array.from(globalThis.atob(data), (character) => character.charCodeAt(0));
      const transfer = new globalThis.DataTransfer();
      transfer.items.add(new globalThis.File([bytes], "pasted.png", { type: "image/png" }));
      globalThis.document.dispatchEvent(
        new globalThis.ClipboardEvent("paste", { clipboardData: transfer, bubbles: true }),
      );
    },
    await makePng(300, 200),
  );
  await editor.locator(".region-snap-size", { hasText: "300 × 200" }).waitFor();
  assert.equal(await editor.locator(".region-snap-mark-svg rect").count(), 0);
  assert.equal(await editor.locator(".region-snap-undo").isDisabled(), true);
  assert.equal(await editor.locator(".stage__image").count(), 1);

  // Text from image reads an opened image whole, through the real runtime messaging.
  await editor.locator("#file-input").setInputFiles({
    name: "text.png",
    mimeType: "image/png",
    buffer: OCR_FIXTURE,
  });
  await editor
    .locator(".region-snap-size", { hasText: `${fixtureSize.width} × ${fixtureSize.height}` })
    .waitFor();
  const linesCopied = await editor.evaluate(
    (count) => globalThis.chrome.i18n.getMessage("overlayTextCopied", [String(count)]),
    OCR_LINES.length,
  );
  await editor.locator(".region-snap-read-text").click();
  await editor.locator(".region-snap-toast", { hasText: linesCopied }).waitFor({ timeout: 60_000 });
  const editorText = (
    await editor.evaluate(() => globalThis.navigator.clipboard.readText())
  ).replace(/\r\n/g, "\n");
  for (const line of OCR_LINES) assert.match(editorText, line);
  assert.equal(editorDownloads, 0, "Text from image saves no image");

  // QR code reads an opened image too, through the real runtime messaging, and its link opens
  // in a new tab from the real service worker.
  await editor.locator("#file-input").setInputFiles({
    name: "qr.png",
    mimeType: "image/png",
    buffer: await QRCode.toBuffer(qrLink, { margin: 4, scale: 5 }),
  });
  await editor.locator(".region-snap-read-qr").click();
  const editorQr = editor.locator(".region-snap-qr");
  await editorQr.waitFor({ timeout: 30_000 });
  assert.equal(await editorQr.locator(".region-snap-qr-text").textContent(), qrLink);
  const editorOpened = context.waitForEvent("page");
  await editorQr.locator(".region-snap-qr-open").click();
  const editorLinkPage = await editorOpened;
  await editorLinkPage.waitForLoadState();
  assert.equal(editorLinkPage.url(), qrLink);
  await editorLinkPage.close();
  await editor.keyboard.press("Escape");
  await editorQr.waitFor({ state: "detached" });
  assert.equal(editorDownloads, 0, "QR code saves no image");

  // Esc puts the tool down, the next one closes the image and goes back to the start screen.
  await editor.locator('.region-snap-tool[data-tool="arrow"]').click();
  await editor.keyboard.press("Escape");
  await editor.keyboard.press("Escape");
  await editor.locator("#region-snap-root").waitFor({ state: "detached" });
  await editor.locator('body[data-view="start"]').waitFor();
  assert.equal(await editor.locator(".stage__image").count(), 0);
  assert.deepEqual(editorErrors, []);
  await editor.close();

  const options = await context.newPage();
  const optionsErrors = [];
  options.on("pageerror", (error) => optionsErrors.push(error.message));
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  // The form is filled once the stored settings are read; the example name shows it is done.
  await options.locator("#file-name-example", { hasText: /\S/ }).waitFor();
  assert.equal(await options.locator('input[name="format"][value="png"]').isChecked(), true);
  await options.locator('input[name="format"][value="webp"]').check();
  await options.locator('input[name="roundedCorners"]').uncheck();
  assert.equal(await options.locator('input[name="captureDelay"][value="0"]').isChecked(), true);
  await options.locator('input[name="captureDelay"][value="5"]').check();
  assert.equal(await options.locator('input[name="burstCount"][value="5"]').isChecked(), true);
  await options.locator('input[name="burstCount"][value="10"]').check();
  await options.locator('input[name="burstInterval"][value="2"]').check();
  assert.equal(await options.locator('input[name="watchLimit"][value="10"]').isChecked(), true);
  await options.locator('input[name="watchLimit"][value="25"]').check();
  assert.equal(
    await options.locator('input[name="frame"]').isChecked(),
    false,
    "no frame by default",
  );
  assert.equal(
    await options.locator('input[name="frameBackground"][value="ocean"]').isChecked(),
    true,
  );
  await options.locator('input[name="frame"]').check();
  // Choosing a colour chooses the solid background too.
  await options.locator('input[name="frameColor"]').fill("#112233");
  assert.equal(
    await options.locator('input[name="frameBackground"][value="solid"]').isChecked(),
    true,
  );
  await options.locator('input[name="frameBackground"][value="sunset"]').check();
  await options.locator('input[name="framePadding"][value="48"]').check();
  await options.locator('input[name="frameRadius"][value="0"]').check();
  await options.locator('input[name="frameShadow"]').uncheck();
  await options.locator('input[name="autoHideTypes"][value="card"]').uncheck();
  await options.locator('input[name="fileNamePrefix"]').fill("  my/shot?  ");
  await options.locator('input[name="fileNamePrefix"]').blur();
  await options.locator("#status", { hasText: /\S/ }).waitFor();
  const storedSettings = await options.evaluate(async () => {
    const stored = await globalThis.chrome.storage.local.get("settings");
    return stored.settings;
  });
  assert.deepEqual(storedSettings, {
    autoHideTypes: ["email", "phone", "ip", "token"],
    burstCount: 10,
    burstInterval: 2,
    captureDelay: 5,
    defaultAction: "download",
    fileNamePrefix: "myshot",
    format: "webp",
    frame: true,
    frameBackground: "sunset",
    frameColor: "#112233",
    framePadding: 48,
    frameRadius: 0,
    frameShadow: false,
    roundedCorners: false,
    watchLimit: 25,
  });
  await options.reload();
  await options.locator("#file-name-example", { hasText: /\S/ }).waitFor();
  assert.equal(await options.locator('input[name="burstCount"][value="10"]').isChecked(), true);
  assert.equal(await options.locator('input[name="burstInterval"][value="2"]').isChecked(), true);
  assert.equal(await options.locator('input[name="watchLimit"][value="25"]').isChecked(), true);
  assert.equal(
    await options.locator('input[name="autoHideTypes"][value="card"]').isChecked(),
    false,
  );
  assert.equal(
    await options.locator('input[name="autoHideTypes"][value="email"]').isChecked(),
    true,
  );
  assert.equal(await options.locator('input[name="format"][value="webp"]').isChecked(), true);
  assert.equal(await options.locator('input[name="fileNamePrefix"]').inputValue(), "myshot");
  assert.equal(await options.locator('input[name="captureDelay"][value="5"]').isChecked(), true);
  assert.match(await options.locator("#file-name-example").innerText(), /^myshot-.*\.webp$/);
  assert.equal(await options.locator('input[name="frame"]').isChecked(), true);
  assert.equal(
    await options.locator('input[name="frameBackground"][value="sunset"]').isChecked(),
    true,
  );
  assert.equal(await options.locator('input[name="frameColor"]').inputValue(), "#112233");
  assert.equal(await options.locator('input[name="framePadding"][value="48"]').isChecked(), true);
  assert.equal(await options.locator('input[name="frameRadius"][value="0"]').isChecked(), true);
  assert.equal(await options.locator('input[name="frameShadow"]').isChecked(), false);
  assert.deepEqual(optionsErrors, []);
  await options.close();

  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.locator("h1", { hasText: "Region Snap" }).waitFor();
  await page.locator("#primary-action").waitFor();
  await page.locator("#full-page-action").waitFor();
  await page.locator(".status-card").waitFor();
  const version = await page.evaluate(() => globalThis.chrome.runtime.getManifest().version);
  const manifest = JSON.parse(await fs.readFile(path.join(DIST_DIR, "manifest.json"), "utf8"));
  assert.equal(version, manifest.version);
  assert.deepEqual(pageErrors, []);
  // The popup opens the editor in a tab of its own, then closes.
  const [editorTab] = await Promise.all([
    context.waitForEvent("page"),
    page.locator("#open-editor").click(),
  ]);
  await editorTab.waitForURL(`chrome-extension://${extensionId}/editor.html`);
  await editorTab.close();
  console.log(
    `Smoke test passed for selection, marks, capture, delay, full page, scrolling capture, burst, capture on change, text from image, QR code, recapture of the last region, the image editor, and popup v${version}.`,
  );
} finally {
  await context.close();
  await fs.rm(profile, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
}
