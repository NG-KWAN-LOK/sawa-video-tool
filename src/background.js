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

function decodeText(enc, bytes) {
  let label = "utf-8";
  if (enc === 0x00) label = "iso-8859-1";
  else if (enc === 0x01) label = bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-16le";
  else if (enc === 0x02) label = "utf-16be";
  let text;
  try { text = new TextDecoder(label).decode(bytes); }
  catch (_) { text = new TextDecoder("utf-8").decode(bytes); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  while (text.length && text.charCodeAt(text.length - 1) === 0) text = text.slice(0, -1);
  return text;
}

function decodeId3Text(bytes) {
  if (!bytes || !bytes.length) return "";
  return decodeText(bytes[0], bytes[0] <= 3 ? bytes.subarray(1) : bytes).trim();
}

function id3Frames(body, p, major) {
  const dv = dvOf(body);
  const frames = [];
  while (p + 10 <= body.length) {
    const id = fourcc(body, p);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = major >= 4 ? id3Synchsafe(body, p + 4) : dv.getUint32(p + 4);
    const ds = p + 10;
    if (size <= 0 || ds + size > body.length) break;
    frames.push({ id, data: body.subarray(ds, ds + size) });
    p = ds + size;
  }
  return frames;
}

async function readId3Frames(url) {
  const head = await rangeRead(url, 0, 9);
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return null;
  const major = head[3];
  const flags = head[5];
  const tagSize = id3Synchsafe(head, 6);
  if (tagSize <= 0 || tagSize > ID3_MAX_TAG) return null;
  // read from 0, so a server that ignores Range still gives the right bytes
  let body = (await rangeRead(url, 0, 9 + tagSize)).subarray(10, 10 + tagSize);
  if (flags & 0x80) body = deunsync(body);
  let start = 0;
  if (flags & 0x40) start = major >= 4 ? id3Synchsafe(body, 0) : 4 + dvOf(body).getUint32(0);
  return { major, frames: id3Frames(body, start, major) };
}

function parseChapFrame(data, major) {
  const dv = dvOf(data);
  let p = 0;
  while (p < data.length && data[p] !== 0x00) p++;
  const elementId = new TextDecoder("iso-8859-1").decode(data.subarray(0, p));
  p++;
  if (p + 16 > data.length) return null;
  const startMs = dv.getUint32(p);
  p += 16; // start ms, end ms, start and end byte offsets

  let title = "";
  for (const f of id3Frames(data, p, major)) if (f.id === "TIT2") title = decodeId3Text(f.data);
  return { time: startMs / 1000, title: title || elementId || "" };
}

async function readId3Chapters(url) {
  const tag = await readId3Frames(url);
  if (!tag) return { chapters: null, debug: { fmt: "id3", id3: false } };
  const chapters = [];
  for (const f of tag.frames) {
    if (f.id !== "CHAP") continue;
    const c = parseChapFrame(f.data, tag.major);
    if (c && Number.isFinite(c.time) && c.time >= 0) chapters.push(c);
  }
  chapters.sort((a, b) => a.time - b.time);
  return { chapters: chapters.length ? chapters : null, debug: { fmt: "id3", major: tag.major, chapCount: chapters.length } };
}

function parseUsltFrame(data) {
  if (!data || data.length < 5) return "";
  const enc = data[0];
  // encoding byte, 3-byte language, then a description ending in 0 (00 00 in UTF-16)
  let p = 4;
  if (enc === 0x01 || enc === 0x02) {
    while (p + 1 < data.length && !(data[p] === 0x00 && data[p + 1] === 0x00)) p += 2;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0x00) p++;
    p += 1;
  }
  if (p > data.length) return "";
  return decodeText(enc, data.subarray(p));
}

async function readLyrics(url) {
  if (!/\.mp3($|[?#])/i.test(url)) return { lyrics: null, debug: { skip: "not-mp3" } };
  const tag = await readId3Frames(url);
  if (!tag) return { lyrics: null, debug: { fmt: "id3-uslt", id3: false } };
  let best = "";
  for (const f of tag.frames) {
    if (f.id !== "USLT") continue;
    const txt = parseUsltFrame(f.data);
    if (txt.length > best.length) best = txt;
  }
  return { lyrics: best || null, debug: { fmt: "id3-uslt", major: tag.major, lyricsLen: best.length } };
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.url !== "string") return;
  const read = msg.type === "cvt-get-chapters" ? readChapters : msg.type === "cvt-get-lyrics" ? readLyrics : null;
  if (!read) return;
  read(msg.url)
    .then(sendResponse)
    .catch((e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

// Older versions cached every file's chapters and lyrics here and never removed them.
chrome.runtime.onInstalled.addListener(() =>
  chrome.storage.local.get(null, (all) =>
    chrome.storage.local.remove(Object.keys(all).filter((k) => /^cvt(Chapters|Lyrics):/.test(k)))));
