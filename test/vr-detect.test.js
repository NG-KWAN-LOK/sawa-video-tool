// node --test test/  — the VR format detection on synthetic frames.
const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/vr-detect.js");
const { parseName, detect } = globalThis.SawaVR;

// deterministic noise texture, values 40..255 (never "black")
function noise(seed) {
  let s = seed;
  return () => 40 + ((s = (s * 1103515245 + 12345) & 0x7fffffff) % 216);
}

// a frame whose pixels come from fn(x, y)
function frame(w, h, fn) {
  const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = fn(x, y);
  return { g, w, h };
}

// one eye: texture inside a circle of radius R (eye pixels) around the eye's center, black outside
function texture(w, h, seed) {
  const r = noise(seed), t = new Uint8Array(w * h);
  for (let i = 0; i < t.length; i++) t[i] = r();
  return (x, y) => t[(((y % h) + h) % h) * w + (((x % w) + w) % w)];
}

test("file names", () => {
  assert.deepEqual(parseName("trip_180_LR.mp4"), { layout: "sbs", proj: "180" });
  assert.deepEqual(parseName("clip_FISHEYE190_LR.mp4"), { layout: "sbs", proj: "fisheye", fishFov: 190 });
  assert.deepEqual(parseName("a_MKX200.mp4"), { proj: "fisheye", fishFov: 200 });
  assert.deepEqual(parseName("tour_360_TB.mp4"), { layout: "tb", proj: "360" });
  assert.deepEqual(parseName("scene_180x180_3dh.mp4"), { layout: "sbs", proj: "180" });
  assert.deepEqual(parseName("holiday_1080p_360p.mp4"), {});
});

test("side-by-side fisheye from the picture", () => {
  const tex = texture(160, 160, 1);
  const f = frame(320, 160, (x, y) => {
    const ex = x % 160, shift = x < 160 ? 0 : 3;
    return Math.hypot(ex + 0.5 - 80, y + 0.5 - 80) <= 79 ? tex(ex + shift, y) : 0;
  });
  const r = detect({ width: 3840, height: 1920, name: "video.mp4", frame: f });
  assert.equal(r.layout, "sbs");
  assert.equal(r.proj, "fisheye");
  assert.equal(r.fishFov, 180);
  assert.equal(r.circle, null);
  assert.equal(r.confident, true);
});

test("fisheye circle smaller than the eye is measured", () => {
  const tex = texture(160, 160, 2);
  const f = frame(320, 160, (x, y) => (Math.hypot((x % 160) + 0.5 - 80, y + 0.5 - 80) <= 60 ? tex(x % 160, y) : 0));
  const { circle } = detect({ width: 3840, height: 1920, name: "v.mp4", frame: f });
  assert.ok(circle, "a circle");
  assert.ok(Math.abs(circle.rx - 60 / 160) < 0.02 && Math.abs(circle.cx - 0.5) < 0.02, JSON.stringify(circle));
});

test("side-by-side 180° equirectangular", () => {
  const tex = texture(160, 160, 3);
  const f = frame(320, 160, (x, y) => tex((x % 160) + (x < 160 ? 0 : 2), y));
  const r = detect({ width: 7680, height: 3840, name: "v.mp4", frame: f });
  assert.deepEqual([r.layout, r.proj], ["sbs", "180"]);
});

test("mono 360°: the halves differ", () => {
  const tex = texture(320, 160, 4);
  const r = detect({ width: 4096, height: 2048, name: "v.mp4", frame: frame(320, 160, tex) });
  assert.deepEqual([r.layout, r.proj], ["mono", "360"]);
});

test("mono 360° whose top and bottom look alike is not top/bottom (each eye would be 4:1)", () => {
  const tex = texture(320, 80, 6);
  const r = detect({ width: 4096, height: 2048, name: "v.mp4", frame: frame(320, 160, (x, y) => tex(x, y % 80)) });
  assert.deepEqual([r.layout, r.proj], ["mono", "360"]);
});

test("top/bottom 360°", () => {
  const tex = texture(320, 160, 5);
  const r = detect({ width: 4096, height: 4096, name: "v.mp4", frame: frame(320, 320, (x, y) => tex(x + (y < 160 ? 0 : 2), y)) });
  assert.deepEqual([r.layout, r.proj], ["tb", "360"]);
});

test("a black frame is a guess, and the viewer's choice wins", () => {
  const black = frame(320, 160, () => 0);
  const r = detect({ width: 3840, height: 1920, name: "v.mp4", frame: black });
  assert.equal(r.confident, false);
  const fixed = detect({ width: 3840, height: 1920, name: "v.mp4", frame: black, fixed: { layout: "mono", proj: "fisheye", fishFov: 200 } });
  assert.deepEqual([fixed.layout, fixed.proj, fixed.fishFov], ["mono", "fisheye", 200]);
});
