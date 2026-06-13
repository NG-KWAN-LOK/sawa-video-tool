const DEFAULTS = { enabled: true, seekStep: 10, showToast: true, chaptersEnabled: true, lyricsEnabled: true };
const $ = (id) => document.getElementById(id);

function clampStep(v) {
  let n = parseInt(v, 10);
  if (!Number.isFinite(n)) n = DEFAULTS.seekStep;
  return Math.min(600, Math.max(1, n));
}

function load() {
  chrome.storage.sync.get(DEFAULTS, (s) => {
    $("enabled").checked = s.enabled;
    $("seekStep").value = s.seekStep;
    $("showToast").checked = s.showToast;
    $("chaptersEnabled").checked = s.chaptersEnabled;
    $("lyricsEnabled").checked = s.lyricsEnabled;
  });
}

function save() {
  const step = clampStep($("seekStep").value);
  $("seekStep").value = step;
  chrome.storage.sync.set({
    enabled: $("enabled").checked,
    seekStep: step,
    showToast: $("showToast").checked,
    chaptersEnabled: $("chaptersEnabled").checked,
    lyricsEnabled: $("lyricsEnabled").checked,
  });
}

$("enabled").addEventListener("change", save);
$("showToast").addEventListener("change", save);
$("chaptersEnabled").addEventListener("change", save);
$("lyricsEnabled").addEventListener("change", save);
$("seekStep").addEventListener("change", save);
$("inc").addEventListener("click", () => { $("seekStep").value = clampStep(+$("seekStep").value + 1); save(); });
$("dec").addEventListener("click", () => { $("seekStep").value = clampStep(+$("seekStep").value - 1); save(); });

load();
