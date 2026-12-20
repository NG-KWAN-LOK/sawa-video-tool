// VR format detection for the VR player (vr.js). Most VR files carry no spherical metadata, so the format is read
// from the file name, the aspect ratio and the picture itself:
//   - layout: the two halves of a stereo frame are almost the same picture, a few pixels apart; the two halves of a
//     mono 360° frame show different directions;
//   - fisheye: each eye is an image circle on black, so the eye's corners are black and its middle is not;
//   - otherwise equirectangular: 360° when the eye is about 2:1, 180° when it is about square.
(() => {
  "use strict";
  const NS = (globalThis.SawaVR = globalThis.SawaVR || {});

  const ANALYSIS_MAX = 320; // longest side of the analysis frame, in pixels
  const STEREO = 0.35; // halves score below this: the same picture twice

  // Common VR file naming: _LR / _SBS / _3dh, _TB / _OU / _3dv, _180 / _360 / VR180, FISHEYE190, MKX200 …
  function parseName(name) {
    const s = String(name || "").toLowerCase();
    const word = (re) => new RegExp(`(?<![a-z0-9])(?:${re})(?![a-z0-9])`).test(s);
    const out = {};
    if (word("lr|rl|sbs|hsbs|fsbs|3dh|sidebyside")) out.layout = "sbs";
    else if (word("tb|bt|ou|hou|htb|3dv|overunder|topbottom")) out.layout = "tb";
    else if (word("mono|2d")) out.layout = "mono";

    const fish = s.match(/(?<![a-z0-9])fisheye[-_ ]?(\d{3})?(?![a-z0-9])/);
    const lens = s.match(/(?<![a-z0-9])(mkx200|mkx220|vrca220|rf52)(?![a-z0-9])/);
    if (fish) {
      out.proj = "fisheye";
      if (fish[1]) out.fishFov = Math.min(250, Math.max(120, +fish[1]));
    } else if (lens) {
      out.proj = "fisheye";
      out.fishFov = { mkx200: 200, mkx220: 220, vrca220: 220, rf52: 190 }[lens[1]];
    } else if (/(?<![a-z0-9])(vr)?180(?=x|[^a-z0-9]|$)/.test(s)) {
      out.proj = "180";
    } else if (/(?<![a-z0-9])(vr)?360(?=x|[^a-z0-9]|$)/.test(s)) {
      out.proj = "360";
    }
    return out;
  }

  // A small grayscale copy of the current frame: { g, w, h }. Throws a SecurityError when the video may not be read.
  function grabFrame(video, canvas) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const s = ANALYSIS_MAX / Math.max(vw, vh);
    const w = Math.max(16, Math.round(vw * s)), h = Math.max(16, Math.round(vh * s));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    return { g, w, h };
  }

  // How different the two halves are, relative to how much the picture varies: near 0 for a stereo pair, about 1 or
  // more for unrelated halves. The second half is searched a few pixels sideways for the stereo disparity.
  function halvesScore({ g, w, h }, dir) {
    const hw = dir === "lr" ? w >> 1 : w;
    const hh = dir === "lr" ? h : h >> 1;
    const offset = dir === "lr" ? hw : hh * w;
    const S = Math.max(2, Math.round(hw * 0.04));
    const x0 = S, x1 = hw - S;
    if (x1 - x0 < 8 || hh < 8) return { score: Infinity, contrast: 0 };
    let sum = 0, n = 0;
    for (let y = 0; y < hh; y++) for (let x = x0; x < x1; x++) { sum += g[y * w + x]; n++; }
    const mean = sum / n;
    let dev = 0;
    for (let y = 0; y < hh; y++) for (let x = x0; x < x1; x++) dev += Math.abs(g[y * w + x] - mean);
    const contrast = dev / n;
    let best = Infinity;
    for (let s = -S; s <= S; s++) {
      let d = 0;
      for (let y = 0; y < hh; y++) for (let x = x0; x < x1; x++) d += Math.abs(g[y * w + x] - g[offset + y * w + x + s]);
      best = Math.min(best, d / n);
    }
    return { score: best / Math.max(contrast, 1e-3), contrast };
  }

  function patch({ g, w }, x0, y0, pw, ph) {
    let sum = 0, max = 0;
    for (let y = y0; y < y0 + ph; y++) for (let x = x0; x < x0 + pw; x++) { sum += g[y * w + x]; max = Math.max(max, g[y * w + x]); }
    return { mean: sum / (pw * ph), max };
  }

  // Fisheye: the four corners of the eye are black (outside the image circle) and a ring well inside is not.
  function looksFisheye(frame, r) {
    const pw = Math.max(2, Math.round(r.w * 0.08)), ph = Math.max(2, Math.round(r.h * 0.08));
    const corners = [
      patch(frame, r.x, r.y, pw, ph),
      patch(frame, r.x + r.w - pw, r.y, pw, ph),
      patch(frame, r.x, r.y + r.h - ph, pw, ph),
      patch(frame, r.x + r.w - pw, r.y + r.h - ph, pw, ph),
    ];
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, rad = Math.min(r.w, r.h) * 0.3;
    let inside = 0;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      inside += frame.g[Math.round(cy + Math.sin(a) * rad) * frame.w + Math.round(cx + Math.cos(a) * rad)];
    }
    return corners.every((c) => c.mean < 14 && c.max < 60) && inside / 24 > 30;
  }

  // The image circle of a fisheye eye in eye coordinates (0..1), for lenses whose circle does not fill the eye.
  // null when it does (the default circle).
  function fitCircle({ g, w }, r) {
    const T = 20;
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const f of [0.42, 0.5, 0.58]) {
      const y = Math.round(r.y + r.h * f);
      for (let x = r.x; x < r.x + r.w - 1; x++) if (g[y * w + x] > T && g[y * w + x + 1] > T) { left = Math.min(left, x); break; }
      for (let x = r.x + r.w - 1; x > r.x; x--) if (g[y * w + x] > T && g[y * w + x - 1] > T) { right = Math.max(right, x + 1); break; }
      const x = Math.round(r.x + r.w * f);
      for (let y2 = r.y; y2 < r.y + r.h; y2++) if (g[y2 * w + x] > T) { top = Math.min(top, y2); break; }
      for (let y2 = r.y + r.h - 1; y2 >= r.y; y2--) if (g[y2 * w + x] > T) { bottom = Math.max(bottom, y2 + 1); break; }
    }
    if (!Number.isFinite(left + right + top + bottom)) return null;
    const hFull = left <= r.x + 2 && right >= r.x + r.w - 2;
    const vFull = top <= r.y + 2 && bottom >= r.y + r.h - 2;
    if (hFull && vFull) return null;
    const R = Math.max(right - left, bottom - top) / 2;
    if (R < Math.min(r.w, r.h) * 0.3 || R > Math.max(r.w, r.h) * 0.8) return null;
    const cx = hFull ? r.x + r.w / 2 : (left + right) / 2;
    const cy = vFull ? r.y + r.h / 2 : (top + bottom) / 2;
    return { cx: (cx - r.x) / r.w, cy: (cy - r.y) / r.h, rx: R / r.w, ry: R / r.h };
  }

  // The eye's region of the frame, as fractions. Top is the left eye in top/bottom.
  function eyeRect(layout, eye) {
    const second = eye === "right";
    if (layout === "sbs") return { x: second ? 0.5 : 0, y: 0, w: 0.5, h: 1 };
    if (layout === "tb") return { x: 0, y: second ? 0.5 : 0, w: 1, h: 0.5 };
    return { x: 0, y: 0, w: 1, h: 1 };
  }

  // width, height: the video's size; name: its file name; frame: grabFrame() or null; fixed: what the viewer chose
  // ({ layout, proj, fishFov }), kept as it is. Returns { layout, proj: "360" | "180" | "fisheye", fishFov, eye,
  // circle, confident, reasons }; confident is false while the picture told nothing (no frame, a black frame).
  function detect({ width, height, name, frame, fixed = {} }) {
    const reasons = [];
    const fromName = parseName(name);
    const eye = "left";
    let confident = !!frame;

    let layout = fixed.layout || fromName.layout;
    if (layout && !fixed.layout) reasons.push("layout from file name");
    if (!layout && frame) {
      // a split is only a candidate when each eye keeps a VR shape (between about 3:4 and 2:1)
      const fits = (eyeAspect) => eyeAspect >= 0.75 && eyeAspect <= 2.3;
      const lrOk = fits(width / height / 2), tbOk = fits((width / height) * 2);
      const lr = halvesScore(frame, "lr"), tb = halvesScore(frame, "tb");
      if (Math.max(lr.contrast, tb.contrast) >= 4) {
        if (lrOk && lr.score < STEREO && (lr.score <= tb.score || !tbOk)) layout = "sbs";
        else if (tbOk && tb.score < STEREO) layout = "tb";
        else layout = "mono";
        reasons.push(`layout from picture (L/R ${lr.score.toFixed(2)}, T/B ${tb.score.toFixed(2)})`);
      }
    }
    if (!layout) {
      // no frame or a flat one (a black intro): guess from the shape, look again later
      const aspect = width / height || 2;
      layout = aspect >= 1.6 ? "sbs" : aspect <= 0.65 ? "tb" : "mono";
      confident = false;
      reasons.push("layout guessed from aspect ratio");
    }

    const e = eyeRect(layout, eye);
    const r = frame && { x: Math.round(e.x * frame.w), y: Math.round(e.y * frame.h), w: Math.round(e.w * frame.w), h: Math.round(e.h * frame.h) };
    let proj = fixed.proj || fromName.proj;
    if (proj && !fixed.proj) reasons.push("projection from file name");
    if (!proj && r && looksFisheye(frame, r)) {
      proj = "fisheye";
      reasons.push("fisheye: black corners around an image circle");
    }
    if (!proj) {
      const eyeAspect = (width * e.w) / (height * e.h) || 1;
      proj = eyeAspect >= 1.6 ? "360" : "180";
      reasons.push(`equirectangular from the eye's shape (${eyeAspect.toFixed(2)}:1)`);
    }
    const fishFov = proj === "fisheye" ? fixed.fishFov || fromName.fishFov || 180 : null;
    const circle = proj === "fisheye" && r ? fitCircle(frame, r) : null;
    return { layout, proj, fishFov, eye, circle, confident, reasons };
  }

  NS.parseName = parseName;
  NS.grabFrame = grabFrame;
  NS.detect = detect;
  NS.eyeRect = eyeRect;
})();
