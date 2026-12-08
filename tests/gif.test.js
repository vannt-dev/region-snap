const assert = require("node:assert/strict");
const test = require("node:test");
const gif = require("../gif.js");

// A small GIF reader written for these tests from the GIF89a specification: the blocks, the
// colour tables, the extensions, and an LZW decoder of its own, so the encoder is checked
// against a second implementation rather than against itself.
function lzwDecode(bytes, minCodeSize, pixelCount) {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  const output = [];
  let codeSize = minCodeSize + 1;
  let dictionary = [];
  const reset = () => {
    dictionary = [];
    for (let index = 0; index < clear; index += 1) dictionary.push([index]);
    dictionary.push(null, null);
    codeSize = minCodeSize + 1;
  };
  reset();
  let bitBuffer = 0;
  let bitCount = 0;
  let position = 0;
  let previous = null;
  let sawClear = false;
  for (;;) {
    while (bitCount < codeSize) {
      if (position >= bytes.length) throw new Error("LZW data ended without an end code");
      bitBuffer |= bytes[position] << bitCount;
      position += 1;
      bitCount += 8;
    }
    const code = bitBuffer & ((1 << codeSize) - 1);
    bitBuffer >>>= codeSize;
    bitCount -= codeSize;
    if (code === clear) {
      reset();
      previous = null;
      sawClear = true;
      continue;
    }
    assert.ok(sawClear, "the data must start with a clear code");
    if (code === end) break;
    let entry;
    if (code < dictionary.length && dictionary[code]) entry = dictionary[code];
    else if (code === dictionary.length && previous) entry = [...previous, previous[0]];
    else throw new Error(`bad LZW code ${code} with ${dictionary.length} entries`);
    output.push(...entry);
    if (previous) {
      if (dictionary.length < 4096) dictionary.push([...previous, entry[0]]);
      if (dictionary.length === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    previous = entry;
  }
  assert.equal(output.length, pixelCount, "the frame decodes to one index per pixel");
  return Uint8Array.from(output);
}

function readGif(bytes) {
  let at = 0;
  const byte = () => bytes[at++];
  const word = () => {
    const value = bytes[at] | (bytes[at + 1] << 8);
    at += 2;
    return value;
  };
  const text = (length) => {
    const value = String.fromCharCode(...bytes.subarray(at, at + length));
    at += length;
    return value;
  };
  const subBlocks = () => {
    const parts = [];
    for (let size = byte(); size; size = byte()) {
      assert.ok(size <= 255);
      parts.push(...bytes.subarray(at, at + size));
      at += size;
    }
    return Uint8Array.from(parts);
  };
  const result = { header: text(6), frames: [], loop: null };
  result.width = word();
  result.height = word();
  const packed = byte();
  result.background = byte();
  result.aspect = byte();
  if (packed & 0x80) at += 3 * (1 << ((packed & 7) + 1));
  let control = null;
  for (;;) {
    const introducer = byte();
    if (introducer === 0x3b) break;
    if (introducer === 0x21) {
      const label = byte();
      if (label === 0xf9) {
        assert.equal(byte(), 4);
        const flags = byte();
        control = {
          disposal: (flags >> 2) & 7,
          delay: word(),
          transparentIndex: flags & 1 ? byte() : (byte(), -1),
        };
        assert.equal(byte(), 0);
      } else if (label === 0xff) {
        assert.equal(byte(), 11);
        const name = text(11);
        const data = subBlocks();
        if (name === "NETSCAPE2.0") result.loop = data[1] | (data[2] << 8);
      } else {
        subBlocks();
      }
      continue;
    }
    assert.equal(introducer, 0x2c, `unexpected block 0x${introducer.toString(16)}`);
    const frame = { ...control, left: word(), top: word(), width: word(), height: word() };
    const flags = byte();
    assert.ok(flags & 0x80, "each frame carries its own colour table");
    assert.equal(flags & 0x40, 0, "frames are not interlaced");
    const entries = 1 << ((flags & 7) + 1);
    frame.palette = bytes.slice(at, at + entries * 3);
    at += entries * 3;
    frame.minCodeSize = byte();
    frame.indices = lzwDecode(subBlocks(), frame.minCodeSize, frame.width * frame.height);
    result.frames.push(frame);
    control = null;
  }
  assert.equal(at, bytes.length, "nothing follows the trailer");
  return result;
}

// The colours a decoded frame shows, as RGBA, with its transparent index as alpha 0.
function frameColours(frame) {
  const rgba = new Uint8Array(frame.indices.length * 4);
  frame.indices.forEach((index, pixel) => {
    rgba.set(frame.palette.subarray(index * 3, index * 3 + 3), pixel * 4);
    rgba[pixel * 4 + 3] = index === frame.transparentIndex ? 0 : 255;
  });
  return rgba;
}

function solid(width, height, [r, g, b, a = 255]) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) rgba.set([r, g, b, a], pixel * 4);
  return rgba;
}

// A deterministic pseudo-random image: enough distinct runs to fill the LZW table many times.
function noise(width, height, colours, seed = 7) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const choice = (next() >>> 12) % colours;
    rgba.set([(choice * 37) & 255, (choice * 91) & 255, (choice * 53) & 255, 255], pixel * 4);
  }
  return rgba;
}

function encode(width, height, frames, options = {}) {
  const encoder = gif.createEncoder({ width, height, loop: true, ...options });
  for (const { rgba, delay } of frames) encoder.addFrame(rgba, delay);
  return encoder.finish();
}

test("the file starts with a GIF89a header and the logical screen of the frames", () => {
  const bytes = encode(300, 2, [{ rgba: solid(300, 2, [10, 20, 30]), delay: 1000 }]);
  assert.deepEqual([...bytes.subarray(0, 6)], [...Buffer.from("GIF89a")]);
  // Width 300 = 0x012c and height 2, little-endian.
  assert.deepEqual([...bytes.subarray(6, 10)], [0x2c, 0x01, 0x02, 0x00]);
  assert.equal(bytes[10] & 0x80, 0, "no global colour table: each frame has its own");
  assert.equal(bytes.at(-1), 0x3b, "the trailer ends the file");
});

test("a looping GIF carries the NETSCAPE2.0 extension with a count of 0, right after the screen", () => {
  const bytes = encode(2, 2, [{ rgba: solid(2, 2, [1, 2, 3]), delay: 100 }]);
  assert.deepEqual(
    [...bytes.subarray(13, 32)],
    [0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0"), 0x03, 0x01, 0x00, 0x00, 0x00],
  );
  const once = encode(2, 2, [{ rgba: solid(2, 2, [1, 2, 3]), delay: 100 }], { loop: false });
  assert.equal(Buffer.from(once).includes(Buffer.from("NETSCAPE2.0")), false, "plays once");
  assert.equal(readGif(once).loop, null);
});

test("each frame's graphic control extension holds its delay in hundredths of a second", () => {
  const bytes = encode(4, 3, [
    { rgba: solid(4, 3, [255, 0, 0]), delay: 1000 },
    { rgba: solid(4, 3, [0, 255, 0]), delay: 50 },
    { rgba: solid(4, 3, [0, 0, 255]), delay: 5000 },
  ]);
  const controls = [];
  for (let at = 0; at < bytes.length - 8; at += 1) {
    if (bytes[at] === 0x21 && bytes[at + 1] === 0xf9 && bytes[at + 2] === 4) {
      controls.push([...bytes.subarray(at, at + 8)]);
    }
  }
  assert.deepEqual(
    controls.map((block) => block.slice(4, 6)),
    [
      [0x64, 0x00],
      [0x05, 0x00],
      [0xf4, 0x01],
    ],
  );
  for (const block of controls) assert.equal(block[7], 0, "the block terminator follows");
  const decoded = readGif(bytes);
  assert.equal(decoded.loop, 0);
  assert.deepEqual(
    decoded.frames.map((frame) => frame.delay),
    [100, 5, 500],
  );
  assert.deepEqual(
    decoded.frames.map((frame) => [frame.left, frame.top, frame.width, frame.height]),
    [
      [0, 0, 4, 3],
      [0, 0, 4, 3],
      [0, 0, 4, 3],
    ],
  );
});

test("an image of few colours keeps them exactly and round-trips through LZW", () => {
  const width = 7;
  const height = 5;
  const colours = [
    [37, 99, 235],
    [255, 255, 255],
    [17, 24, 39],
    [239, 68, 68],
  ];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    rgba.set([...colours[(pixel * 3 + (pixel >> 2)) % 4], 255], pixel * 4);
  }
  const decoded = readGif(encode(width, height, [{ rgba, delay: 200 }]));
  assert.deepEqual([...frameColours(decoded.frames[0])], [...rgba]);
  assert.equal(decoded.frames[0].minCodeSize, 2, "the smallest LZW code size is 2");
  assert.equal(decoded.frames[0].palette.length, 4 * 3, "four colours need a table of four");
  assert.equal(decoded.frames[0].transparentIndex, -1);
});

test("one and two colour frames, and a long run of one colour, decode back exactly", () => {
  for (const rgba of [solid(1, 1, [9, 9, 9]), solid(64, 64, [200, 10, 10])]) {
    const size = Math.sqrt(rgba.length / 4);
    const decoded = readGif(encode(size, size, [{ rgba, delay: 100 }]));
    assert.deepEqual([...frameColours(decoded.frames[0])], [...rgba]);
  }
  const stripes = new Uint8ClampedArray(9 * 4 * 4);
  for (let pixel = 0; pixel < 36; pixel += 1) {
    stripes.set(pixel % 9 < 4 ? [0, 0, 0, 255] : [255, 255, 255, 255], pixel * 4);
  }
  const decoded = readGif(encode(9, 4, [{ rgba: stripes, delay: 100 }]));
  assert.deepEqual([...frameColours(decoded.frames[0])], [...stripes]);
});

test("a noisy frame fills the LZW table several times and still decodes exactly", () => {
  const width = 211;
  const height = 197;
  const rgba = noise(width, height, 200);
  const decoded = readGif(encode(width, height, [{ rgba, delay: 100 }]));
  assert.equal(decoded.frames[0].minCodeSize, 8);
  assert.deepEqual([...frameColours(decoded.frames[0])], [...rgba]);
});

test("lzwEncode round-trips index streams of every code size", () => {
  for (const bits of [2, 3, 5, 8]) {
    const values = 1 << bits;
    const indices = new Uint8Array(20000);
    let state = bits;
    for (let at = 0; at < indices.length; at += 1) {
      state = (state * 69069 + 1) >>> 0;
      // Runs of repeats as well as noise, so both long and short strings are coded.
      indices[at] = at % 300 < 120 ? (at >> 5) % values : state % values;
    }
    const coded = gif.lzwEncode(indices, bits);
    assert.deepEqual([...lzwDecode(coded, bits, indices.length)], [...indices]);
  }
});

test("more than 256 colours are reduced to a table of 256 close to the original", () => {
  const width = 64;
  const height = 64;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      rgba.set([x * 4, y * 4, (x + y) * 2, 255], (y * width + x) * 4);
    }
  }
  const quantised = gif.quantize(rgba);
  assert.ok(quantised.colours <= 256);
  assert.ok(quantised.colours > 200, "a gradient uses most of the table");
  assert.equal(quantised.palette.length, 256 * 3);
  const decoded = readGif(encode(width, height, [{ rgba, delay: 100 }]));
  const shown = frameColours(decoded.frames[0]);
  let worst = 0;
  for (let at = 0; at < rgba.length; at += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      worst = Math.max(worst, Math.abs(shown[at + channel] - rgba[at + channel]));
    }
  }
  assert.ok(worst <= 24, `every pixel stays near its colour, worst channel error ${worst}`);
});

test("see-through pixels, like the rounded corners, become the frame's transparent colour", () => {
  const rgba = solid(4, 4, [30, 60, 90]);
  rgba.set([0, 0, 0, 0], 0);
  rgba.set([255, 255, 255, 40], 15 * 4);
  const decoded = readGif(encode(4, 4, [{ rgba, delay: 100 }]));
  const [frame] = decoded.frames;
  assert.ok(frame.transparentIndex >= 0);
  assert.equal(frame.disposal, 2, "a frame with see-through pixels clears before the next one");
  assert.equal(frame.indices[0], frame.transparentIndex);
  assert.equal(frame.indices[15], frame.transparentIndex);
  assert.notEqual(frame.indices[5], frame.transparentIndex);
  const opaque = readGif(encode(2, 2, [{ rgba: solid(2, 2, [1, 1, 1]), delay: 100 }]));
  assert.equal(opaque.frames[0].transparentIndex, -1);
});

test("frames can be encoded in steps, so a long burst does not freeze the page", () => {
  const rgba = noise(300, 300, 120);
  const encoder = gif.createEncoder({ width: 300, height: 300, loop: true });
  let steps = 0;
  const work = encoder.frameSteps(rgba, 1000);
  while (!work.next().done) steps += 1;
  assert.ok(steps >= 3, `a 300 × 300 frame yields between parts of its work, got ${steps}`);
  assert.ok(encoder.size > 0);
  const stepped = encoder.finish();
  assert.deepEqual([...stepped], [...encode(300, 300, [{ rgba, delay: 1000 }])]);
});

test("a frame of the wrong size is refused", () => {
  const encoder = gif.createEncoder({ width: 3, height: 3, loop: true });
  assert.throws(() => encoder.addFrame(solid(2, 2, [0, 0, 0]), 100), /size/);
});

test("the delay is clamped to 50 ms - 5 s and rounded to the GIF's hundredths", () => {
  assert.equal(gif.clampDelay(1000), 1000);
  assert.equal(gif.clampDelay(20), 50);
  assert.equal(gif.clampDelay(9000), 5000);
  assert.equal(gif.clampDelay(1234), 1230);
  assert.equal(gif.clampDelay("250"), 250);
  assert.equal(gif.clampDelay("abc", 2000), 2000);
  assert.equal(gif.clampDelay(Number.NaN), 1000);
});

test("planGif scales the frames and estimates the file from the shots' own size", () => {
  const plan = gif.planGif({ frames: 5, width: 801, height: 401, scale: 50, sourceBytes: 1e6 });
  assert.equal(plan.fits, true);
  assert.equal(plan.frames, 5);
  assert.equal(plan.dropped, 0);
  assert.deepEqual([plan.width, plan.height], [401, 201]);
  assert.equal(plan.pixels, 5 * 401 * 201);
  assert.ok(plan.estimate > 0 && plan.estimate < 1e6, "a half-size GIF is smaller than the shots");
  const full = gif.planGif({ frames: 5, width: 801, height: 401, scale: 100, sourceBytes: 1e6 });
  assert.ok(full.estimate > plan.estimate);
  assert.deepEqual([full.width, full.height], [801, 401]);
  assert.deepEqual(gif.SCALES, [100, 75, 50]);
});

test("planGif keeps the first 300 frames and says how many were left out", () => {
  const plan = gif.planGif({ frames: 320, width: 100, height: 100, scale: 100 });
  assert.equal(gif.MAX_FRAMES, 300);
  assert.equal(plan.frames, 300);
  assert.equal(plan.dropped, 20);
  assert.equal(plan.fits, true);
  assert.equal(gif.planGif({ frames: 300, width: 10, height: 10, scale: 100 }).dropped, 0);
});

test("planGif refuses a GIF over the memory budget, and a smaller scale can bring it under", () => {
  // 20 shots of a 2560 × 1440 region: about 74 million pixels at full size.
  const big = { frames: 20, width: 2560, height: 1440 };
  const full = gif.planGif({ ...big, scale: 100 });
  assert.ok(full.pixels > gif.MAX_PIXELS);
  assert.equal(full.fits, false);
  assert.equal(full.reason, "pixels");
  const half = gif.planGif({ ...big, scale: 50 });
  assert.equal(half.fits, true);
  assert.equal(half.reason, null);
  const tooWide = gif.planGif({ frames: 2, width: 70000, height: 10, scale: 100 });
  assert.equal(tooWide.fits, false);
  assert.equal(tooWide.reason, "pixels");
  assert.equal(gif.planGif({ frames: 1, width: 10, height: 10, scale: 100 }).fits, false);
  assert.equal(gif.planGif({ frames: 1, width: 10, height: 10, scale: 100 }).reason, "frames");
});
