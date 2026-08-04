# Remix

**Every version, every dollar, every deadline.**

A private catalog for a working musician: songs, the audio files themselves, tasks, and money —
budgeted per release and totalled across a career. It runs entirely on your own machine. There is
no server, no account, and no upload, because there is nowhere for anything to go.

An RNE Holdings product, and a sibling to [Cense](../My%20budgeting%20app) — same design system,
same no-server posture, same zero-install stack.

---

## Running it

**The quick way.** Double-click `index.html`. Songs, tasks, releases and money all work.

**The full way.** Run the bundled server and open the local address:

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Then go to <http://localhost:8124>.

You need the second one to **link your music folder**, and that is the browser's rule rather than a
choice Remix made. Folder access is only granted on a secure origin, and a `file://` page is not
one — `http://localhost` is. Chrome and Edge will also offer to install Remix as a real app once
it is served this way.

Port 8124, so it can run at the same time as Cense on 8123.

The server is raw PowerShell TCP sockets. That is not for fun — this machine has git and nothing
else, so anything needing `npm` or `pip` was off the table from the start.

---

## The five tabs

| Tab | What it is for |
| --- | --- |
| **Studio** | The dashboard. What is in flight, what is late, what the money looks like, what changed in the folder. |
| **Songs** | The catalog. Each song carries a stage, key, tempo, collaborators, notes, lyrics, its tasks, and its files. |
| **Tasks** | Everything to do, bucketed by how late it is rather than sorted into one flat list. |
| **Releases** | Singles, EPs, albums, beat tapes. Each one has a budget, a target date, and the songs attached to it. |
| **Money** | Money out and money in, per release and all-time. |

Songs move through seven stages — *idea, demo, tracking, mixing, mastering, released, shelved* —
and the pipeline strip on Studio is a count of each. Click a stage to filter the catalog to it.

---

## How the folder linking works

Remix does not have a library you import into. You point it at the folder your music already lives
in, and it reads that folder in place.

- **Read-only, by design.** The permission it requests from the browser is `read`. There is no code
  in this app that writes, renames, moves or deletes a file. If there were, the browser would
  intercept it and prompt you.
- **Nothing is copied.** A forty-gigabyte stem library costs Remix nothing, because it never makes
  a duplicate. Audio is streamed off the disk when you press play and released when you stop.
- **Files find their own songs.** Matching is on the title, collapsed to bare letters and digits, so
  `Blue Hour/blue_hour_v3_ROUGH.wav` lands under *Blue Hour* on its own. Longer titles claim their
  files first, so "Blue Hour (Reprise)" wins over "Blue Hour". Titles under four characters match on
  whole words only, so a song called "Up" does not swallow the whole folder.
- **Badges are guessed from the path** — master, mix, stem, demo, art — with the strongest claim
  winning, so `final master mix.wav` reads as a master.
- **Permission does not survive a tab close.** Browsers drop it deliberately. Remix remembers *which*
  folder, not the access, so reconnecting is one click.

Folder linking is Chromium-only today (Chrome, Edge). Everything else in Remix works in any browser.

DAW project bundles, dot-folders and freeze/backup caches are skipped. The scan stops at 6,000 files
and 8 levels deep, and says so when it does.

---

## Where the data lives

| What | Where | Survives |
| --- | --- | --- |
| Songs, tasks, releases, money | `localStorage`, key `remix.v1` | until you clear site data |
| Which folder is linked | IndexedDB (`remix-vault`) | until you clear site data |
| Your audio | the folder it was already in | Remix cannot touch it |

**Clearing this browser's site data erases the catalog.** Export a backup from Settings now and
then — it is plain JSON, and it contains no audio. Restoring rebuilds every id and cross-reference
from scratch, so a hand-edited or half-corrupt file cannot leave orphaned pointers behind.

If storage is ever unreadable, Remix starts empty *and refuses to save over it*, with a warning at
the top of the screen. Silently overwriting recoverable data would be the worse failure.

---

## Privacy

- No network calls. Not analytics, not fonts, not a crash reporter. The service worker caches only
  Remix's own files so it opens with no connection at all.
- No account, no sign-in, no sync.
- Read-only access to exactly one folder that you chose.

**Ctrl+H** masks every figure on screen for when someone wanders behind you in the control room.
It survives a reload.

---

## Files

```
index.html      the app shell
app.js          all of it — state, five views, the folder vault
styles.css      design tokens shared with Cense, plus Remix's own components
about.html      what it is and why it works this way
sw.js           offline caching of the app's own files (bump CACHE when you edit anything)
manifest.webmanifest
serve.ps1       static server, raw PowerShell sockets, port 8124
make-icons.ps1  regenerates the PNG icons via System.Drawing
selftest.html   ~70 assertions driven through the real DOM
seed.html       loads the sample catalog, for screenshots
```

---

## Verifying a change

There is no test runner on this machine, so the harness is a page and a browser.
`selftest.html` builds the same shell `index.html` does, loads `app.js`, and drives it the way a
person would — clicking nav tabs, filling forms, toggling checkboxes — then asserts on what
actually rendered. Edge runs it headless and prints the results:

```powershell
# with serve.ps1 already running
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
& $edge --headless=new --disable-gpu --virtual-time-budget=6000 `
        --user-data-dir="$env:TEMP\remix-test" `
        --dump-dom "http://localhost:8124/selftest.html"
```

Look for `=== ALL PASS ===` near the top of the dumped DOM.

Two things it has already caught, both worth knowing about:

- **The by-release table has to reconcile with the tiles above it.** Unassigned spend got its own
  row; unassigned income did not, so the footer total quietly disagreed with the Net tile.
- **`.inp` is `width: 100%`,** which inside a flex row means "take the whole line" — a row of four
  dropdowns rendered as four stacked rows. That is what `.inp-fit` exists to undo.

For screenshots, `seed.html` loads the sample catalog into a profile and takes a `#hash` for which
tab to open, so `--screenshot` can capture a populated view:

```powershell
& $edge --headless=new --user-data-dir="$env:TEMP\remix-shot" --virtual-time-budget=4000 `
        --dump-dom "http://localhost:8124/seed.html" | Out-Null
& $edge --headless=new --user-data-dir="$env:TEMP\remix-shot" --virtual-time-budget=4000 `
        --window-size=1280,1500 --screenshot="shot.png" "http://localhost:8124/seed.html#money"
```

One trap: headless Edge will not open a window narrower than about 477 CSS pixels, so a
`--window-size=390` screenshot is a 390-wide crop of a 477-wide layout and *looks* broken at the
right edge when nothing is wrong. The overflow assertion pins `document.body` to 390px and measures
against that instead.

Vanilla JavaScript, no build step, no dependencies. The one corner using `async`/`await` is the
folder vault — directory enumeration is an async iterator with no callback form, and the API is
Chromium-only regardless.

---

## Keyboard

- **Enter** in any add-field commits it.
- **Ctrl+H** hides every amount.
- **Esc** closes a dialog.
