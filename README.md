# Region Snap

[![Downloads](https://img.shields.io/github/downloads/vannt-dev/region-snap/total)](https://github.com/vannt-dev/region-snap/releases)
[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/gdcpiocagphfbomdokhfomjnecnjfcon?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/region-snap-interactive-s/gdcpiocagphfbomdokhfomjnecnjfcon)
[![Official vannt-dev build](https://vannt-dev.github.io/badges/official.svg)](https://vannt-dev.github.io/official.html)

_[Đọc bằng tiếng Việt](README.vi.md)_

A private screenshot utility for Chrome and Windows. The Chrome extension can lock onto live page
content, while the desktop app captures regions across multiple displays with mixed DPI.

Official builds are listed at [vannt-dev.github.io/official.html](https://vannt-dev.github.io/official.html);
anything else is not published by vannt-dev.

![A region of a page is locked, one click hides the email, phone and card number, and the capture is saved](docs/demo/region-snap.en.gif)

```mermaid
flowchart TB
  subgraph ext ["Chrome extension"]
    direction LR
    start["Icon, popup or<br/>Alt+Shift+S"] --> select["Click an<br/>element or<br/>drag a region"]
    select --> mark["Mark it<br/>arrow, box,<br/>text, hide"]
    mark --> shot["Capture region,<br/>scrolling area,<br/>burst or watch"]
    full["Full page<br/>popup or<br/>Alt+Shift+F"] --> file
    again["Last region<br/>again<br/>Alt+Shift+L"] --> file
    shot --> file["PNG, JPEG or<br/>WebP, download<br/>or clipboard"]
  end
  geo["geometry.js<br/>shared region<br/>and crop math"]
  subgraph desk ["Windows desktop app (Electron)"]
    direction LR
    tray["Tray icon or<br/>global shortcut"] --> drag["Drag a region<br/>across monitors"]
    drag --> fresh["Hide overlay,<br/>crop a fresh<br/>frame"]
    fresh --> png["PNG in a<br/>local folder,<br/>clipboard copy"]
  end
  ext ~~~ geo ~~~ desk
  geo -.-> ext
  geo -.-> desk
```

## Features

- Quick-select a single element with a click.
- Drag to select a free-form region.
- Move and resize a locked region.
- The page underneath stays fully interactive after the region locks.
- Capture from the toolbar, `Enter`, or `Alt+Shift+C`.
- **Copy** puts the PNG on the clipboard instead of downloading it; pages where the clipboard is
  unavailable (plain `http://`, for example) get the download as a fallback.
- **Copy text** puts the text inside the region on the clipboard instead of an image: click the
  button, or press `T` while the `⠿` handle has the focus (it does when a region locks). It reads
  the page's own text, so it is exact and instant, with no text recognition: lines in reading
  order, a blank line between paragraphs, and the values of text fields. Hidden text, password
  fields and text scrolled out of view are left out. Text drawn in images or canvases, and text
  inside frames, is not read: use **Text from image** for that. With no text in the region the
  clipboard is left as it was.
- **Text from image** recognises the text in the region's pixels, so it also reads pictures, video
  frames, canvases and frames, and copies it: click the button, or press `Shift+T` on the `⠿`
  handle. It works on an image opened in the editor too (the whole image is read). English and
  Vietnamese are recognised offline with Tesseract, which ships inside the extension: nothing is
  downloaded and the image never leaves the browser. Reading takes a few seconds, and marks drawn
  on the region are left out. A Chrome version too old to run it says so instead.
- **QR code** reads a QR code in the region's pixels: click the button, or press `Q` on the `⠿`
  handle. A panel shows what the code holds, as plain text, with **Copy**. When it is a web
  address (`http` or `https`) the panel shows the whole address and, in bold, the host it leads
  to, and **Open link** opens it in a new tab. Nothing is copied or opened until you click. The
  code is decoded by jsQR, which ships inside the extension: nothing is downloaded and the image
  never leaves the browser. It works on an image opened in the editor too. Only QR codes are
  read, not other barcodes.
- Mark the locked region before capturing: the toolbar draws an **arrow** `↗`, a **box** `▢`, or
  **hides an area** `▒` behind a mosaic, and `↶` (or `Ctrl+Z` while a tool is held) removes the last
  mark. With a tool chosen a drag inside the region draws; `Esc` puts the tool down and the page is
  interactive again. The marks are drawn into the image at its own resolution, and the hidden
  area's detail is not in the saved file.
- **Auto-hide** `✱` covers what looks like an email address, a phone number, a card number, an IP
  address or a token in the region with the same mosaic, in one click. It reads the page's own
  text, in the page; nothing is sent or kept. With no tool held, click a cover to remove it. Settings choose which of the five types it looks for. It is
  a help, not a guarantee: text inside images, canvases and frames is not checked, and neither is
  a value the page splits over several elements, so look the region over before you share it. The covers
  stay where they were put: press the button again after you scroll the page or change the region,
  and before a scrolling capture, whose parts out of view are not checked.
- **Text** `T` adds a note: click inside the region and type; `Enter` keeps it, `Shift+Enter`
  starts a new line and `Esc` cancels. Click a note to change it, drag it to move it, and pick
  small, medium or large with the `A` button. **Steps** `①` drop numbered circles 1, 2, 3… with
  each click; undo removes the last one and the next click reuses its number.
- **Highlight** `▬` tints an area like a highlighter pen, yellow by default: the text under it
  still reads, on the page and in the image. While a tool that draws in colour is held, the
  toolbar offers five colours (red, yellow, green, blue, black) and marks the one that tool will
  use. The highlighter keeps a colour of its own; the arrows, boxes, notes and steps share
  another, red by default, which also applies to the note being typed. Both are remembered for
  the next region and other pages; numbers and note outlines switch to dark ink on light colours.
- **Eyedropper** `⌖` reads a colour: click the screenshot inside the region (or press `I` on the
  `⠿` handle to take the tool up). The colour comes from a fresh shot of the region (or from the
  opened image in the editor), not from the marks drawn over it. A panel shows a swatch, the HEX
  (`#1e293b`) and `rgb()` value, each with a copy button, and the HEX is copied at once; a
  see-through pixel of an opened image adds its alpha (`#rrggbbaa`, `rgba()`). Click again for
  another colour; `Esc` puts the eyedropper down.
- **Mark up an image you already have**: popup → **Open or paste an image** opens an editor
  tab. Open a PNG, JPEG, WebP, GIF, BMP or AVIF file, paste one with `Ctrl+V`, or drop one on the
  page, then mark it with the same tools (arrow, box, highlight, hide, text, steps, colours,
  eyedropper, undo). **Capture** saves it and **Copy** puts it on the clipboard, like a capture: the whole
  image at its own resolution, with the format and file name from the settings.
  It keeps its own corners. `Esc` closes the image; nothing leaves the browser.
- **Capture full page** (popup, or `Alt+Shift+F`) scrolls the document a viewport at a time and
  stitches the slices into one image, without the scrollbar. A fixed header is kept in the first
  slice and a fixed footer in the last instead of repeating down the image; sticky elements sit
  where they are in the flow. The page is scrolled back when it is done, and `Esc` stops it.
- **Capture last region again** (popup, or `Alt+Shift+L`) captures the region this tab last
  captured once more, with no selecting, using the format, corners and default action from the
  settings (not the delay, and not the marks of that capture). The region keeps its place on the
  page: when the page has been scrolled so that the window no longer shows all of it, the page is
  scrolled back to it for the shot and then returned. The region is remembered for each tab until
  the tab closes or the browser quits, so it outlasts a reload. When the window has become too
  small, or the page too short, to show the whole region again, it says so and saves nothing.
- **Capture a scrolling area** `⇣` (toolbar) photographs everything a panel that scrolls on its
  own holds, when the locked region sits in one (chat threads, mail lists, side panels), or an
  element taller than the window. It scrolls a window at a time and stitches the slices,
  keeping the region's columns and the content's full height; marks stay on what they were
  drawn over. Sticky headings inside the panel sit in the flow instead of repeating, fixed
  elements around it are left out, everything is scrolled back afterwards, the region stays
  locked, and `Esc` stops it.
- **Burst** `⧉` (toolbar) takes several shots of the locked region in a row: 3, 5, 10 or 20 shots,
  1, 2 or 5 seconds apart (settings), after the capture delay if one is set.
- **Capture on change** `◉` (toolbar) watches the region and saves it each time its content
  changes, once the change has settled (a quick run of changes is saved once). It stops by itself
  after 5, 10, 25 or 50 shots (settings), or when the button or `Esc` stops it. While a series
  runs, the region's border turns amber and the toolbar counts the shots.
- The shots of a burst or a watch are downloaded as numbered files that share one timestamp
  (`region-snap-20261020-101500-01.png`, `-02`, …), in the chosen format, even when the default
  action is copy. Chrome may ask once to allow the site several downloads.
- **Save as GIF**: when a burst of two shots or more ends (done, or stopped with the button or
  `Esc`), a panel offers to save its shots as one animated GIF as well, frames in the order they
  were taken (`region-snap-20261020-101500.gif`, next to the numbered files). The time per frame
  starts at the burst's interval and can be set from 50 ms to 5 s; the GIF loops forever unless
  **Loop forever** is cleared (then it plays once); its size can be 100, 75 or 50 % to keep the
  file small. The panel shows the GIF's size in pixels and an estimate of its file size, then
  the frame it is on while it is made. The GIF is written inside the extension, a part at a time
  so the page stays responsive; closing the panel or `Esc` stops it. Each frame keeps up to 256
  colours (the exact ones when the shot has no more), and the cut corners stay see-through. The
  beautify frame is not applied to GIF frames. A GIF takes at most 300 frames and 60 million
  pixels in all (frames × width × height after scaling): a larger one asks for a smaller size.
- A **capture delay** of 3, 5 or 10 seconds (settings) counts down before a region is captured,
  which leaves time to open a menu or hover something. `Esc` stops the countdown and keeps the
  region.
- A settings page (popup → **Settings**) chooses the image format (PNG, JPEG or WebP), turns the
  rounded corners off, sets the file name prefix, and makes `Enter` and the shortcut copy instead of
  download.
- A **beautify frame** (settings, off by default) puts every saved or copied image on a padded
  background before it is saved or copied, like ShareX's "beautify": a solid colour of your choice
  or one of four gradients (Ocean, Sunset, Mint, Dusk), 16 to 64 px of padding, rounded corners
  (0 to 24 px, in place of the corners setting) and an optional soft shadow. It applies to
  regions, full pages, scrolling captures, bursts and images marked in the editor, scaled to the
  image's own pixels; reading text, QR codes and colours still uses the plain image.
- While a move handle `⠿` is focused, use arrow keys to nudge it; hold `Shift` to move 10 px.
- Crops against the real screenshot dimensions so zoom and display scaling stay accurate.
- Saves PNG by default with 12 px rounded, transparent corners; the format and the corners can be
  changed in the settings.
- English UI by default; automatically switches to Vietnamese based on the Chrome language.
- Only injects into a tab on explicit user request; the extension never runs persistently on every
  site.

## Windows desktop app

- Lives in the system tray with a configurable global shortcut.
- Selects across multiple monitors and preserves mixed-DPI output quality.
- Captures a fresh frame after hiding the overlay, suitable for video and other dynamic content.
- Saves PNG files locally and can copy them directly to the clipboard.
- **Copy text** (toolbar button or `T` while selecting) reads the text in the region and puts it on
  the clipboard. English and Vietnamese are recognised fully offline: the Tesseract engine and both
  language models ship inside the app, and nothing is sent over the network.
- **Pin** (toolbar button or `P` while selecting) keeps the capture on screen in a small
  always-on-top window over the region: drag it anywhere, scroll to zoom, `Ctrl`+scroll to change
  its opacity, and right-click to copy or save it. Pin as many captures as you like; `Esc`, a
  double-click or the × button closes one. The tray menu can pin the last capture again, with an
  optional shortcut set in Settings.
- Supports English and Vietnamese UI, keyboard movement/resizing, and optional startup with Windows.

Download `Region-Snap-Setup-<version>.exe` from the
[latest release](https://github.com/vannt-dev/region-snap/releases/latest). The installer is not
code-signed yet, so Windows SmartScreen asks first: choose **More info**, then **Run anyway**.

Run `npm run desktop:start` during development or `npm run desktop:dist` to create the NSIS
installer. See [`desktop/README.md`](desktop/README.md) for desktop usage, packaging, and code-signing
details.

## Install

Install Region Snap from the [Chrome Web Store](https://chromewebstore.google.com/detail/region-snap-interactive-s/gdcpiocagphfbomdokhfomjnecnjfcon). It also works in Microsoft Edge and other
Chromium browsers that accept Chrome Web Store extensions.

## Development setup

Requires Node.js 22 or later.

```powershell
npm ci
npm run ci
```

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Run `npm run build`.
4. Choose **Load unpacked** and point it at the `dist/` folder.
5. Pin Region Snap to the toolbar if you want to use the popup.

After every source change, click **Reload** on the extension card before testing again.

## Usage

1. Click the extension icon or press `Alt+Shift+S`.
2. Click an element, or drag to select a free-form region.
3. Use the round handles to resize; drag the `⠿` handle to move the region.
4. Interact with the page as needed to reach the exact state you want to capture.
5. Click **Capture**, press `Enter`, or use `Alt+Shift+C`. To take the text instead of an image,
   click **Copy text** or press `T`; to read the text in a picture, video or canvas, click
   **Text from image** or press `Shift+T`; to read a QR code, click **QR code** or press `Q`.
   To read a colour, press `I` (or click `⌖`) and click the screenshot.
6. Press `Esc` or the **×** button to close the overlay.

For the whole page instead of a region, choose **Capture full page** in the popup or press
`Alt+Shift+F`; it uses the image format and the default action from the settings. To take the
region you last captured in this tab again, press `Alt+Shift+L` or choose **Capture last region
again** in the popup.

To mark up a screenshot or picture you already have, choose **Open or paste an image** in the
popup, then open a file, press `Ctrl+V`, or drop the image on the page.

Keyboard shortcuts can be changed at `chrome://extensions/shortcuts`.

## Permissions

- `activeTab`: access to the current tab only after a direct user action.
- `scripting`: injects the region-selection UI into the active tab.
- `offscreen`: opens a hidden extension page that runs the bundled text recognition while
  **Text from image** reads a region, and closes it right after. It shows no install warning.
- `storage`: keeps the settings (image format, corners, file name prefix, default action,
  capture delay, burst and capture-on-change counts) on this device. While the browser runs it
  also holds, for each tab, the position and size of the last region captured there (no address,
  no image), for **Capture last region again**. Nothing else is stored.

The extension processes images entirely in the browser and never sends images to a server.

Public privacy policy: <https://vannt-dev.github.io/region-snap/privacy-policy.html>

## Architecture and performance

Module boundaries and extension guidelines live in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

- `background.js` routes commands, prevents duplicate injection on the same tab, and calls Chrome's
  capture API.
- `shared.js` is the single contract for messages, state, commands, and shortcuts across contexts.
- `geometry.js` holds all region, resize, move, and crop-scaling math; it never touches the DOM and
  is unit tested in isolation.
- `annotations.js` holds the marks: their geometry, and how they are drawn onto the cropped image.
  Like `geometry.js` it never touches the DOM and is unit tested in isolation.
- `schedule.js` decides when a burst shot or a capture on change is due (quiet time, longest
  wait, Chrome's capture rate). It takes its clock and timers as arguments and is unit tested
  without waiting.
- `sensitive.js` finds the text Auto-hide covers in a string it is given; it never touches the DOM
  and is unit tested in isolation.
- `gif.js` writes a burst as an animated GIF: its own LZW encoder and colour reduction (exact
  colours, else median cut), no library. It works on plain RGBA buffers in steps the page yields
  between, and is unit tested with a GIF reader of the tests' own.
- `content.js` only exists in a tab after the user requests region selection.
- High-frequency pointer events are coalesced and rendered at most once per animation frame.
- The overlay uses CSS custom properties and hardware-accelerated transforms, and never reads layout
  inside the drag/resize loop.
- After teardown, the content script keeps only a lightweight message listener; no pointer, scroll,
  or resize listeners remain.

## Chrome limitations

Chrome does not allow extensions to inject into certain internal pages such as `chrome://`, the
Chrome Web Store, and some PDF/special tabs. For `file://` URLs, users may need to enable
**Allow access to file URLs** in the extension's details.

A full-page capture covers what the document itself scrolls. For a page that scrolls inside an
inner panel (many web apps do), lock a region in the panel and use **Capture a scrolling area**
`⇣` instead. Either way, content that loads while scrolling can change the height after the
capture was planned, and only vertical scrolling is stitched. Chrome allows two screenshots a
second, so a long area takes a moment, and one canvas holds at most 32,767 px in height (less
for very wide images): a longer area is cut there and the toast says so.

The scrolling capture picks the nearest panel around the element a click picked, or around the
region's centre for a dragged region. A panel partly off screen is scrolled into view first;
if part of it still never comes on screen, the image stops where scrolling could reach and the
toast says so. Sticky elements of the panel are shown in their place in the flow, so a sticky
table heading appears once at the top. Fixed elements inside the panel, and anything drawn
over the page by a script while it scrolls, can still repeat.

Capture on change listens for changes to the page's elements, text and attributes under the
region. A change drawn without touching them, such as a playing video or a canvas animation,
is not seen; a hover that restyles an element under the region is.

## Pre-release checks

```powershell
npm run ci
npm run smoke
npm run package:store
npm run desktop:test
npm run desktop:dist
```

A file ready to upload to the Chrome Web Store is produced at
`release/region-snap-interactive-screenshot-v<version>-store.zip`. The pipeline verifies the ZIP
contents against an allowlist so tests, source maps, internal docs, and dev dependencies never leak
into the release package.

The Windows installer is produced at `release/Region-Snap-Setup-<version>.exe` and attached to every
tagged release. It is signed when the Authenticode secrets documented in
[`desktop/README.md`](desktop/README.md) are configured; until then it is unsigned and Windows
SmartScreen warns before it runs (More info, then Run anyway).

## Chrome Web Store

- Run `npm run store:assets` to regenerate icons, the promo tile, and screenshots at the correct
  sizes.
- Listing copy, permission justifications, and the submission checklist live in
  `store-assets/STORE_LISTING.md`.
- Privacy policy: [`PRIVACY_POLICY.md`](PRIVACY_POLICY.md), published at
  <https://vannt-dev.github.io/region-snap/privacy-policy.html>.
- CI checks format, lint, test, build, manifest, and assets; the release workflow creates a GitHub
  Release when a `v<version>` tag is pushed.

Per current Chrome Web Store requirements, the asset set includes a 128×128 icon, a 440×280 small
promo tile, two 1280×800 screenshots, and an optional 1400×560 marquee.

## License

Source-available under the [PolyForm Shield License 1.0.0](LICENSE). You may use Region Snap for free,
at work too, and read, change and share the code under its terms. You may not use the code to provide
a product that competes with this one, even a free one: publishing a renamed copy to an extension
store is not allowed.

This summary is not the license; the [LICENSE](LICENSE) file is what applies. Versions up to and
including 1.11.0 were released under the MIT License and stay under it. The bundled libraries and
fonts keep their own licenses.
