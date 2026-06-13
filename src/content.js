(() => {
  "use strict";

  const DEFAULTS = { enabled: true, seekStep: 10, showToast: true };
  const settings = { ...DEFAULTS };

  const isMediaViewer =
    location.protocol === "file:" && /^(audio|video)\//i.test(document.contentType || "");

  chrome.storage.sync.get(DEFAULTS, (loaded) => Object.assign(settings, loaded));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key in settings) settings[key] = newValue;
    }
  });

  function isEditable(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
  }

  function deepActiveElement() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
    }
    return el;
  }

  function getFocusedMedia() {
    const el = deepActiveElement();
    if (el && (el.tagName === "VIDEO" || el.tagName === "AUDIO")) return el;
    return null;
  }

  function seek(media, delta) {
    let t = media.currentTime + delta;
    if (t < 0) t = 0;
    if (Number.isFinite(media.duration) && t > media.duration) t = media.duration;
    media.currentTime = t;
  }

  window.addEventListener(
    "keydown",
    (e) => {
      if (!settings.enabled) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.defaultPrevented) return;
      if (isEditable(e.target) || isEditable(deepActiveElement())) return;

      let media = getFocusedMedia();
      if (!media && isMediaViewer) media = document.querySelector("video, audio");
      if (!media) return;
      if (!media.controls) return;

      const step = Number(settings.seekStep) || DEFAULTS.seekStep;
      const delta = e.key === "ArrowRight" ? step : -step;

      e.preventDefault();
      e.stopPropagation();

      seek(media, delta);
      if (settings.showToast) showToast(delta);
    },
    true
  );

  let toastEl = null;
  let toastTimer = null;

  function ensureToast() {
    if (toastEl && toastEl.isConnected) return toastEl;
    toastEl = document.createElement("div");
    Object.assign(toastEl.style, {
      position: "fixed",
      left: "50%",
      bottom: "12%",
      transform: "translateX(-50%)",
      zIndex: "2147483647",
      padding: "8px 16px",
      borderRadius: "999px",
      background: "rgba(0,0,0,0.78)",
      color: "#fff",
      font: "600 15px/1.2 system-ui, -apple-system, 'Segoe UI', sans-serif",
      pointerEvents: "none",
      opacity: "0",
      transition: "opacity 0.15s ease",
      whiteSpace: "nowrap",
    });
    (document.body || document.documentElement).appendChild(toastEl);
    return toastEl;
  }

  function showToast(delta) {
    const el = ensureToast();
    const sign = delta > 0 ? "⏩ +" : "⏪ −";
    el.textContent = `${sign}${Math.abs(delta)}s`;
    el.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.opacity = "0";
    }, 600);
  }
})();
