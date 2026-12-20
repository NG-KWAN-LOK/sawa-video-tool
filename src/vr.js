// VR player for local videos opened in Chrome. The VR button (or V) covers the page with a look-around view of a
// 360°, 180° or fisheye video, mono or stereo (the left eye is shown). Drag to look, scroll to zoom, double-click for
// full screen, right-drag or [ ] to level a tilted horizon, Esc to leave. The format comes from the file name and the picture (vr-detect.js); the menus override it.
(() => {
  "use strict";

  const NS = globalThis.SawaVR;
  const video = document.querySelector("video");
  if (!NS || !video || !/^video\//i.test(document.contentType || "")) return;

  const TAG = "[cvt-vr]";
  const name = decodeURIComponent(location.pathname.split("/").pop() || "");
  const view = { yaw: 0, pitch: 0, fov: 80, roll: 0 };
  const grabCanvas = document.createElement("canvas");
  const PROJ = { 360: "360°", 180: "180°", fisheye: "Fisheye" };
  const LAYOUT = { mono: "Mono", sbs: "Side by side", tb: "Top / bottom" };
  let vr = null; // the open player
  let format = null;
  let fixed = {};
  let lastFrame = null;
  let tries = 0, lastTry = 0, queued = false, idleTimer = 0, entering = false;

  // ---------- the VR button ----------
  const btnHost = document.createElement("div");
  btnHost.style.cssText = "all:initial; position:fixed; left:12px; top:12px; z-index:2147483646;";
  btnHost.attachShadow({ mode: "open" }).innerHTML = `
    <style>button{font:600 13px system-ui,sans-serif;color:#fff;background:rgba(20,20,24,.7);border:1px solid #3a3a40;
      border-radius:6px;padding:5px 10px;cursor:pointer;opacity:.45;transition:opacity .2s}button:hover{opacity:1}</style>
    <button title="Watch as a VR / 360° video (V)">VR</button>`;
  btnHost.shadowRoot.querySelector("button").addEventListener("click", () => enter());
  document.documentElement.appendChild(btnHost);

  // the chapter sidebar (chapters.js) keeps its column
  const css = document.createElement("style");
  css.textContent = "html.cvt-on #cvt-vr-host { right: 320px !important; }";
  document.documentElement.appendChild(css);

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
    const t = e.composedPath()[0];
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    const k = e.key.toLowerCase();
    if (k === "v") vr ? exit() : enter();
    else if (!vr) return;
    else if (k === "escape") { if (document.fullscreenElement) return; exit(); }
    else if (k === " " || k === "k") togglePlay();
    else if (k === "f") toggleFullscreen();
    else if (k === "r") resetView();
    else if (k === "[" || k === "]") tilt(k === "]" ? 0.5 : -0.5);
    else return;
    e.preventDefault();
  });

  // ---------- entering ----------
  async function enter() {
    if (vr || entering) return;
    entering = true;
    try {
      if (video.readyState < 2) await new Promise((ok) => video.addEventListener("loadeddata", ok, { once: true }));
      let frame = tryGrab();
      if (frame === undefined) {
        if (!(await reopenAsBlob())) return;
        frame = tryGrab();
        if (frame === undefined) return console.warn(TAG, "the video still cannot be read");
      }
      open();
      lastFrame = frame;
      tries = 0;
      redetect();
      upload();
      vr.frameReq = video.requestVideoFrameCallback(onFrame);
    } catch (e) {
      console.warn(TAG, e);
      exit();
    } finally {
      entering = false;
    }
  }

  // undefined: the video may not be read
  function tryGrab() {
    try {
      return NS.grabFrame(video, grabCanvas);
    } catch (e) {
      if (e.name === "SecurityError") return undefined;
      throw e;
    }
  }

  // A file:// page's own video counts as cross-origin, so no script may read its frames. The same file picked by the
  // viewer becomes a blob: URL of this page, which may be read; playback goes on from the same point.
  async function reopenAsBlob() {
    const file = await askForFile();
    if (!file) return false;
    if (file.name !== name) console.warn(TAG, `picked "${file.name}", the page opened "${name}"`);
    const old = video.currentSrc, t = video.currentTime, paused = video.paused, rate = video.playbackRate;
    video.src = URL.createObjectURL(file); // never revoked: the page holds this one video until it closes
    try {
      await new Promise((ok, fail) => {
        video.addEventListener("loadeddata", ok, { once: true });
        video.addEventListener("error", fail, { once: true });
      });
    } catch (_) {
      console.warn(TAG, "the picked file does not play");
      video.src = old;
      return false;
    }
    video.currentTime = t;
    video.playbackRate = rate;
    if (!paused) video.play().catch(() => {});
    return true;
  }

  function askForFile() {
    return new Promise((resolve) => {
      const host = document.createElement("div");
      host.style.cssText = "all:initial; position:fixed; inset:0; z-index:2147483647;";
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = `
        <style>
          .back { position: fixed; inset: 0; background: rgba(0,0,0,.6); display: grid; place-items: center;
                  font: 14px/1.5 system-ui, "Microsoft JhengHei", sans-serif; }
          .box { max-width: 520px; background: #0d0d0f; color: #ddd; border: 1px solid #2a2a2e; border-radius: 10px; padding: 18px 20px; }
          code { display: block; margin: 10px 0 14px; padding: 6px 8px; background: #1c1c20; border-radius: 6px;
                 color: #c9a0ff; word-break: break-all; }
          button { background: #1c1c20; color: #ddd; border: 1px solid #3a3a40; border-radius: 6px; padding: 6px 12px;
                   cursor: pointer; margin-right: 8px; font: inherit; }
          #pick { background: #5a2d8c; border-color: #5a2d8c; color: #fff; }
        </style>
        <div class="back"><div class="box">
          Chrome doesn't let extensions read the picture of a local file. Choose the same file once more to watch it in VR:
          <code></code>
          <p id="copied" hidden>The path is on the clipboard: paste it into the file name box and press Enter.</p>
          <button id="pick">Choose file</button><button id="cancel">Cancel</button>
        </div></div>
        <input type="file" accept="video/*" hidden>`;
      const p = decodeURIComponent(location.pathname);
      const path = /^\/[a-z]:/i.test(p) ? p.slice(1).replace(/\//g, "\\") : p;
      root.querySelector("code").textContent = path;
      const input = root.querySelector("input");
      const done = (file) => {
        host.remove();
        resolve(file || null);
      };
      input.addEventListener("change", () => done(input.files[0]));
      root.getElementById("pick").addEventListener("click", () => input.click());
      root.getElementById("cancel").addEventListener("click", () => done(null));
      document.documentElement.appendChild(host);
      // the path on the clipboard, so the file dialog needs a paste instead of browsing to the folder.
      // execCommand: synchronous, still inside the VR click's user activation
      const ta = Object.assign(document.createElement("textarea"), { value: path });
      ta.style.cssText = "position:fixed; opacity:0;";
      root.appendChild(ta);
      ta.focus();
      ta.select();
      root.getElementById("copied").hidden = !document.execCommand("copy");
      ta.remove();
      if (navigator.userActivation?.isActive) input.click(); // the click on VR still counts: open the dialog now
    });
  }

  // ---------- the player ----------
  function open() {
    const host = document.createElement("div");
    host.id = "cvt-vr-host";
    host.style.cssText = "all:initial; position:fixed; inset:0; z-index:2147483646; background:#000;";
    const root = host.attachShadow({ mode: "open" });
    const opts = (o) => Object.entries(o).map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font: 13px system-ui, "Microsoft JhengHei", sans-serif; }
        .wrap { position: absolute; inset: 0; overflow: hidden; }
        canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
        canvas.drag { cursor: grabbing; }
        .idle canvas { cursor: none; }
        .ui { position: absolute; left: 0; right: 0; display: flex; align-items: center; gap: 8px; padding: 8px 12px;
              color: #ddd; background: rgba(13,13,15,.75); transition: opacity .25s; }
        .top { top: 0; } .bottom { bottom: 0; }
        .idle .ui { opacity: 0; pointer-events: none; }
        button, select { background: #1c1c20; color: #ddd; border: 1px solid #3a3a40; border-radius: 6px; padding: 4px 9px; cursor: pointer; }
        button:hover, select:hover { background: #26262b; }
        .grow { flex: 1; }
        input[type=range] { flex: 1; accent-color: #c9a0ff; }
        .time { font-variant-numeric: tabular-nums; min-width: 96px; text-align: right; }
        .grid { position: absolute; inset: 0; pointer-events: none; opacity: 0; transition: opacity .3s;
                --line: transparent calc(50% - 1px), rgba(0,0,0,.35) calc(50% - 1px) 50%, rgba(255,255,255,.5) 50% calc(50% + 1px), transparent calc(50% + 1px);
                background-size: 25vh 25vh; background-position: center; /* square cells, four rows, lines through the centre */
                background-image: linear-gradient(var(--line)), linear-gradient(90deg, var(--line)); }
        .hint { position: absolute; top: 52px; left: 50%; transform: translateX(-50%); /* under the top bar, clear of the centre */ padding: 8px 16px; border-radius: 999px;
                background: rgba(0,0,0,.6); color: #fff; pointer-events: none; transition: opacity .6s; }
      </style>
      <div class="wrap">
        <canvas></canvas>
        <div class="grid" id="grid"></div>
        <div class="ui top">
          <select id="proj" title="Projection"><option value="">Auto</option>${opts({ 360: "360°", 180: "180°",
            "fisheye:180": "Fisheye 180°", "fisheye:190": "Fisheye 190°", "fisheye:200": "Fisheye 200°", "fisheye:220": "Fisheye 220°" })}</select>
          <select id="layout" title="Layout (stereo: the left eye is shown)"><option value="">Auto</option>${opts(LAYOUT)}</select>
          <span class="grow"></span>
          <button id="reset" title="Look straight ahead (R)">⟲</button>
          <button id="fs" title="Full screen (F)">⛶</button>
          <button id="exit" title="Leave VR (Esc)">✕</button>
        </div>
        <div class="ui bottom">
          <button id="play">▶</button>
          <input id="seek" type="range" min="0" max="1000" value="0">
          <span class="time" id="time"></span>
        </div>
        <div class="hint" id="hint">Drag to look around · scroll to zoom · right-drag around the centre to level the horizon</div>
      </div>`;
    document.documentElement.appendChild(host);
    const canvas = root.querySelector("canvas");
    let renderer;
    try {
      renderer = new NS.Renderer(canvas);
    } catch (e) {
      host.remove();
      throw e;
    }
    const $ = (id) => root.getElementById(id);
    vr = { host, root, $, wrap: root.querySelector(".wrap"), canvas, renderer, abort: new AbortController(), frameReq: 0 };
    vr.resize = new ResizeObserver(requestDraw);
    vr.resize.observe(canvas);
    renderer.onRestored = upload;
    btnHost.style.display = "none";
    bind();
    vr.hintTimer = setTimeout(() => ($("hint").style.opacity = "0"), 3000);
    wake();
  }

  function bind() {
    const { canvas, wrap, $ } = vr;
    const on = (el, type, fn, opts) => el.addEventListener(type, fn, { signal: vr.abort.signal, ...opts });

    let drag = null;
    // the pointer's angle around the canvas centre in degrees, clockwise; none too near the centre, where it jumps
    const angle = (e) => {
      const r = canvas.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
      return Math.hypot(x, y) < 40 ? null : (Math.atan2(y, x) * 180) / Math.PI;
    };
    on(canvas, "pointerdown", (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch, roll: view.roll, right: e.button === 2, moved: false, a: angle(e), turned: 0 };
      if (drag.right) {
        vr.held = true; // the grid from the press on
        tilt(0);
      }
    });
    on(canvas, "pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      canvas.classList.add("drag");
      if (drag.right) {
        // right-drag turns the picture like a knob, at a quarter of the pointer's turn around the centre for a finer touch
        const a = angle(e);
        if (a !== null && drag.a !== null) {
          const d = a - drag.a;
          drag.turned += d - 360 * Math.round(d / 360); // across ±180°
          tilt(drag.roll + drag.turned * 0.25 - view.roll);
        }
        drag.a = a;
        return;
      }
      const k = view.fov / Math.min(canvas.clientWidth, canvas.clientHeight); // the picture follows the pointer
      view.yaw = drag.yaw - dx * k;
      view.pitch = drag.pitch + dy * k;
      clampView();
      requestDraw();
    });
    const end = (e) => {
      if (drag && !drag.moved && !drag.right && e.type === "pointerup") togglePlay();
      const right = drag?.right;
      drag = null;
      if (right) {
        vr.held = false; // fades from the release
        tilt(0);
      }
      canvas.classList.remove("drag");
    };
    on(canvas, "pointerup", end);
    on(canvas, "pointercancel", end);
    on(canvas, "dblclick", toggleFullscreen);
    on(canvas, "contextmenu", (e) => e.preventDefault()); // the right button levels the horizon
    on(canvas, "wheel", (e) => {
      e.preventDefault();
      view.fov += e.deltaY * (e.deltaMode ? 2 : 0.05);
      clampView();
      requestDraw();
    }, { passive: false });
    on(wrap, "pointermove", wake);

    on($("proj"), "change", (e) => {
      const [p, f] = e.target.value.split(":");
      fixed.proj = p || undefined;
      fixed.fishFov = f ? +f : undefined;
      redetect();
      e.target.blur();
    });
    on($("layout"), "change", (e) => {
      fixed.layout = e.target.value || undefined;
      redetect();
      e.target.blur();
    });
    on($("reset"), "click", resetView);
    on($("fs"), "click", toggleFullscreen);
    on($("exit"), "click", exit);
    on($("play"), "click", togglePlay);

    const seek = $("seek");
    let seeking = false;
    on(seek, "input", () => {
      seeking = true;
      if (video.duration) video.currentTime = (seek.value / 1000) * video.duration;
    });
    on(seek, "change", () => {
      seeking = false;
      seek.blur();
    });
    const showTime = () => {
      const d = video.duration || 0;
      if (!seeking && d) seek.value = (video.currentTime / d) * 1000;
      $("time").textContent = `${fmt(video.currentTime)} / ${fmt(d)}`;
    };
    const showPlay = () => {
      $("play").textContent = video.paused ? "▶" : "❚❚";
      wake();
    };
    on(video, "timeupdate", showTime);
    on(video, "durationchange", showTime);
    on(video, "play", showPlay);
    on(video, "pause", showPlay);
    on(video, "seeked", upload); // a seek while paused brings no frame callback
    showTime();
    showPlay();
  }

  function onFrame() {
    if (!vr) return;
    vr.frameReq = video.requestVideoFrameCallback(onFrame);
    upload();
  }

  function upload() {
    if (!vr) return;
    try {
      vr.renderer.upload(video);
    } catch (e) {
      console.warn(TAG, e);
      return exit();
    }
    // the first frames are often black: look again each second until the picture tells the format
    if (!format.confident && tries < 10 && performance.now() - lastTry > 1000) {
      tries++;
      lastTry = performance.now();
      lastFrame = tryGrab() || lastFrame;
      redetect();
    }
    vr.renderer.draw(view, format);
  }

  function redetect() {
    format = NS.detect({ width: video.videoWidth, height: video.videoHeight, name, frame: lastFrame, fixed });
    console.log(TAG, format.layout, format.proj, format.fishFov || "", format.circle || "", "·", format.reasons.join("; "));
    const { $ } = vr;
    $("proj").options[0].text = fixed.proj ? "Auto" : `Auto · ${PROJ[format.proj]}${format.fishFov ? ` ${format.fishFov}°` : ""}`;
    $("layout").options[0].text = fixed.layout ? "Auto" : `Auto · ${LAYOUT[format.layout]}`;
    clampView();
    requestDraw();
  }

  function clampView() {
    const lim = format.proj === "360" ? 180 : format.proj === "180" ? 90 : Math.min(format.fishFov / 2, 120);
    view.yaw = format.proj === "360" ? ((((view.yaw + 180) % 360) + 360) % 360) - 180 : Math.max(-lim, Math.min(lim, view.yaw));
    view.pitch = Math.max(-89, Math.min(89, view.pitch));
    view.fov = Math.max(30, Math.min(120, view.fov));
  }

  function requestDraw() {
    if (queued || !vr) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (vr) vr.renderer.draw(view, format);
    });
  }

  function resetView() {
    Object.assign(view, { yaw: 0, pitch: 0, fov: 80 });
    requestDraw();
  }

  // the horizon correction stays through R: it belongs to the video, not to where one looks
  // the angle and a grid of straight lines to line the picture up with, while turning and held by right-drag
  function tilt(step) {
    view.roll = Math.round((view.roll + step) * 10) / 10;
    const hint = vr.$("hint"), grid = vr.$("grid");
    hint.textContent = `Horizon ${view.roll > 0 ? "+" : ""}${view.roll.toFixed(1)}°`;
    hint.style.opacity = grid.style.opacity = "1";
    clearTimeout(vr.hintTimer);
    if (!vr.held) vr.hintTimer = setTimeout(() => (hint.style.opacity = grid.style.opacity = "0"), 1200);
    requestDraw();
  }

  function togglePlay() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else vr?.host.requestFullscreen().catch(() => {});
  }

  // controls fade out after a moment of stillness while playing
  function wake() {
    if (!vr) return;
    vr.wrap.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (vr && !video.paused) vr.wrap.classList.add("idle");
    }, 2500);
  }

  function fmt(s) {
    s = Math.floor(s || 0);
    const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, c = s % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(c).padStart(2, "0");
  }

  function exit() {
    if (!vr) return;
    const v = vr;
    vr = null;
    video.cancelVideoFrameCallback(v.frameReq);
    v.abort.abort();
    v.resize.disconnect();
    clearTimeout(idleTimer);
    if (document.fullscreenElement === v.host) document.exitFullscreen().catch(() => {});
    v.renderer.dispose();
    v.host.remove();
    btnHost.style.display = "";
    video.focus();
  }
})();
