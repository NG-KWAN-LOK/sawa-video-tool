// node --test test/  — chapters and lyrics read from hand-built MP3 and MP4 bytes, and LRC parsing.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const cat = (...parts) => Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))));
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const synchsafe = (n) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
const utf16 = (s) => cat([0xff, 0xfe], Buffer.from(s, "utf16le"));

// ID3v2.4: frame = id, synchsafe size, 2 flag bytes, data
const frame = (id, ...data) => { const d = cat(...data); return cat(Buffer.from(id), synchsafe(d.length), [0, 0], d); };
const id3 = (...frames) => { const body = cat(...frames); return cat(Buffer.from("ID3"), [4, 0, 0], synchsafe(body.length), body); };
const chap = (id, ms, tit2) => frame("CHAP", Buffer.from(id + "\0"), u32(ms), u32(ms + 1000), u32(~0 >>> 0), u32(~0 >>> 0), tit2);

// MP4 box = size, type, body
const box = (type, ...body) => { const b = cat(...body); return cat(u32(8 + b.length), Buffer.from(type), b); };
const chpl = (list) => box("chpl", [1, 0, 0, 0, 0, 0, 0, 0, list.length], ...list.map(([sec, title]) => {
  const t = Buffer.from(title);
  const ts = Buffer.alloc(8); ts.writeBigUInt64BE(BigInt(sec * 1e7));
  return cat(ts, [t.length], t);
}));

// fetch over in-memory files, with Range like Chrome's file:// fetch
const files = {};
globalThis.fetch = async (url, opts = {}) => {
  const buf = files[url];
  const r = /bytes=(\d*)-(\d*)/.exec((opts.headers || {}).Range || "");
  let s = 0, e = buf.length - 1;
  if (r && r[1] === "") s = Math.max(0, buf.length - +r[2]);
  else if (r) { s = +r[1]; if (r[2] !== "") e = Math.min(e, +r[2]); }
  const body = buf.slice(s, e + 1);
  return {
    status: r ? 206 : 200,
    headers: { get: (h) => (h === "Content-Range" && r ? `bytes ${s}-${e}/${buf.length}` : null) },
    arrayBuffer: async () => body.buffer,
  };
};

let onMessage;
globalThis.chrome = { runtime: { onMessage: { addListener: (f) => (onMessage = f) }, onInstalled: { addListener() {} } } };
vm.runInThisContext(fs.readFileSync(path.join(__dirname, "../src/background.js"), "utf8"));
const ask = (type, url) => new Promise((ok) => onMessage({ type, url }, null, ok));

globalThis.location = { protocol: "about:" }; // lyrics.js stops at its file:// check, after exporting parseLrc
require("../src/lyrics.js");
const { parseLrc } = globalThis.SawaLrc;

const LRC = "[ti:Song]\n[offset:500]\n[00:01.50]Hello\n[00:03.00][00:05]World";

test("MP3: CHAP chapters and USLT lyrics from the ID3 tag", async () => {
  files["file:///a.mp3"] = cat(id3(
    chap("c2", 61500, frame("TIT2", [1], utf16("第二章"))),
    chap("c1", 0, frame("TIT2", [3], Buffer.from("Encore <Live>"))),
    frame("USLT", [1], Buffer.from("eng"), utf16(""), [0, 0], utf16(LRC)),
  ), new Uint8Array(500));

  const { chapters } = await ask("cvt-get-chapters", "file:///a.mp3");
  assert.deepEqual(chapters, [{ time: 0, title: "Encore <Live>" }, { time: 61.5, title: "第二章" }]);
  const { lyrics } = await ask("cvt-get-lyrics", "file:///a.mp3");
  assert.equal(lyrics, LRC);
});

test("MP4: Nero chpl chapters from a moov at the end", async () => {
  files["file:///b.m4b"] = cat(
    box("ftyp", Buffer.from("M4B ")),
    box("mdat", new Uint8Array(2000)),
    box("moov", box("mvhd", new Uint8Array(100)), box("udta", chpl([[0, "Intro"], [90.5, "Encore <Live>"]]))),
  );
  const { chapters } = await ask("cvt-get-chapters", "file:///b.m4b");
  assert.deepEqual(chapters, [{ time: 0, title: "Intro" }, { time: 90.5, title: "Encore <Live>" }]);
});

test("LRC: times, several stamps on one line, [offset:] and meta", () => {
  const { lines, meta } = parseLrc(LRC);
  assert.deepEqual(meta, { title: "Song" });
  assert.deepEqual(lines, [{ time: 1, text: "Hello" }, { time: 2.5, text: "World" }, { time: 4.5, text: "World" }]);
});
