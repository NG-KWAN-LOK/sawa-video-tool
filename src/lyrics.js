(() => {
  "use strict";

  const META_KEYS = { ti: "title", ar: "artist", al: "album", by: "by" };
  const TIME_RE = /^\s*(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\s*$/;
  const TAG_RE = /^\[([^\]]*)\]/;

  function parseLrc(raw) {
    const meta = {};
    const out = [];
    let offset = 0;
    for (const rawLine of raw.split(/\r?\n/)) {
      let rest = rawLine;
      const tags = [];
      let m;
      while ((m = TAG_RE.exec(rest))) { tags.push(m[1]); rest = rest.slice(m[0].length); }
      if (!tags.length) continue;
      const text = rest.trim();
      const times = [];
      for (const t of tags) {
        const tm = TIME_RE.exec(t);
        if (tm) {
          const min = +tm[1], sec = +tm[2];
          const frac = tm[3] != null ? +("0." + tm[3]) : 0;
          times.push(min * 60 + sec + frac);
        } else {
          const km = /^([a-zA-Z]+):(.*)$/.exec(t);
          if (km) {
            const key = km[1].toLowerCase();
            if (key === "offset") offset = (parseInt(km[2], 10) || 0) / 1000;
            else if (META_KEYS[key]) meta[META_KEYS[key]] = km[2].trim();
          }
        }
      }
      for (const time of times) out.push({ time, text });
    }
    out.sort((a, b) => a.time - b.time);
    if (offset) for (const l of out) l.time = Math.max(0, l.time - offset);
    return { lines: out, meta };
  }
  globalThis.SawaLrc = { parseLrc }; // for test/

  const TAG = "[cvt-lyrics]";
  const UI_KEY = "cvtLyricsUI";
  const LEAD = 0.25;

  const isMediaViewer =
    location.protocol === "file:" && /^(audio|video)\//i.test(document.contentType || "");
  if (!isMediaViewer) return;
  if (!/\.mp3($|[?#])/i.test(location.pathname)) return;

  let media = null;
  let lines = [];
  let synced = false;
  const state = { mode: "scroll", left: null, top: null, width: 360, height: 360, open: true };

  let wrap, fab, bodyEl, modeBtn, syncEl, offEl;
  let flowEl = null;
  let rows = [];
  let kTopEl = null, kBotEl = null;
  let curIdx = -2;
  let timeRaf = 0;
  let karaokeRaf = 0;
  let lyricOffset = 0;

  let started = false;
  let runToken = 0;
  let hostEl = null;
  let listeners = null;
  let resizeObs = null;

  function applyEnabled(on) {
    if (on && !started) start();
    else if (!on && started) stop();
  }

  chrome.storage.sync.get({ lyricsEnabled: true }, (s) => applyEnabled(s.lyricsEnabled));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.lyricsEnabled) {
      applyEnabled(changes.lyricsEnabled.newValue);
    }
  });

  function stop() {
    started = false;
    runToken++;
    stopKaraoke();
    if (timeRaf) { cancelAnimationFrame(timeRaf); timeRaf = 0; }
    if (saveRaf) { cancelAnimationFrame(saveRaf); saveRaf = 0; }
    if (listeners) { listeners.abort(); listeners = null; }
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    if (hostEl) { hostEl.remove(); hostEl = null; }
    wrap = fab = bodyEl = modeBtn = syncEl = offEl = null;
    flowEl = null;
    rows = [];
    kTopEl = kBotEl = null;
    curIdx = -2;
    media = null;
  }


  async function loadLyrics(url) {
    const resp = await new Promise((resolve) =>
      chrome.runtime.sendMessage({ type: "cvt-get-lyrics", url }, (r) => {
        if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
        else resolve(r || {});
      })
    );
    if (resp.debug) console.log(TAG, "read debug:", resp.debug);
    if (resp.error) throw new Error(resp.error);
    return resp.lyrics || null;
  }

  function fmt(s) {
    s = Math.max(0, s);
    const m = (s / 60) | 0;
    const sec = (s % 60) | 0;
    return m + ":" + String(sec).padStart(2, "0");
  }


  const loadUI = () =>
    new Promise((r) => chrome.storage.local.get({ [UI_KEY]: null }, (o) => r(o[UI_KEY] || {})));

  let saveRaf = 0;
  function saveUI() {
    if (saveRaf) return;
    saveRaf = requestAnimationFrame(() => {
      saveRaf = 0;
      chrome.storage.local.set({
        [UI_KEY]: {
          mode: state.mode, left: state.left, top: state.top,
          width: state.width, height: state.height, open: state.open,
        },
      });
    });
  }


  function indexAt(t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function updateFlow(force) {
    if (!synced || !media || state.mode !== "scroll" || !flowEl) return;
    const idx = indexAt(media.currentTime + LEAD + lyricOffset);
    if (!force && idx === curIdx) return;
    curIdx = idx;
    for (let i = 0; i < rows.length; i++) rows[i].classList.toggle("cur", i === idx);
    const r = rows[idx];
    if (r) {
      const top = r.offsetTop - flowEl.clientHeight / 2 + r.offsetHeight / 2;
      flowEl.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }
  }

  function setFlowPadding() {
    if (!flowEl) return;
    const pad = Math.max(24, Math.round(flowEl.clientHeight / 2));
    flowEl.style.paddingTop = pad + "px";
    flowEl.style.paddingBottom = pad + "px";
  }

  const lineText = (i) => (i >= 0 && i < lines.length ? lines[i].text || "♪" : "");

  function setKaraokeLines(idx) {
    if (!kTopEl) return;
    if (idx < 0) { kTopEl.textContent = lineText(0); kBotEl.textContent = lineText(1); return; }
    const activeTop = idx % 2 === 0;
    kTopEl.textContent = activeTop ? lineText(idx) : lineText(idx + 1);
    kBotEl.textContent = activeTop ? lineText(idx + 1) : lineText(idx);
  }

  function applyFillTo(el, frac) {
    const pct = Math.max(0, Math.min(100, frac * 100)).toFixed(2);
    el.style.backgroundImage = `linear-gradient(90deg, #d7b6ff ${pct}%, #5e5e66 ${pct}%)`;
  }

  function paintKaraoke(force) {
    if (!synced || !media || !kTopEl) return;
    const t = media.currentTime + lyricOffset;
    const idx = indexAt(t);
    if (force || idx !== curIdx) { curIdx = idx; setKaraokeLines(idx); }
    let frac = 0;
    if (idx >= 0) {
      const startT = lines[idx].time;
      const endT = idx + 1 < lines.length
        ? lines[idx + 1].time
        : (Number.isFinite(media.duration) ? media.duration : startT + 5);
      frac = (t - startT) / Math.max(0.15, endT - startT);
    }
    const topActive = idx >= 0 && idx % 2 === 0;
    applyFillTo(kTopEl, topActive ? frac : 0);
    applyFillTo(kBotEl, !topActive && idx >= 0 ? frac : 0);
  }

  function karaokeTick() {
    karaokeRaf = 0;
    if (state.mode !== "karaoke" || !state.open) return;
    paintKaraoke(false);
    if (media && !media.paused && !media.ended) karaokeRaf = requestAnimationFrame(karaokeTick);
  }
  function startKaraoke() { if (!karaokeRaf) karaokeRaf = requestAnimationFrame(karaokeTick); }
  function stopKaraoke() { if (karaokeRaf) { cancelAnimationFrame(karaokeRaf); karaokeRaf = 0; } }

  function refresh() {
    if (state.mode === "karaoke") {
      paintKaraoke(true);
      if (media && !media.paused && !media.ended) startKaraoke();
    } else {
      updateFlow(true);
    }
  }

  function updateOffsetLabel() {
    if (!offEl) return;
    if (lyricOffset === 0) { offEl.classList.add("hidden"); offEl.textContent = ""; return; }
    offEl.classList.remove("hidden");
    offEl.textContent = (lyricOffset > 0 ? "+" : "") + lyricOffset.toFixed(1) + "s";
  }

  function nudgeOffset(delta) {
    lyricOffset = Math.round((lyricOffset + delta) * 10) / 10;
    updateOffsetLabel();
    refresh();
  }


  function renderMode() {
    stopKaraoke();
    bodyEl.textContent = "";
    rows = [];
    flowEl = null;
    kTopEl = null;
    kBotEl = null;
    curIdx = -2;

    if (modeBtn) {
      modeBtn.classList.toggle("hidden", !synced);
      modeBtn.textContent = state.mode === "karaoke" ? "Lyrics" : "Karaoke";
    }
    if (syncEl) syncEl.classList.toggle("hidden", !synced);

    if (state.mode === "karaoke" && synced) {
      const k = document.createElement("div");
      k.className = "karaoke";
      kTopEl = document.createElement("div");
      kTopEl.className = "kline ktop";
      kBotEl = document.createElement("div");
      kBotEl.className = "kline kbot";
      k.append(kTopEl, kBotEl);
      bodyEl.appendChild(k);
    } else {
      const flow = document.createElement("div");
      flow.className = "flow";
      flowEl = flow;
      lines.forEach((ln) => {
        const row = document.createElement("div");
        row.className = synced ? "row" : "row nolink";
        const tx = document.createElement("span");
        tx.className = "tx";
        tx.textContent = ln.text || "♪";
        row.appendChild(tx);
        if (synced) {
          const tm = document.createElement("span");
          tm.className = "tm";
          tm.textContent = fmt(ln.time);
          row.appendChild(tm);
          row.addEventListener("click", () => {
            media.currentTime = Math.max(0, ln.time - lyricOffset); // the line shows at time + lyricOffset
            if (media.play) media.play();
            if (media.focus) media.focus();
          });
        }
        flow.appendChild(row);
        rows.push(row);
      });
      bodyEl.appendChild(flow);
      setFlowPadding();
    }
    refresh();
  }

  function makeDraggable(handle) {
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    handle.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".b")) return;
      dragging = true;
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      const r = wrap.getBoundingClientRect();
      ox = r.left; oy = r.top; sx = e.clientX; sy = e.clientY;
      wrap.style.right = "auto"; wrap.style.bottom = "auto";
      wrap.style.left = ox + "px"; wrap.style.top = oy + "px";
      e.preventDefault();
    });
    handle.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const w = wrap.getBoundingClientRect();
      let nl = ox + (e.clientX - sx);
      let nt = oy + (e.clientY - sy);
      nl = Math.max(0, Math.min(window.innerWidth - Math.min(80, w.width), nl));
      nt = Math.max(0, Math.min(window.innerHeight - 28, nt));
      wrap.style.left = nl + "px";
      wrap.style.top = nt + "px";
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      state.left = parseInt(wrap.style.left, 10);
      state.top = parseInt(wrap.style.top, 10);
      saveUI();
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  function buildPanel(meta, saved) {
    listeners = new AbortController();
    const host = document.createElement("div");
    host.id = "cvt-lyrics-host";
    Object.assign(host.style, { all: "initial", position: "fixed", zIndex: "2147483646" });
    const root = host.attachShadow({ mode: "open" });

    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; margin: 0; font-family: system-ui, "Microsoft JhengHei", sans-serif; }
        .wrap {
          position: fixed; left: 16px; bottom: 16px; width: 360px; height: 360px;
          background: rgba(13,13,15,0.92); color: #e8e8ea; border: 1px solid #2a2a2e;
          border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,0.5);
          display: flex; flex-direction: column; overflow: hidden;
          resize: both; min-width: 220px; min-height: 120px;
          backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px);
        }
        .head {
          display: flex; align-items: center; gap: 8px; padding: 8px 10px;
          cursor: move; user-select: none; border-bottom: 1px solid #2a2a2e;
          background: rgba(255,255,255,0.03); flex: none;
        }
        .grip { color: #5a5a62; font-size: 12px; letter-spacing: -2px; }
        .ttl { flex: 1; font-size: 13px; font-weight: 600; color: #c9a0ff;
               white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .b { background: transparent; border: 1px solid #3a3a40; color: #ccc; border-radius: 6px;
             width: 28px; height: 24px; cursor: pointer; font-size: 12px; flex: none; line-height: 1; }
        .b:hover { background: #222; color: #fff; }
        .bm { width: auto; padding: 0 8px; }
        .sync { display: flex; align-items: center; gap: 4px; flex: none; }
        .off { font-size: 11px; color: #c9a0ff; min-width: 32px; text-align: center;
               font-variant-numeric: tabular-nums; }
        .body { flex: 1; overflow: hidden; display: flex; min-height: 0; }

        .flow { position: relative; flex: 1; overflow-y: auto; overflow-x: hidden; padding: 6px 8px;
                text-align: center; scrollbar-width: none; -ms-overflow-style: none; }
        .flow::-webkit-scrollbar { width: 0; height: 0; display: none; }
        .row { position: relative; display: block; padding: 8px 34px; border-radius: 8px; cursor: pointer;
               color: #76767e; font-size: 15px; line-height: 1.45;
               transform-origin: center; transition: color .25s ease, transform .25s ease; }
        .row:hover { color: #cfcfd2; background: rgba(255,255,255,0.05); }
        .row.cur { color: #fff; font-weight: 700; transform: scale(1.25); }
        .row.nolink { cursor: default; }
        .row.nolink:hover { background: transparent; }
        .row .tm { position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
                   font-size: 11px; color: #9a9aa2; opacity: 0; transition: opacity .15s;
                   font-variant-numeric: tabular-nums; pointer-events: none; }
        .row:hover .tm { opacity: 1; }

        .karaoke { flex: 1; display: flex; flex-direction: column;
                   justify-content: center; gap: 20px; padding: 18px; }
        .kline { max-width: 100%; line-height: 1.5; word-break: break-word;
                 font-size: 21px; font-weight: 700;
                 -webkit-background-clip: text; background-clip: text;
                 -webkit-text-fill-color: transparent; color: transparent;
                 background-image: linear-gradient(90deg, #d7b6ff 0%, #5e5e66 0%); }
        .ktop { align-self: flex-start; text-align: left; }
        .kbot { align-self: flex-end; text-align: right; }

        .fab { position: fixed; left: 16px; bottom: 16px; width: 42px; height: 42px;
               border-radius: 50%; background: #5a2d8c; color: #fff; border: none; cursor: pointer;
               font-size: 18px; box-shadow: 0 4px 14px rgba(0,0,0,0.5); }
        .fab:hover { background: #6d39a8; }
        .hidden { display: none !important; }
      </style>
      <div class="wrap">
        <div class="head">
          <span class="grip">⋮⋮</span>
          <span class="ttl"></span>
          <span class="sync">
            <button class="b" data-act="later" title="Delay lyrics 0.5s (slower)">◀</button>
            <span class="off hidden"></span>
            <button class="b" data-act="earlier" title="Advance lyrics 0.5s (faster)">▶</button>
          </span>
          <button class="b bm" data-act="mode" title="Switch display (Lyrics / Karaoke)"></button>
          <button class="b" data-act="close" title="Hide">✕</button>
        </div>
        <div class="body"></div>
      </div>
      <button class="fab hidden" title="Show lyrics">🎵</button>
    `;

    wrap = root.querySelector(".wrap");
    fab = root.querySelector(".fab");
    bodyEl = root.querySelector(".body");
    const head = root.querySelector(".head");
    modeBtn = root.querySelector('[data-act="mode"]');
    syncEl = root.querySelector(".sync");
    offEl = root.querySelector(".off");
    const earlierBtn = root.querySelector('[data-act="earlier"]');
    const laterBtn = root.querySelector('[data-act="later"]');
    const closeBtn = root.querySelector('[data-act="close"]');
    root.querySelector(".ttl").textContent = meta.title || "Lyrics";

    if (saved.mode === "karaoke" || saved.mode === "subtitle") state.mode = "karaoke";
    else if (saved.mode === "scroll") state.mode = "scroll";
    if (typeof saved.width === "number") { wrap.style.width = saved.width + "px"; state.width = saved.width; }
    if (typeof saved.height === "number") { wrap.style.height = saved.height + "px"; state.height = saved.height; }
    if (typeof saved.left === "number" && typeof saved.top === "number") {
      // same bounds as dragging: the saved spot may be off a smaller window
      const left = Math.max(0, Math.min(saved.left, window.innerWidth - 80));
      const top = Math.max(0, Math.min(saved.top, window.innerHeight - 28));
      wrap.style.right = "auto"; wrap.style.bottom = "auto";
      wrap.style.left = left + "px"; wrap.style.top = top + "px";
      state.left = left; state.top = top;
    }
    if (saved.open === false) { wrap.classList.add("hidden"); fab.classList.remove("hidden"); state.open = false; }

    earlierBtn.addEventListener("click", () => nudgeOffset(0.5));
    laterBtn.addEventListener("click", () => nudgeOffset(-0.5));
    updateOffsetLabel();

    modeBtn.addEventListener("click", () => {
      if (!synced) return;
      state.mode = state.mode === "scroll" ? "karaoke" : "scroll";
      renderMode();
      saveUI();
    });
    closeBtn.addEventListener("click", () => {
      wrap.classList.add("hidden");
      fab.classList.remove("hidden");
      state.open = false;
      stopKaraoke();
      saveUI();
    });
    fab.addEventListener("click", () => {
      wrap.classList.remove("hidden");
      fab.classList.add("hidden");
      state.open = true;
      saveUI();
      setFlowPadding();
      refresh();
    });

    makeDraggable(head);

    let rzRaf = 0;
    resizeObs = new ResizeObserver(() => {
      if (rzRaf) return;
      rzRaf = requestAnimationFrame(() => {
        rzRaf = 0;
        const r = wrap.getBoundingClientRect();
        state.width = Math.round(r.width);
        state.height = Math.round(r.height);
        saveUI();
        setFlowPadding();
        if (state.mode === "scroll") updateFlow(true);
      });
    });
    resizeObs.observe(wrap);

    const signal = listeners.signal;
    media.addEventListener("timeupdate", () => {
      if (state.mode !== "scroll") return;
      if (timeRaf) return;
      timeRaf = requestAnimationFrame(() => { timeRaf = 0; updateFlow(false); });
    }, { signal });
    media.addEventListener("seeked", () => {
      if (state.mode === "scroll") updateFlow(true);
      else paintKaraoke(true);
    }, { signal });
    media.addEventListener("play", () => { if (state.mode === "karaoke") startKaraoke(); }, { signal });
    media.addEventListener("playing", () => { if (state.mode === "karaoke") startKaraoke(); }, { signal });
    media.addEventListener("pause", () => { stopKaraoke(); if (state.mode === "karaoke") paintKaraoke(true); }, { signal });
    media.addEventListener("ended", () => { stopKaraoke(); if (state.mode === "karaoke") paintKaraoke(true); }, { signal });

    hostEl = host;
    document.documentElement.appendChild(host);
    renderMode();
  }

  function waitForMedia() {
    return new Promise((resolve) => {
      const found = document.querySelector("video, audio");
      if (found) return resolve(found);
      const obs = new MutationObserver(() => {
        const m = document.querySelector("video, audio");
        if (m) { obs.disconnect(); resolve(m); }
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); resolve(document.querySelector("video, audio")); }, 5000);
    });
  }

  async function start() {
    if (started) return;
    started = true;
    const myToken = ++runToken;
    try {
      media = await waitForMedia();
      if (myToken !== runToken) return;
      if (!media) { started = false; return; }
      const raw = await loadLyrics(location.href);
      if (myToken !== runToken) return;
      if (!raw) { console.log(TAG, "no USLT lyrics found"); return; }

      const parsed = parseLrc(raw);
      const meta = parsed.meta;
      synced = parsed.lines.length > 0;
      lines = synced
        ? parsed.lines
        : raw.split(/\r?\n/).map((s) => ({ time: 0, text: s }));
      if (!synced) state.mode = "scroll";

      const saved = await loadUI();
      if (myToken !== runToken) return;
      console.log(TAG, `loaded ${lines.length} lines (synced=${synced})`);
      buildPanel(meta, saved);
    } catch (e) {
      started = false;
      console.warn(TAG, "failed:", e);
    }
  }
})();
