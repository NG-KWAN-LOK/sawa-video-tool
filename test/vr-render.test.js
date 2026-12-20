// node --test test/  — the view matrix of the VR renderer (horizon roll).
const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/vr-render.js");
const { viewMatrix } = globalThis.SawaVR;

const near = (m, want) => want.forEach((w, i) => assert.ok(Math.abs(m[i] - w) < 1e-9, `m[${i}] = ${m[i]}, want ${w}`));

test("straight ahead, no roll: identity", () => {
  near(viewMatrix({ yaw: 0, pitch: 0, roll: 0 }), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  near(viewMatrix({ yaw: 0, pitch: 0 }), [1, 0, 0, 0, 1, 0, 0, 0, 1]); // roll may be missing
});

test("roll > 0 turns the picture clockwise: screen right shows what was above", () => {
  near(viewMatrix({ yaw: 0, pitch: 0, roll: 90 }).slice(0, 3), [0, 1, 0]);
});

test("roll turns the video, not the screen: looking sideways it moves the view", () => {
  near(viewMatrix({ yaw: 90, pitch: 0, roll: 0 }).slice(6), [1, 0, 0]);
  near(viewMatrix({ yaw: 90, pitch: 0, roll: 90 }).slice(6), [0, 1, 0]);
});
