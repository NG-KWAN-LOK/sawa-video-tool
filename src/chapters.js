(() => {
  "use strict";

  const TAG = "[cvt-chapters]";
  const SIDEBAR_W = 320;

  const isMediaViewer =
    location.protocol === "file:" &&
    /^(audio|video)\//i.test(document.contentType || "");
  if (!isMediaViewer) return;

  let started = false;
  let runToken = 0;
  let mediaEl = null;
  let onTimeUpdate = null;

  function applyEnabled(on) {
    if (on && !started) start();
    else if (!on && started) stop();
  }

  chrome.storage.sync.get({ chaptersEnabled: true }, (s) =>
    applyEnabled(s.chaptersEnabled),
  );
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.chaptersEnabled) {
      applyEnabled(changes.chaptersEnabled.newValue);
    }
  });

  function stop() {
    started = false;
    runToken++;
    if (mediaEl && onTimeUpdate)
      mediaEl.removeEventListener("timeupdate", onTimeUpdate);
    mediaEl = null;
    onTimeUpdate = null;
    document.getElementById("cvt-host")?.remove();
    document.getElementById("cvt-layout-css")?.remove();
    document.documentElement.classList.remove("cvt-on");
  }

  async function loadChapters(url) {
    const resp = await new Promise((resolve) =>
      chrome.runtime.sendMessage({ type: "cvt-get-chapters", url }, (r) => {
        if (chrome.runtime.lastError)
          resolve({ error: chrome.runtime.lastError.message });
        else resolve(r || {});
      }),
    );
    if (resp.debug) console.log(TAG, "read debug:", resp.debug);
    if (resp.error) throw new Error(resp.error);
    return resp.chapters || null;
  }

  function fmt(s) {
    s = Math.round(s);
    const h = (s / 3600) | 0,
      m = ((s % 3600) / 60) | 0,
      c = s % 60;
    return (
      (h ? h + ":" : "") +
      (h ? String(m).padStart(2, "0") : m) +
      ":" +
      String(c).padStart(2, "0")
    );
  }

  function injectLayoutCss() {
    if (document.getElementById("cvt-layout-css")) return;
    const st = document.createElement("style");
    st.id = "cvt-layout-css";
    st.textContent = `
      html.cvt-on video {
        position: fixed !important; left: 0 !important; top: 0 !important;
        width: calc(100vw - ${SIDEBAR_W}px) !important; height: 100vh !important;
        max-width: none !important; max-height: none !important;
        object-fit: contain !important; background: #000 !important;
      }
      html.cvt-on audio {
        position: fixed !important; left: 0 !important; top: 50% !important;
        transform: translateY(-50%) !important;
        width: calc(100vw - ${SIDEBAR_W}px) !important;
      }
    `;
    document.documentElement.appendChild(st);
  }

  function buildSidebar(media, chapters) {
    injectLayoutCss();
    document.documentElement.classList.add("cvt-on");

    const host = document.createElement("div");
    host.id = "cvt-host";
    Object.assign(host.style, {
      all: "initial",
      position: "fixed",
      zIndex: "2147483647",
    });
    const root = host.attachShadow({ mode: "open" });

    const title = (
      document.title ||
      decodeURIComponent(location.pathname.split("/").pop()) ||
      ""
    ).replace(/\.[^.]+$/, "");

    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; margin: 0; font-family: system-ui, "Microsoft JhengHei", sans-serif; }
        .bar {
          position: fixed; right: 0; top: 0; bottom: 0; width: ${SIDEBAR_W}px;
          background: #0d0d0f; color: #ddd; border-left: 1px solid #2a2a2e;
          display: flex; flex-direction: column; font-size: 13px;
        }
        .head { display: flex; align-items: center; gap: 8px; padding: 12px; border-bottom: 1px solid #2a2a2e; }
        .head h1 { font-size: 14px; color: #c9a0ff; font-weight: 600; flex: 1;
                   overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .btn { background: transparent; border: 1px solid #3a3a40; color: #ccc; border-radius: 6px;
               width: 26px; height: 26px; cursor: pointer; font-size: 13px; flex: none; }
        .btn:hover { background: #222; }
        .list { flex: 1; overflow-y: auto; padding: 6px; }
        a { display: flex; gap: 8px; padding: 7px 8px; color: #ddd; text-decoration: none;
            border-radius: 5px; cursor: pointer; line-height: 1.35; }
        a:hover { background: #1c1c20; color: #fff; }
        a.on { background: #5a2d8c; color: #fff; }
        a b { color: #c9a0ff; font-weight: 400; font-variant-numeric: tabular-nums; flex: none; min-width: 52px; }
        a.on b { color: #e6d4ff; }
        .foot { padding: 8px 12px; border-top: 1px solid #2a2a2e; color: #666; font-size: 11px; }
        .show { position: fixed; right: 10px; top: 10px; }
        .hidden { display: none; }
      </style>
      <div class="bar">
        <div class="head">
          <h1></h1>
          <button class="btn" id="collapse" title="Hide">▶</button>
        </div>
        <div class="list" id="list"></div>
        <div class="foot">Sawa Video Tool · ${chapters.length} chapters</div>
      </div>
      <button class="btn show hidden" id="show" title="Chapters">☰</button>
    `;

    // file name and chapter titles come from the file: text only, never HTML
    const h1 = root.querySelector("h1");
    h1.textContent = title || "Chapters";
    h1.title = title;

    const list = root.getElementById("list");
    const links = chapters.map((c) => {
      const a = document.createElement("a");
      a.innerHTML = "<b></b><span></span>";
      a.firstChild.textContent = fmt(c.time);
      a.lastChild.textContent = c.title;
      a.addEventListener("click", () => {
        media.currentTime = c.time;
        if (media.play) media.play();
        if (media.focus) media.focus();
      });
      a._t = c.time;
      list.appendChild(a);
      return a;
    });

    let raf = 0;
    let shown = null;
    onTimeUpdate = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const cur = media.currentTime + 0.5;
        let active = null;
        for (const a of links) if (a._t <= cur) active = a;
        // only on a chapter change, so the user can scroll the list while it plays
        if (active === shown) return;
        shown = active;
        for (const a of links) a.className = a === active ? "on" : "";
        if (active) active.scrollIntoView({ block: "nearest" });
      });
    };
    mediaEl = media;
    media.addEventListener("timeupdate", onTimeUpdate);

    const bar = root.querySelector(".bar");
    const show = root.getElementById("show");
    const setOpen = (open) => {
      document.documentElement.classList.toggle("cvt-on", open);
      bar.classList.toggle("hidden", !open);
      show.classList.toggle("hidden", open);
    };
    root
      .getElementById("collapse")
      .addEventListener("click", () => setOpen(false));
    show.addEventListener("click", () => setOpen(true));

    document.documentElement.appendChild(host);
  }

  function waitForMedia() {
    return new Promise((resolve) => {
      const found = document.querySelector("video, audio");
      if (found) return resolve(found);
      const obs = new MutationObserver(() => {
        const m = document.querySelector("video, audio");
        if (m) {
          obs.disconnect();
          resolve(m);
        }
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => {
        obs.disconnect();
        resolve(document.querySelector("video, audio"));
      }, 5000);
    });
  }

  async function start() {
    if (started) return;
    started = true;
    const myToken = ++runToken;
    try {
      const media = await waitForMedia();
      if (myToken !== runToken) return;
      if (!media) {
        started = false;
        return;
      }
      const chapters = await loadChapters(location.href);
      if (myToken !== runToken) return;
      if (!chapters || !chapters.length) {
        console.log(TAG, "no embedded chapters found");
        return;
      }
      console.log(TAG, `loaded ${chapters.length} chapters`);
      buildSidebar(media, chapters);
    } catch (e) {
      started = false;
      console.warn(TAG, "failed:", e);
    }
  }
})();
