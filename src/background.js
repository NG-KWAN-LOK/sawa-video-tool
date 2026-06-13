"use strict";

const TAIL = 8 * 1024 * 1024;

const dvOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const fourcc = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

function findBox(buf, type, start = 0, end = buf.length) {
  const dv = dvOf(buf);
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p);
    const t = fourcc(buf, p + 4);
    let head = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); head = 16; }
    else if (size === 0) size = end - p;
    if (t === type) return { offset: p, size, ps: p + head, pe: p + size };
    if (size < 8) break;
    p += size;
  }
  return null;
}

function parseChpl(payload) {
  const dv = dvOf(payload);
  const dec = new TextDecoder("utf-8");
  let p = 8;
  const count = payload[p]; p += 1;
  const out = [];
  for (let i = 0; i < count && p + 9 <= payload.length; i++) {
    const ts = Number(dv.getBigUint64(p)); p += 8;
    const len = payload[p]; p += 1;
    const title = dec.decode(payload.subarray(p, p + len)); p += len;
    out.push({ time: ts / 1e7, title });
  }
  return out;
}

function chaptersFromMoov(moovBuf, dbg) {
  const moov = findBox(moovBuf, "moov");
  if (dbg) dbg.hierMoov = !!moov;
  if (!moov) return null;
  const udta = findBox(moovBuf, "udta", moov.ps, moov.pe);
  if (dbg) dbg.hierUdta = !!udta;
  if (!udta) return null;
  const chpl = findBox(moovBuf, "chpl", udta.ps, udta.pe);
  if (dbg) dbg.hierChpl = !!chpl;
  if (!chpl) return null;
  const ch = parseChpl(moovBuf.subarray(chpl.ps, chpl.pe));
  if (dbg) dbg.hierCount = ch ? ch.length : 0;
  return ch && ch.length ? ch : null;
}

function validChapters(ch) {
  if (!ch || ch.length < 1 || ch.length > 2000) return false;
  let prev = -1;
  for (const c of ch) {
    if (!Number.isFinite(c.time) || c.time < 0 || c.time > 360000) return false;
    if (c.time + 0.01 < prev) return false;
    prev = c.time;
    if (typeof c.title !== "string") return false;
  }
  return true;
}

function scanForChpl(buf, dbg) {
  if (!buf) { if (dbg) dbg.scanFound = false; return null; }
  const dv = dvOf(buf);
  for (let i = 4; i + 8 <= buf.length; i++) {
    if (buf[i] !== 0x63 || buf[i + 1] !== 0x68 || buf[i + 2] !== 0x70 || buf[i + 3] !== 0x6c) continue;
    const sizeOff = i - 4;
    let size = dv.getUint32(sizeOff);
    if (size < 16 || sizeOff + size > buf.length) size = buf.length - sizeOff;
    const payload = buf.subarray(i + 4, sizeOff + size);
    let ch = null;
    try { ch = parseChpl(payload); } catch (_) { ch = null; }
    if (validChapters(ch)) {
      if (dbg) { dbg.scanFound = true; dbg.scanCount = ch.length; dbg.scanAt = sizeOff; }
      return ch;
    }
  }
  if (dbg) dbg.scanFound = false;
  return null;
}

function locateMoov(buf, baseOffset, total) {
  const dv = dvOf(buf);
  for (let p = 4; p + 8 <= buf.length; p++) {
    if (buf[p] !== 0x6d || buf[p + 1] !== 0x6f || buf[p + 2] !== 0x6f || buf[p + 3] !== 0x76) continue;
    const sizeOff = p - 4;
    const size = dv.getUint32(sizeOff);
    if (size < 16) continue;
    const boxStartFile = baseOffset + sizeOff;
    if (boxStartFile + size > total + 16) continue;
    if (sizeOff + size <= buf.length) {
      const cand = buf.subarray(sizeOff, sizeOff + size);
      if (findBox(cand, "mvhd", 8, cand.length) || findBox(cand, "trak", 8, cand.length)) return cand;
    } else {
      return { needMore: true, fileOffset: boxStartFile, size };
    }
  }
  return null;
}

async function rangeRead(url, start, end) {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  return new Uint8Array(await res.arrayBuffer());
}

async function walkFrontForMoov(url, total) {
  let off = 0;
  while (off < total) {
    const h = await rangeRead(url, off, off + 15);
    const dv = dvOf(h);
    let size = dv.getUint32(0);
    const t = fourcc(h, 4);
    if (size === 1) size = Number(dv.getBigUint64(8));
    else if (size === 0) size = total - off;
    if (t === "moov") return await rangeRead(url, off, off + size - 1);
    if (size < 8) break;
    off += size;
  }
  return null;
}


const ID3_MAX_TAG = 16 * 1024 * 1024;

const id3Synchsafe = (b, p) =>
  ((b[p] & 0x7f) << 21) | ((b[p + 1] & 0x7f) << 14) | ((b[p + 2] & 0x7f) << 7) | (b[p + 3] & 0x7f);

function deunsync(bytes) {
  const out = new Uint8Array(bytes.length);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    out[j++] = bytes[i];
    if (bytes[i] === 0xff && bytes[i + 1] === 0x00) i++;
  }
  return out.subarray(0, j);
}

function decodeId3Text(bytes) {
  if (!bytes || !bytes.length) return "";
  const enc = bytes[0];
  let body = bytes.subarray(1);
  let label = "utf-8";
  if (enc === 0x00) label = "iso-8859-1";
  else if (enc === 0x01) label = body[0] === 0xfe && body[1] === 0xff ? "utf-16be" : "utf-16le";
  else if (enc === 0x02) label = "utf-16be";
  else if (enc === 0x03) label = "utf-8";
  else body = bytes;
  let text;
  try { text = new TextDecoder(label).decode(body); }
  catch (_) { text = new TextDecoder("utf-8").decode(body); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  while (text.length && text.charCodeAt(text.length - 1) === 0) text = text.slice(0, -1);
  return text.trim();
}

function parseChapFrame(data, major) {
  const dv = dvOf(data);
  let p = 0;
  while (p < data.length && data[p] !== 0x00) p++;
  const elementId = new TextDecoder("iso-8859-1").decode(data.subarray(0, p));
  p++;
  if (p + 16 > data.length) return null;
  const startMs = dv.getUint32(p); p += 4;
  p += 4;
  p += 8;

  let title = "";
  while (p + 10 <= data.length) {
    const fid = fourcc(data, p);
    if (!/^[A-Z0-9]{4}$/.test(fid)) break;
    const fsize = major >= 4 ? id3Synchsafe(data, p + 4) : dv.getUint32(p + 4);
    const ds = p + 10;
    if (fsize <= 0 || ds + fsize > data.length) break;
    if (fid === "TIT2") title = decodeId3Text(data.subarray(ds, ds + fsize));
    p = ds + fsize;
  }
  return { time: startMs / 1000, title: title || elementId || "" };
}

async function readId3Chapters(url) {
  const dbg = { fmt: "id3" };

  const head = await rangeRead(url, 0, 9);
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) {
    dbg.id3 = false;
    return { chapters: null, debug: dbg };
  }
  const major = head[3];
  const flags = head[5];
  const tagSize = id3Synchsafe(head, 6);
  dbg.major = major; dbg.flags = flags; dbg.tagSize = tagSize;
  if (tagSize <= 0 || tagSize > ID3_MAX_TAG) { dbg.bad = "tagSize"; return { chapters: null, debug: dbg }; }

  const need = 10 + tagSize;
  const buf = head.length >= need ? head : await rangeRead(url, 0, need - 1);
  let body = buf.subarray(10, need);
  dbg.gotBody = body.length;
  if (flags & 0x80) { body = deunsync(body); dbg.unsync = true; }

  const dv = dvOf(body);
  let start = 0;
  if (flags & 0x40) {
    start = major >= 4 ? id3Synchsafe(body, 0) : 4 + dv.getUint32(0);
    dbg.extHeader = start;
  }

  const chapters = [];
  let p = start;
  while (p + 10 <= body.length) {
    const fid = fourcc(body, p);
    if (!/^[A-Z0-9]{4}$/.test(fid)) break;
    const fsize = major >= 4 ? id3Synchsafe(body, p + 4) : dv.getUint32(p + 4);
    const ds = p + 10;
    if (fsize <= 0 || ds + fsize > body.length) break;
    if (fid === "CHAP") {
      const c = parseChapFrame(body.subarray(ds, ds + fsize), major);
      if (c && Number.isFinite(c.time) && c.time >= 0) chapters.push(c);
    }
    p = ds + fsize;
  }
  chapters.sort((a, b) => a.time - b.time);
  dbg.chapCount = chapters.length;
  return { chapters: chapters.length ? chapters : null, debug: dbg };
}


function parseUsltFrame(data) {
  if (!data || data.length < 5) return "";
  const enc = data[0];
  const isUtf16 = enc === 0x01 || enc === 0x02;
  let p = 4;
  if (isUtf16) {
    while (p + 1 < data.length && !(data[p] === 0x00 && data[p + 1] === 0x00)) p += 2;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0x00) p++;
    p += 1;
  }
  if (p > data.length) return "";
  const lyr = data.subarray(p);
  let label = "utf-8";
  if (enc === 0x00) label = "iso-8859-1";
  else if (enc === 0x01) label = lyr[0] === 0xfe && lyr[1] === 0xff ? "utf-16be" : "utf-16le";
  else if (enc === 0x02) label = "utf-16be";
  else if (enc === 0x03) label = "utf-8";
  let text;
  try { text = new TextDecoder(label).decode(lyr); }
  catch (_) { text = new TextDecoder("utf-8").decode(lyr); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  while (text.length && text.charCodeAt(text.length - 1) === 0) text = text.slice(0, -1);
  return text;
}

async function readId3Lyrics(url) {
  const dbg = { fmt: "id3-uslt" };
  const head = await rangeRead(url, 0, 9);
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) {
    dbg.id3 = false;
    return { lyrics: null, debug: dbg };
  }
  const major = head[3];
  const flags = head[5];
  const tagSize = id3Synchsafe(head, 6);
  dbg.major = major; dbg.tagSize = tagSize;
  if (tagSize <= 0 || tagSize > ID3_MAX_TAG) { dbg.bad = "tagSize"; return { lyrics: null, debug: dbg }; }

  const need = 10 + tagSize;
  const buf = head.length >= need ? head : await rangeRead(url, 0, need - 1);
  let body = buf.subarray(10, need);
  if (flags & 0x80) { body = deunsync(body); dbg.unsync = true; }

  const dv = dvOf(body);
  let p = 0;
  if (flags & 0x40) p = major >= 4 ? id3Synchsafe(body, 0) : 4 + dv.getUint32(0);

  let best = "";
  while (p + 10 <= body.length) {
    const fid = fourcc(body, p);
    if (!/^[A-Z0-9]{4}$/.test(fid)) break;
    const fsize = major >= 4 ? id3Synchsafe(body, p + 4) : dv.getUint32(p + 4);
    const ds = p + 10;
    if (fsize <= 0 || ds + fsize > body.length) break;
    if (fid === "USLT") {
      const txt = parseUsltFrame(body.subarray(ds, ds + fsize));
      if (txt && txt.length > best.length) best = txt;
    }
    p = ds + fsize;
  }
  dbg.lyricsLen = best.length;
  return { lyrics: best || null, debug: dbg };
}

async function readChapters(url) {
  if (/\.mp3($|[?#])/i.test(url)) return await readId3Chapters(url);
  return await readMp4Chapters(url);
}

async function readMp4Chapters(url) {
  const dbg = {};
  const res = await fetch(url, { headers: { Range: `bytes=-${TAIL}` } });
  const cr = res.headers.get("Content-Range");
  dbg.status = res.status;
  dbg.contentRange = cr;

  let raw, total, baseOffset;
  if (res.status === 206 && cr) {
    total = parseInt(cr.split("/")[1], 10);
    baseOffset = Math.max(0, total - TAIL);
    raw = new Uint8Array(await res.arrayBuffer());
    dbg.path = "tail(206)";
  } else {
    raw = new Uint8Array(await res.arrayBuffer());
    total = raw.length;
    baseOffset = 0;
    dbg.path = res.status === 206 ? "partial(206 no CR)" : "whole(200)";
  }
  dbg.total = total;
  dbg.gotBytes = raw.length;

  let moovBuf = null;
  if (dbg.path === "tail(206)") {
    const loc = locateMoov(raw, baseOffset, total);
    if (loc instanceof Uint8Array) { moovBuf = loc; dbg.moovVia = "tail"; }
    else if (loc && loc.needMore) {
      moovBuf = await rangeRead(url, loc.fileOffset, loc.fileOffset + loc.size - 1);
      dbg.moovVia = "needMore";
    } else {
      moovBuf = await walkFrontForMoov(url, total);
      dbg.moovVia = moovBuf ? "front" : "none";
    }
  } else {
    const m = findBox(raw, "moov");
    if (m) { moovBuf = raw.subarray(m.offset, m.offset + m.size); dbg.moovVia = "whole"; }
    else dbg.moovVia = "none";
  }
  dbg.moovLen = moovBuf ? moovBuf.length : 0;

  let chapters = moovBuf ? chaptersFromMoov(moovBuf, dbg) : null;

  if (!chapters) chapters = scanForChpl(moovBuf || raw, dbg);

  dbg.finalCount = chapters ? chapters.length : 0;
  return { chapters, debug: dbg };
}

const CACHE_PREFIX = "cvtChapters:";

const storageGet = (k) => new Promise((r) => chrome.storage.local.get(k, (o) => r(o[k])));
const storageSet = (k, v) => new Promise((r) => chrome.storage.local.set({ [k]: v }, () => r()));

async function fileVersion(url) {
  try {
    const res = await fetch(url);
    const len = res.headers.get("Content-Length");
    const lm = res.headers.get("Last-Modified");
    try { if (res.body) await res.body.cancel(); } catch (_) {}
    const parts = [];
    if (len) parts.push("s" + len);
    if (lm) parts.push("m" + lm);
    return parts.length ? parts.join("|") : null;
  } catch (_) {
    return null;
  }
}

async function getChapters(url) {
  const key = CACHE_PREFIX + url;
  const version = await fileVersion(url);

  if (version) {
    const cached = await storageGet(key);
    if (cached && cached.version === version) {
      return { chapters: cached.chapters || null, debug: { cache: "hit", version } };
    }
  }

  const { chapters, debug } = await readChapters(url);
  debug.version = version;
  debug.cache = version ? "miss" : "no-version(uncacheable)";
  if (version) await storageSet(key, { version, chapters: chapters || [] });
  return { chapters, debug };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "cvt-get-chapters" || typeof msg.url !== "string") return;
  getChapters(msg.url)
    .then(({ chapters, debug }) => sendResponse({ chapters, debug }))
    .catch((e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

const LYRICS_CACHE_PREFIX = "cvtLyrics:";

async function getLyrics(url) {
  if (!/\.mp3($|[?#])/i.test(url)) return { lyrics: null, debug: { skip: "not-mp3" } };
  const key = LYRICS_CACHE_PREFIX + url;
  const version = await fileVersion(url);

  if (version) {
    const cached = await storageGet(key);
    if (cached && cached.version === version) {
      return { lyrics: cached.lyrics || null, debug: { cache: "hit", version } };
    }
  }

  const { lyrics, debug } = await readId3Lyrics(url);
  debug.version = version;
  debug.cache = version ? "miss" : "no-version(uncacheable)";
  if (version) await storageSet(key, { version, lyrics: lyrics || "" });
  return { lyrics, debug };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "cvt-get-lyrics" || typeof msg.url !== "string") return;
  getLyrics(msg.url)
    .then(({ lyrics, debug }) => sendResponse({ lyrics, debug }))
    .catch((e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});
