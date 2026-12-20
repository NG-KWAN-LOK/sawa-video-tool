# 🎬 Sawa Video Tool

**A lightweight Chrome extension that upgrades Chrome's built-in video & audio player —
custom arrow-key seeking, chapter navigation, and synced lyrics for your local files.**

Chrome's native media viewer (the player you get when you open a `.mp4`, `.mp3`, etc.
directly in the browser) is intentionally bare-bones. This extension adds the things
it's missing most, without replacing the player or installing anything heavy:

- ⏩ seek by a **custom number of seconds** with ← / →
- 📑 a **clickable chapter list** for files with embedded chapters
- 🎵 a **lyrics panel** (scrolling + karaoke) for MP3s with embedded lyrics
- 🥽 a **VR player** for 360° / 180° / fisheye videos — drag to look around

It's a plain Manifest V3 extension — no build step, no tracking, no external servers.

> **Note:** This extension is not on the Chrome Web Store yet; install it as an
> unpacked extension (see [Installation](#-installation)).

---

## ✨ Features

### ⏩ Configurable arrow-key seek
Chrome's native player jumps a fixed ~5 seconds on ← / → and you can't change it in
settings. This extension lets you set **any step from 1 to 600 seconds**, with an optional
on-screen indicator (`⏩ +10s`). It only affects Chrome's **native** player, so sites with
their own players (YouTube, etc.) are untouched.

### 📑 Local chapter sidebar
Open a local `.mp4` / `.m4a` / `.m4b` / `.mp3` that has **embedded chapters** and a
clickable chapter list slides in on the right. Click any chapter to jump to it; the current
chapter highlights automatically as you listen. Great for audiobooks, podcasts, and lectures.

### 🎵 Local lyrics panel
Open a local `.mp3` whose tag contains **LRC lyrics** and a floating, **draggable & resizable**
lyrics panel appears. Two views you can switch between any time:

| View | What it looks like |
| --- | --- |
| **Lyrics** | A centered, auto-scrolling view — the current line is enlarged in the middle, neighboring lines shrink above and below. Hover a line to see its timestamp; click it to jump there. |
| **Karaoke** | A classic two-line KTV view — the line being sung fills left→right in time with playback while the next line previews; the two rows alternate as the song plays. |

Seeked around and the lyrics drifted a bit? Use the **◀ / ▶ fine-tune buttons** to nudge the
lyric timing by 0.5s (◀ = later/slower, ▶ = earlier/faster). This only shifts the **lyric
display — your playback position is never changed.**

### 🥽 Local VR player
Open a local VR video and click **VR** (top-left) or press **V**: the page turns into a
look-around view, as if you stood inside the video. It plays **360°** and **180°**
(equirectangular) and **fisheye** videos, mono or stereo (side-by-side or top/bottom — the left
eye is shown). The format is detected even without spherical metadata: from the file name
(`_LR`, `_TB`, `_180`, `_360`, `FISHEYE190`, `MKX200` …), the aspect ratio, and the picture
itself (two matching halves = stereo, black corners around a circle = fisheye). If it guesses
wrong, pick the projection and layout from the menus at the top.

---

## 📦 Installation

Since the extension isn't published to the Chrome Web Store, load it manually:

1. **Download** this repository (Code → Download ZIP, then unzip — or `git clone`).
2. Open **`chrome://extensions`** in Chrome.
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the project folder (`sawa-video-tool`).
5. ⚠️ **Important:** click **Details** on the extension and enable
   **“Allow access to file URLs.”**
   This is required for the chapter sidebar and lyrics panel to work on local files —
   without it, the extension can't read `file://` pages.
6. (Optional) Pin the extension so you can click its icon to open the settings popup.

---

## 🚀 Usage

### Arrow-key seek
1. Click the video/audio once so it has focus.
2. Press **←** or **→** to seek by your configured number of seconds.

> Focus matters because Chrome's own seeking also only works on the focused player.
> Typing in inputs / text boxes is never hijacked.

### Chapter sidebar
1. Open a local media file in Chrome, e.g. drag a `.mp4`/`.mp3` into a tab or press
   `Ctrl/⌘ + O`.
2. If the file has embedded chapters, the sidebar appears on the right automatically.
3. Click a chapter to jump; collapse the sidebar with the **▶** button (reopen with **☰**).

### Lyrics panel
1. Open a local `.mp3` that has lyrics embedded in its tag.
2. The lyrics panel appears (bottom-left by default). **Drag the header** to move it, drag
   the **bottom-right corner** to resize it.
3. Use the header button to switch between **Lyrics** and **Karaoke** views.
4. Use **◀ / ▶** to fine-tune lyric timing if it drifts after seeking.
5. Click **✕** to collapse the panel to a small 🎵 button; click that to bring it back.

Its position, size, and chosen view are remembered between sessions.

### VR player
1. Open a local VR video in Chrome and click **VR** (top-left) or press **V**.
2. The first time on a page, Chrome may refuse to let the extension read the local file's
   picture: choose the **same file** once more in the dialog that opens. Its path is already on
   the clipboard — paste it into the file name box and press Enter.
3. **Drag** to look around, **scroll** to zoom, **click** to play/pause, **double-click** (or
   **F**) for full screen, **R** to look straight ahead, **right-drag around the centre** (the picture
   turns a quarter as far as the pointer; or **[** / **]**, 0.5° a press) to level a tilted horizon against a grid
   of straight lines (**R** keeps it), **Esc** (or **V**) to leave.
   ← / → keep seeking as usual.
4. Wrong format? Choose **Projection** (360° / 180° / Fisheye 180–220°) and **Layout**
   (Mono / Side by side / Top / bottom) at the top. Fisheye videos rarely say their lens
   angle, so try 190° or 200° if straight lines look bent.

<!-- Tip: add screenshots/GIFs here for the chapter sidebar and the two lyrics views. -->

---

## ⚙️ Settings

Click the extension icon to open the popup:

| Setting | Default | Description |
| --- | --- | --- |
| **Enabled** | on | Master switch for arrow-key seek |
| **← / → seek seconds** | 10s | Seconds to seek per arrow press (1–600) |
| **Show seek indicator** | on | Brief on-screen toast such as `⏩ +10s` |
| **Chapter sidebar** | on | Show the chapter list on local `file://` media |
| **Lyrics panel** | on | Show the LRC lyrics panel for local MP3s |

Settings sync via `chrome.storage.sync`, so they follow your Chrome profile.

---

## ❓ FAQ & notes

- **Does it work on YouTube / Netflix / streaming sites?**
  The arrow-key seek only acts on Chrome's **native** player (`controls === true`), so sites
  with their own players keep their own behavior. The chapter/lyrics features are for **local
  files** opened directly in Chrome.

- **The lyrics panel doesn't show up.**
  Make sure (1) “Allow access to file URLs” is enabled, (2) you opened the `.mp3` directly in
  Chrome, and (3) the file actually has lyrics in its tag. Press `F12` and look for
  `[cvt-lyrics]` messages in the Console for details.

- **Where do the lyrics come from?**
  From the MP3's own ID3v2 tag (the **USLT** “unsynchronised lyrics” frame containing
  `[mm:ss.xx]` LRC text). Nothing is fetched from the internet.

- **Is my data sent anywhere?**
  No. Everything runs locally in your browser. The extension reads only the local file you
  open and stores small caches/settings in Chrome's own storage.

---

## 🔧 How it works (for the curious)

- **Arrow seek** intercepts the ← / → `keydown` in the capture phase, cancels Chrome's
  built-in jump, and sets `currentTime` by your configured amount.
- **Chapters** are parsed straight from the container bytes in the background service worker
  (a `file://` page can't fetch its own file): the Nero `chpl` atom for MP4/M4A/M4B, and
  ID3v2 `CHAP` frames for MP3. Results are cached and re-validated when the file changes.
- **Lyrics** are decoded from the MP3's ID3v2 **USLT** frame and parsed as LRC, then rendered
  in a Shadow-DOM panel so page styles never interfere.
- **VR** draws the video with WebGL2: for every screen pixel a shader turns the viewing
  direction into a point of the frame (equirectangular or equidistant fisheye, inside the
  shown eye). A `file://` page's own video counts as cross-origin, so when Chrome blocks
  reading it, the re-chosen file is played from a `blob:` URL instead.

---

## 📁 Project structure

```
manifest.json      Manifest V3 definition
src/content.js     Arrow-key interception + seek + toast (runs on all pages)
src/background.js  Service worker — byte-level parsing of MP4 chapters,
                   MP3 ID3 CHAP chapters, and MP3 USLT lyrics
src/chapters.js    Chapter sidebar UI (local file:// media)
src/lyrics.js      Lyrics panel UI — scroll + karaoke views, draggable/resizable,
                   timing fine-tune (local file:// MP3)
src/vr.js          VR player UI — look-around view, controls, re-opening a local file
src/vr-detect.js   VR format detection (file name, aspect ratio, picture)
src/vr-render.js   WebGL2 renderer for equirectangular / fisheye video
src/popup.html     Settings popup
src/popup.js       Settings load/save
test/              node --test test/  (VR format detection)
```

---

## 📄 License

No license file is included yet. If you plan to publish or share this, add a `LICENSE`
(for example, the [MIT License](https://choosealicense.com/licenses/mit/)).
