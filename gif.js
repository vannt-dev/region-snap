/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
((scope) => {
  // Writes the shots of a burst as an animated GIF (GIF89a), inside the extension: no library,
  // no network. Each frame gets its own colour table of up to 256 colours: the frame's exact
  // colours when it has that few (screenshots of pages often do), otherwise a median-cut
  // reduction. Pixels less than half opaque, like the cut corners, become the frame's
  // transparent colour. Pure functions on RGBA buffers, so they run in tests without a browser.

  const MAX_FRAMES = 300;
  // Frames × width × height, after scaling. The page decodes one frame at a time, but the GIF
  // being written stays in memory until it is saved.
  const MAX_PIXELS = 60_000_000;
  // The largest width or height a GIF can describe.
  const MAX_SIDE = 65535;
  const MIN_DELAY_MS = 50;
  const MAX_DELAY_MS = 5000;
  const DEFAULT_DELAY_MS = 1000;
  const SCALES = Object.freeze([100, 75, 50]);
  // How many pixels a step of the encoder handles before it yields to the page.
  const STEP_PIXELS = 1 << 15;
  // A GIF of a screenshot comes out larger than its PNG: LZW packs less tightly than deflate.
  const GIF_PER_PNG_BYTE = 1.6;
  // Used when the shots' size is not known: bytes per pixel of a typical page screenshot.
  const BYTES_PER_PIXEL = 0.35;

  // The frame delay in ms: a number from 50 ms to 5 s, in whole hundredths of a second (the
  // GIF's unit). Anything that is not a number takes `fallback`.
  function clampDelay(value, fallback = DEFAULT_DELAY_MS) {
    const number = Number(value);
    const delay = Number.isFinite(number) ? number : fallback;
    const clamped = Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, delay));
    return Math.floor(clamped / 10) * 10;
  }

  // What a GIF of `frames` shots of `width` × `height` px at `scale` % would be: the frames it
  // keeps (the first MAX_FRAMES), its size, its pixel count, a size estimate in bytes (from
  // `sourceBytes`, the shots' PNG size, when given), and whether it can be made: `reason` is
  // "frames" for fewer than two shots, "pixels" when it is over the memory budget.
  function planGif({ frames, width, height, scale = 100, sourceBytes = 0 }) {
    const kept = Math.min(frames, MAX_FRAMES);
    const factor = scale / 100;
    const scaledWidth = Math.max(1, Math.round(width * factor));
    const scaledHeight = Math.max(1, Math.round(height * factor));
    const pixels = kept * scaledWidth * scaledHeight;
    const estimate = Math.round(
      800 +
        (sourceBytes > 0
          ? sourceBytes * (kept / Math.max(1, frames)) * factor * factor * GIF_PER_PNG_BYTE
          : pixels * BYTES_PER_PIXEL),
    );
    let reason = null;
    if (kept < 2) reason = "frames";
    else if (pixels > MAX_PIXELS || scaledWidth > MAX_SIDE || scaledHeight > MAX_SIDE) {
      reason = "pixels";
    }
    return {
      frames: kept,
      dropped: frames - kept,
      width: scaledWidth,
      height: scaledHeight,
      pixels,
      estimate,
      fits: reason === null,
      reason,
    };
  }

  // A frame's colours, reduced to at most 256: { palette (RGB triples, padded to a power of
  // two), indices (one per pixel), colours (entries in use), transparentIndex (-1 if none) }.
  // Written as a generator that yields between parts of its work; `quantize` runs it through.
  function* quantizeSteps(rgba, result) {
    const pixelCount = rgba.length >> 2;
    let transparent = false;
    // The exact colours, while there are no more than 256 of them.
    let exact = new Map();
    let lastColour = -1;
    // 15-bit bins (5 bits a channel): how many pixels fall in each, and the sum of their exact
    // colours, so a bin's colour is their mean.
    const counts = new Uint32Array(32768);
    const sums = new Float64Array(32768 * 3);
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      if (pixel % STEP_PIXELS === STEP_PIXELS - 1) yield;
      const at = pixel << 2;
      if (rgba[at + 3] < 128) {
        transparent = true;
        continue;
      }
      const r = rgba[at];
      const g = rgba[at + 1];
      const b = rgba[at + 2];
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[bin] += 1;
      sums[bin * 3] += r;
      sums[bin * 3 + 1] += g;
      sums[bin * 3 + 2] += b;
      const colour = (r << 16) | (g << 8) | b;
      if (exact && colour !== lastColour) {
        lastColour = colour;
        if (!exact.has(colour)) {
          if (exact.size >= 256) exact = null;
          else exact.set(colour, exact.size);
        }
      }
    }
    const limit = transparent ? 255 : 256;
    const indices = new Uint8Array(pixelCount);
    let colours;
    if (exact && exact.size <= limit) {
      colours = [...exact.keys()].map((colour) => [
        colour >> 16,
        (colour >> 8) & 255,
        colour & 255,
      ]);
    } else {
      colours = medianCut(counts, sums, limit);
      exact = null;
    }
    const transparentIndex = transparent ? colours.length : -1;
    const entries = Math.max(2, 2 ** Math.ceil(Math.log2(colours.length + (transparent ? 1 : 0))));
    const palette = new Uint8Array(entries * 3);
    colours.forEach((colour, index) => palette.set(colour, index * 3));

    // Nearest palette entry for each bin, worked out the first time the bin is met.
    const nearest = exact ? null : new Int16Array(32768).fill(-1);
    lastColour = -1;
    let lastIndex = 0;
    for (let pixel = 0; pixel < pixelCount; pixel += 1) {
      if (pixel % STEP_PIXELS === STEP_PIXELS - 1) yield;
      const at = pixel << 2;
      if (rgba[at + 3] < 128) {
        indices[pixel] = transparentIndex;
        continue;
      }
      const r = rgba[at];
      const g = rgba[at + 1];
      const b = rgba[at + 2];
      const colour = (r << 16) | (g << 8) | b;
      if (colour !== lastColour) {
        lastColour = colour;
        if (exact) {
          lastIndex = exact.get(colour);
        } else {
          const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          if (nearest[bin] < 0) {
            const count = counts[bin];
            nearest[bin] = closest(
              colours,
              sums[bin * 3] / count,
              sums[bin * 3 + 1] / count,
              sums[bin * 3 + 2] / count,
            );
          }
          lastIndex = nearest[bin];
        }
      }
      indices[pixel] = lastIndex;
    }
    Object.assign(result, { palette, indices, colours: colours.length, transparentIndex });
  }

  // Runs a generator of steps to its end.
  function drain(steps) {
    while (!steps.next().done);
  }

  function quantize(rgba) {
    const result = {};
    drain(quantizeSteps(rgba, result));
    return result;
  }

  function closest(colours, r, g, b) {
    let best = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < colours.length; index += 1) {
      const [cr, cg, cb] = colours[index];
      const distance = (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    return best;
  }

  const channelOf = (bin, channel) => (bin >> (10 - channel * 5)) & 31;

  // Splits the colour space of the used bins into at most `limit` boxes, always cutting the box
  // whose pixels spread widest, at the pixel median of its longest side. Each box becomes the
  // mean colour of its pixels.
  function medianCut(counts, sums, limit) {
    const used = [];
    for (let bin = 0; bin < counts.length; bin += 1) if (counts[bin]) used.push(bin);
    const describe = (bins) => {
      let count = 0;
      const low = [31, 31, 31];
      const high = [0, 0, 0];
      for (const bin of bins) {
        count += counts[bin];
        for (let channel = 0; channel < 3; channel += 1) {
          const value = channelOf(bin, channel);
          if (value < low[channel]) low[channel] = value;
          if (value > high[channel]) high[channel] = value;
        }
      }
      const ranges = high.map((value, channel) => value - low[channel]);
      const axis = ranges.indexOf(Math.max(...ranges));
      return { bins, count, axis, score: count * (ranges[axis] + 1) };
    };
    const boxes = [describe(used)];
    while (boxes.length < limit) {
      let pick = -1;
      for (let index = 0; index < boxes.length; index += 1) {
        if (boxes[index].bins.length > 1 && (pick < 0 || boxes[index].score > boxes[pick].score)) {
          pick = index;
        }
      }
      if (pick < 0) break;
      const { bins, count, axis } = boxes[pick];
      bins.sort((a, b) => channelOf(a, axis) - channelOf(b, axis));
      let seen = 0;
      let cut = 1;
      for (; cut < bins.length - 1; cut += 1) {
        seen += counts[bins[cut - 1]];
        if (seen * 2 >= count) break;
      }
      boxes.splice(pick, 1, describe(bins.slice(0, cut)), describe(bins.slice(cut)));
    }
    return boxes.map(({ bins, count }) => {
      const total = [0, 0, 0];
      for (const bin of bins) {
        for (let channel = 0; channel < 3; channel += 1) total[channel] += sums[bin * 3 + channel];
      }
      return total.map((value) => Math.round(value / count));
    });
  }

  // GIF's variable-length LZW over the colour indices, packed least significant bit first. It
  // starts with a clear code, starts over with another when the table reaches 4096 codes, and
  // ends with the end code. The table is a hash of (prefix code, next index) pairs.
  const HASH_SIZE = 5003;
  function* lzwSteps(indices, minCodeSize, out) {
    const clearCode = 1 << minCodeSize;
    const endCode = clearCode + 1;
    const keys = new Int32Array(HASH_SIZE).fill(-1);
    const codes = new Int32Array(HASH_SIZE);
    let codeSize = minCodeSize + 1;
    let nextCode = clearCode + 2;
    let maxCode = (1 << codeSize) - 1;
    let clearing = false;
    let bits = 0;
    let bitCount = 0;

    const emit = (code) => {
      bits |= code << bitCount;
      bitCount += codeSize;
      while (bitCount >= 8) {
        out.push(bits & 255);
        bits >>>= 8;
        bitCount -= 8;
      }
      // A code past what the width can hold widens it; after a clear it starts over.
      if (clearing) {
        codeSize = minCodeSize + 1;
        maxCode = (1 << codeSize) - 1;
        clearing = false;
      } else if (nextCode > maxCode && codeSize < 12) {
        codeSize += 1;
        maxCode = codeSize === 12 ? 4096 : (1 << codeSize) - 1;
      }
    };

    emit(clearCode);
    if (indices.length) {
      let prefix = indices[0];
      for (let at = 1; at < indices.length; at += 1) {
        if (at % STEP_PIXELS === 0) yield;
        const next = indices[at];
        const key = (next << 12) | prefix;
        let slot = (next << 4) ^ prefix;
        if (keys[slot] === key) {
          prefix = codes[slot];
          continue;
        }
        if (keys[slot] >= 0) {
          const probe = slot === 0 ? 1 : HASH_SIZE - slot;
          let found = false;
          do {
            slot -= probe;
            if (slot < 0) slot += HASH_SIZE;
            if (keys[slot] === key) {
              found = true;
              break;
            }
          } while (keys[slot] >= 0);
          if (found) {
            prefix = codes[slot];
            continue;
          }
        }
        emit(prefix);
        prefix = next;
        if (nextCode < 4096) {
          codes[slot] = nextCode;
          keys[slot] = key;
          nextCode += 1;
        } else {
          keys.fill(-1);
          nextCode = clearCode + 2;
          clearing = true;
          emit(clearCode);
        }
      }
      emit(prefix);
    }
    emit(endCode);
    if (bitCount > 0) out.push(bits & 255);
  }

  function lzwEncode(indices, minCodeSize) {
    const out = [];
    drain(lzwSteps(indices, minCodeSize, out));
    return Uint8Array.from(out);
  }

  // Collects bytes in chunks, so a large GIF is not copied each time it grows.
  function createByteSink() {
    const chunks = [];
    let current = new Uint8Array(1 << 16);
    let used = 0;
    let size = 0;
    return {
      push(value) {
        if (used === current.length) {
          chunks.push(current);
          current = new Uint8Array(current.length);
          used = 0;
        }
        current[used] = value;
        used += 1;
        size += 1;
      },
      pushAll(values) {
        for (const value of values) this.push(value);
      },
      word(value) {
        this.push(value & 255);
        this.push((value >> 8) & 255);
      },
      get size() {
        return size;
      },
      bytes() {
        const all = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          all.set(chunk, offset);
          offset += chunk.length;
        }
        all.set(current.subarray(0, used), offset);
        return all;
      },
    };
  }

  const ascii = (text) => Array.from(text, (character) => character.charCodeAt(0));

  // An animated GIF of `width` × `height` px, every frame the full size. `loop` repeats it
  // forever; otherwise it plays once. `addFrame(rgba, delayMs)` adds a frame at once;
  // `frameSteps` does the same in parts, yielding so the page can draw in between.
  function createEncoder({ width, height, loop = true }) {
    const sink = createByteSink();
    sink.pushAll(ascii("GIF89a"));
    sink.word(width);
    sink.word(height);
    // No global colour table (each frame brings its own), 8 bits of colour resolution.
    sink.push(0x70);
    sink.push(0);
    sink.push(0);
    if (loop) {
      sink.pushAll([0x21, 0xff, 0x0b, ...ascii("NETSCAPE2.0"), 0x03, 0x01, 0x00, 0x00, 0x00]);
    }
    let finished = false;

    function* frameSteps(rgba, delayMs) {
      if (finished) throw new Error("The GIF is already finished.");
      if (rgba.length !== width * height * 4) {
        throw new Error(`A frame must be ${width} × ${height} px: its size does not match.`);
      }
      const frame = {};
      yield* quantizeSteps(rgba, frame);
      const tableBits = Math.log2(frame.palette.length / 3);
      const transparent = frame.transparentIndex >= 0;
      // Graphic control: see-through frames are cleared before the next one is drawn, so the
      // frame under them does not show through.
      sink.pushAll([0x21, 0xf9, 0x04, ((transparent ? 2 : 1) << 2) | (transparent ? 1 : 0)]);
      sink.word(Math.round(clampDelay(delayMs) / 10));
      sink.push(transparent ? frame.transparentIndex : 0);
      sink.push(0);
      // Image descriptor: the whole screen, a local colour table, not interlaced.
      sink.push(0x2c);
      sink.word(0);
      sink.word(0);
      sink.word(width);
      sink.word(height);
      sink.push(0x80 | (tableBits - 1));
      sink.pushAll(frame.palette);
      const minCodeSize = Math.max(2, tableBits);
      sink.push(minCodeSize);
      const data = [];
      yield* lzwSteps(frame.indices, minCodeSize, data);
      for (let at = 0; at < data.length; at += 255) {
        const block = data.slice(at, at + 255);
        sink.push(block.length);
        sink.pushAll(block);
      }
      sink.push(0);
    }

    return {
      frameSteps,
      addFrame(rgba, delayMs) {
        drain(frameSteps(rgba, delayMs));
      },
      get size() {
        return sink.size;
      },
      finish() {
        if (!finished) sink.push(0x3b);
        finished = true;
        return sink.bytes();
      },
    };
  }

  const api = Object.freeze({
    DEFAULT_DELAY_MS,
    MAX_DELAY_MS,
    MAX_FRAMES,
    MAX_PIXELS,
    MIN_DELAY_MS,
    SCALES,
    clampDelay,
    createEncoder,
    lzwEncode,
    planGif,
    quantize,
  });

  scope.RegionSnapGif = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
