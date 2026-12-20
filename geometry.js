/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
((scope) => {
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

  function rectFromPoints(start, end) {
    return {
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x),
      height: Math.abs(start.y - end.y),
    };
  }

  function fitRectToBounds(rect, bounds) {
    const rawRight = rect.left + rect.width;
    const rawBottom = rect.top + rect.height;
    const left = clamp(Math.min(rect.left, rawRight), 0, bounds.width);
    const top = clamp(Math.min(rect.top, rawBottom), 0, bounds.height);
    const right = clamp(Math.max(rect.left, rawRight), 0, bounds.width);
    const bottom = clamp(Math.max(rect.top, rawBottom), 0, bounds.height);
    return { left, top, width: right - left, height: bottom - top };
  }

  function moveRectTo(rect, left, top, bounds) {
    const width = Math.min(rect.width, bounds.width);
    const height = Math.min(rect.height, bounds.height);
    return {
      left: clamp(left, 0, bounds.width - width),
      top: clamp(top, 0, bounds.height - height),
      width,
      height,
    };
  }

  function resizeRect(rect, handle, point, bounds, minimumSize) {
    let left = rect.left;
    let top = rect.top;
    let right = rect.left + rect.width;
    let bottom = rect.top + rect.height;

    if (handle.includes("n")) top = clamp(point.y, 0, bottom - minimumSize);
    if (handle.includes("s")) bottom = clamp(point.y, top + minimumSize, bounds.height);
    if (handle.includes("w")) left = clamp(point.x, 0, right - minimumSize);
    if (handle.includes("e")) right = clamp(point.x, left + minimumSize, bounds.width);

    return { left, top, width: right - left, height: bottom - top };
  }

  function getCropMetrics(rect, viewport, image) {
    const safeRect = fitRectToBounds(rect, viewport);
    const scaleX = image.width / viewport.width;
    const scaleY = image.height / viewport.height;
    return {
      source: {
        x: safeRect.left * scaleX,
        y: safeRect.top * scaleY,
        width: safeRect.width * scaleX,
        height: safeRect.height * scaleY,
      },
      output: {
        width: Math.max(1, Math.round(safeRect.width * scaleX)),
        height: Math.max(1, Math.round(safeRect.height * scaleY)),
      },
    };
  }

  // Chrome refuses a canvas taller or wider than 32767 px, or larger than 16384 × 16384 in area.
  const CANVAS_LIMITS = Object.freeze({ dimension: 32767, area: 268435456 });

  // Whether an image can be drawn whole into one canvas.
  function fitsCanvas(size, limits = CANVAS_LIMITS) {
    return (
      size.width >= 1 &&
      size.height >= 1 &&
      size.width <= limits.dimension &&
      size.height <= limits.dimension &&
      size.width * size.height <= limits.area
    );
  }

  // Where an opened image is shown in the window: at its own size (`pixelRatio` image pixels
  // per CSS pixel, so a screenshot shows as sharp as it was taken), shrunk to fit when it is
  // larger, never enlarged. It sits below `top`, which leaves room for the toolbar, centred in
  // the space left with `margin` around it.
  function fitImage(image, view, { pixelRatio = 1, top = 0, margin = 0 } = {}) {
    const ratio = pixelRatio > 0 ? pixelRatio : 1;
    const naturalWidth = image.width / ratio;
    const naturalHeight = image.height / ratio;
    const roomWidth = Math.max(1, view.width - margin * 2);
    const roomHeight = Math.max(1, view.height - top - margin);
    const scale = Math.min(1, roomWidth / naturalWidth, roomHeight / naturalHeight);
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    return {
      left: Math.round(Math.max(0, view.width - width) / 2),
      top: Math.round(top + Math.max(0, roomHeight - height) / 2),
      width,
      height,
    };
  }

  // Plans a full-page capture: the scroll offsets to photograph, one viewport apart, and the
  // size of the stitched image. `page` is in CSS pixels; `scale` is image pixels per CSS pixel.
  // A page that would not fit in one canvas is cut at the limit and reported as truncated.
  function planFullPage(page, scale, limits = CANVAS_LIMITS) {
    const viewportHeight = Math.max(1, page.viewportHeight);
    const pageHeight = Math.max(page.height, viewportHeight);
    const width = Math.max(1, Math.round(page.viewportWidth * scale.x));
    const fullHeight = Math.max(1, Math.round(pageHeight * scale.y));
    const maxHeight = Math.max(1, Math.min(limits.dimension, Math.floor(limits.area / width)));
    const height = Math.min(fullHeight, maxHeight);
    const coveredHeight = height / scale.y;
    const maxScroll = pageHeight - viewportHeight;
    const positions = [];
    for (let top = 0; top < coveredHeight; top += viewportHeight) {
      positions.push(Math.min(top, maxScroll));
    }
    return { width, height, positions, truncated: fullHeight > maxHeight };
  }

  // An element scrolls its content when it is set to and has more content than room; a pixel
  // of difference is rounding, not scrolling.
  function canScrollY(overflowY, scrollHeight, clientHeight) {
    return ["auto", "scroll", "overlay"].includes(overflowY) && scrollHeight > clientHeight + 1;
  }

  // Plans a scroll-and-stitch capture of one scroller: a panel inside the page, or the page
  // itself for an element taller than the window. All lengths are CSS pixels in the scroller's
  // content. At scroll position `s` the window shows content from `s + offset` for
  // `windowHeight`; `start`–`end` is what should be captured and `width` how wide it is.
  // Content the window can never show is left out (`partial`), and an image that would not
  // fit in one canvas is cut at the limit (`truncated`).
  function planScrollCapture(area, scale, limits = CANVAS_LIMITS) {
    const windowHeight = Math.max(1, area.windowHeight);
    const offset = Math.max(0, area.offset);
    const maxScroll = Math.max(0, area.maxScroll);
    const top = Math.max(area.start, offset);
    const reachable = Math.max(top, Math.min(area.end, maxScroll + offset + windowHeight));
    const width = Math.max(1, Math.round(area.width * scale.x));
    const fullHeight = Math.max(1, Math.round((reachable - top) * scale.y));
    const maxHeight = Math.max(1, Math.min(limits.dimension, Math.floor(limits.area / width)));
    const height = Math.min(fullHeight, maxHeight);
    const bottom = top + height / scale.y;

    const positions = [];
    let position = clamp(top - offset, 0, maxScroll);
    for (;;) {
      positions.push(position);
      if (position + offset + windowHeight >= bottom) break;
      const next = Math.min(position + windowHeight, maxScroll);
      if (next <= position) break;
      position = next;
    }
    return {
      width,
      height,
      positions,
      top,
      bottom,
      truncated: fullHeight > maxHeight,
      partial: top - area.start > 0.5 || area.end - reachable > 0.5,
    };
  }

  // What one screenshot adds to the stitched image: the rows of the window (from `sourceTop`
  // in the viewport, CSS pixels) that land `destTop` below the top of the image. Rows above
  // `covered` (content already drawn) are skipped; null when nothing new is on screen.
  function scrollSlice(plan, position, view, covered = plan.top) {
    const shownTop = position + view.offset;
    const from = Math.max(shownTop, covered, plan.top);
    const to = Math.min(shownTop + view.windowHeight, plan.bottom);
    if (to - from < 0.5) return null;
    return {
      sourceTop: view.windowTop + (from - shownTop),
      destTop: from - plan.top,
      height: to - from,
    };
  }

  // Copy text keeps a word from the page when the centre of its box lies inside the region, so a
  // word cut by the edge goes with the side that holds most of it.
  function boxCenterInRect(box, rect) {
    if (!(box.width > 0) || !(box.height > 0)) return false;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return (
      x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height
    );
  }

  // Lines are tidied the way the desktop app tidies recognised text: NFC, runs of spaces and tabs
  // made one space, lines trimmed, at most one blank line in a row and none at either end.
  function tidyLines(raw) {
    const lines = String(raw ?? "")
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim());
    const kept = [];
    for (const line of lines) {
      if (line || (kept.length && kept[kept.length - 1])) kept.push(line);
    }
    while (kept.length && !kept[kept.length - 1]) kept.pop();
    return { text: kept.join("\n"), lineCount: kept.filter(Boolean).length };
  }

  // Turns the words found in a region (`text` plus a viewport box, `spaceBefore`/`spaceAfter`
  // when the page has white space there) into text in reading order: words whose boxes share a
  // row form a line, left to right; a gap taller than most of a line starts a new paragraph.
  function regionText(fragments) {
    const words = fragments
      .filter((fragment) => fragment.height > 0 && String(fragment.text ?? "").trim())
      .map((fragment) => ({ ...fragment, middle: fragment.top + fragment.height / 2 }))
      .sort((a, b) => a.middle - b.middle || a.left - b.left);

    const lines = [];
    for (const word of words) {
      const line = lines[lines.length - 1];
      const overlap = line
        ? Math.min(line.anchorTop + line.anchorHeight, word.top + word.height) -
          Math.max(line.anchorTop, word.top)
        : -1;
      if (line && overlap >= Math.min(line.anchorHeight, word.height) / 2) {
        line.words.push(word);
        line.bottom = Math.max(line.bottom, word.top + word.height);
      } else {
        lines.push({
          words: [word],
          anchorTop: word.top,
          anchorHeight: word.height,
          top: word.top,
          bottom: word.top + word.height,
        });
      }
    }

    const output = [];
    lines.forEach((line, index) => {
      const previous = lines[index - 1];
      if (previous) {
        const gap = line.top - previous.bottom;
        if (gap > Math.min(previous.anchorHeight, line.anchorHeight) * 0.75) output.push("");
      }
      let text = "";
      let before = null;
      for (const word of line.words.sort((a, b) => a.left - b.left)) {
        if (before) {
          const gap = word.left - (before.left + before.width);
          const spaced =
            before.spaceAfter ||
            word.spaceBefore ||
            gap > Math.min(before.height, word.height) * 0.2;
          if (spaced) text += " ";
        }
        text += word.text;
        before = word;
      }
      output.push(text);
    });
    return tidyLines(output.join("\n"));
  }

  // A region is remembered for "Recapture last region" where it sits on the page, not in the
  // window: its viewport box moved by how far the page was scrolled, and that scroll position,
  // so the same part of the page is found again after the page has scrolled. Bad input is null.
  function rememberRegion(rect, scroll) {
    const value = {
      left: Number(rect?.left) + Number(scroll?.left),
      top: Number(rect?.top) + Number(scroll?.top),
      width: Number(rect?.width),
      height: Number(rect?.height),
      scrollLeft: Number(scroll?.left),
      scrollTop: Number(scroll?.top),
    };
    if (!Object.values(value).every(Number.isFinite)) return null;
    if (value.width < 1 || value.height < 1) return null;
    return value;
  }

  // The remembered region's box in the window at a scroll position, or null when the window
  // does not show all of it there: a part of the region is never captured as if it were all.
  function regionInView(region, scroll, viewport, slack = 0.5) {
    const values = [region?.left, region?.top, region?.width, region?.height];
    if (!values.every(Number.isFinite) || !(region.width >= 1) || !(region.height >= 1)) {
      return null;
    }
    const rect = {
      left: region.left - scroll.left,
      top: region.top - scroll.top,
      width: region.width,
      height: region.height,
    };
    const inside =
      rect.left >= -slack &&
      rect.top >= -slack &&
      rect.left + rect.width <= viewport.width + slack &&
      rect.top + rect.height <= viewport.height + slack;
    return inside ? fitRectToBounds(rect, viewport) : null;
  }

  // The beautify frame's soft shadow, in CSS pixels: a blur, and a drop that puts it below.
  const FRAME_SHADOW = Object.freeze({ blur: 24, offsetY: 8, color: "rgba(15, 23, 42, 0.35)" });

  // Where an image goes when it is framed: the canvas grows by the padding on every side and the
  // image sits in the middle, its corners rounded. `frame` is in CSS pixels (padding, radius,
  // shadow on or off) and `scale` is the image's pixels per CSS pixel, so a frame looks the same
  // on any display. Null when there is no image or the framed one would not fit a canvas: the
  // image is then exported without a frame.
  function frameLayout(image, frame, scale) {
    if (!image || !frame || !(scale > 0)) return null;
    if (!(image.width >= 1 && image.height >= 1)) return null;
    const padding = Math.max(0, Math.round(frame.padding * scale));
    const width = image.width + padding * 2;
    const height = image.height + padding * 2;
    if (!fitsCanvas({ width, height })) return null;
    return {
      width,
      height,
      image: { x: padding, y: padding, width: image.width, height: image.height },
      radius: Math.min(
        Math.max(0, Math.round(frame.radius * scale)),
        Math.floor(Math.min(image.width, image.height) / 2),
      ),
      shadow: frame.shadow
        ? {
            blur: Math.round(FRAME_SHADOW.blur * scale),
            offsetY: Math.round(FRAME_SHADOW.offsetY * scale),
            color: FRAME_SHADOW.color,
          }
        : null,
    };
  }

  const api = Object.freeze({
    CANVAS_LIMITS,
    FRAME_SHADOW,
    boxCenterInRect,
    canScrollY,
    clamp,
    fitImage,
    fitRectToBounds,
    fitsCanvas,
    frameLayout,
    getCropMetrics,
    moveRectTo,
    planFullPage,
    planScrollCapture,
    rectFromPoints,
    regionInView,
    regionText,
    rememberRegion,
    resizeRect,
    scrollSlice,
  });

  scope.RegionSnapGeometry = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
