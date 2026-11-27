# Remix

**Every version, every dollar, every deadline.**

A private catalog for a working musician: songs, the audio files themselves, tasks, and money —
budgeted per release and totalled across a career. It runs entirely on your own machine. There is
no server, no account, and no upload, because there is nowhere for anything to go.

An RNE Holdings product, and a sibling to [Cense](https://github.com/RNEHOLDINGS/Cense) — same
design system, same no-server posture, same zero-install stack.

**→ [Open Remix](https://rneholdings.github.io/remix-studio/)**

---

## Running it

**Just open the link above.** That is the whole setup. It is served over HTTPS, which is the one
thing folder linking needs, so everything works there including linking your music folder. Chrome
and Edge will offer to install it as a real app, after which it opens in its own window and works
with no connection at all.

Hosting it does not make it less private. The page is static — there is no backend to receive
anything. Your catalog stays in your browser's storage and your audio never leaves your disk;
GitHub serves the same handful of files to everyone and learns nothing about what you do with them.

**Locally, with the folder features.** Clone the repo and run the bundled server:

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```

Then go to <http://localhost:8124>. Port 8124, so it can run alongside Cense on 8123.

**Locally, without them.** Double-click `index.html`. Songs, tasks, releases and money all work,
but folder linking does not — browsers only grant folder access on a secure origin, and a `file://`
page is not one. `http://localhost` and `https://` both are. That is the browser's rule, not a
choice Remix made.

The server is raw PowerShell TCP sockets. That is not for fun — the machine this was built on has
git and nothing else, so anything needing `npm` or `pip` was off the table from the start.

> **A note on the two dev pages.** `selftest.html` and `seed.html` are the test harness and a
> screenshot helper. Nothing links to them, and both refuse to run anywhere but localhost —
> `selftest.html` clears browser storage to start from a known state, which is correct on a dev
> machine and rude anywhere else.

---

## The six tabs

| Tab | What it is for |
| --- | --- |
| **Studio** | The dashboard. What is in flight, what is late, what the money looks like, what changed in the folder. |
| **Songs** | The catalog. Each song carries a stage, key, tempo, collaborators, notes, lyrics, its tasks, and its files. |
| **Notepad** | Writing that is not a song yet. A bar, a hook, a title. Promote one into a song when it earns it. |
| **Tasks** | Everything to do, bucketed by how late it is rather than sorted into one flat list. |
| **Releases** | Singles, EPs, albums, beat tapes. Each one has a budget, a target date, and the songs attached to it. |
| **Money** | Money out and money in, per release and all-time, plus receipts and a tax year view. |

Songs move through seven stages — *idea, demo, tracking, mixing, mastering, released, shelved* —
and the pipeline strip on Studio is a count of each. Click a stage to filter the catalog to it.

---

## Sync

Remix runs on one machine by default. Turning on sync gets your catalog onto
your phone without giving it to anybody.

**Settings → Sync to your other devices.** Pick a passphrase, paste a sync
address, press the button. Same passphrase and address on the phone. Setup for
the address itself is in [SYNC-SETUP.md](SYNC-SETUP.md) — about ten minutes in a
browser, free, no card, no command line.

**How it stays private.** The passphrase is stretched with PBKDF2 into 512 bits:
the first half names a bucket, the second half is an AES-GCM key. The catalog is
encrypted *before* it leaves the device, so the store in the middle holds random
bytes under a name that cannot be worked back into a passphrase. There is no
account, no email, and nothing to log in to. The test suite asserts the song
titles and artist name are literally absent from the bytes that get sent.

One Cloudflare Worker serves both Remix and Cense — each salts the passphrase
with its own name, so the same passphrase lands on different buckets and neither
app can read the other's.

**Merging, not overwriting.** Pull, merge, push, in that order. Records are
matched by id and unioned, so two devices that both added things end up with
both. Deletes leave a tombstone so they stick instead of being resurrected by
the device that still had a copy — including *erase everything*, which
tombstones the lot rather than letting the other device refill it.

Where a record carries its own timestamp — notes do, since they are edited in
place for minutes at a time — the newer side wins. Everything else keeps the
copy on the device doing the sync, so **a song edited on two devices between
syncs loses one version.** That is a real limitation, not a subtle one, and it
is why syncing often beats syncing rarely.

**What does not travel:**

- **Receipt photos.** The expense syncs; the photo stays on the device that took
  it, and other devices mark it as having its photo elsewhere. Photos are far
  bigger than everything else combined, and one blob per sync would not hold.
- **Which folder your music is in.** A folder permission means nothing on
  another machine, so each device links its own.

**The one trap worth knowing.** Your bucket's address is derived *from* the
passphrase, so a typo does not fail to decrypt — it points at a different, empty
bucket. That would read as a successful sync that lost everything, so the app
says so explicitly: if a second device reports *nothing was at that address
yet*, the passphrase does not match. Check it before adding anything there.

---

## Notepad

Ideas do not arrive with a title and a stage attached. Before the Notepad, writing anything down
meant creating a song first, expanding it, and finding the lyrics box — friction at exactly the
moment you cannot afford it. Now there is one box on one screen: type, hit **Ctrl+Enter**, done.
No title required, no decision about where it belongs.

- **It autosaves as you type**, on a half-second debounce, and flushes when you collapse a note,
  navigate away, or the tab is hidden. Every other field in the app saves on blur; a half-typed
  expense is an inconvenience, a half-typed verse that vanished is the reason people stop trusting
  software with their writing.
- **Typing never re-renders.** Rebuilding the view mid-word throws the caret to the end of the
  textarea, so the state is updated in place and the word counter is patched by hand. There is a
  test that types into a note and asserts the caret has not moved.
- Untitled notes are labelled by their first line, which is nearly always either the title you were
  going to give it or the hook itself.
- Pin the ones you are working on; the rest sort by most recently touched. Search covers the body,
  not just titles.

**Turning a note into a song moves the writing** into that song's lyrics and removes the note. It
does not copy it. Two homes for the same lyric is how you end up with three versions and no idea
which one you actually sang. It is undoable if you disagree.

---

## Album Mode

A record is a different job from a song. Six tracks all sitting at "demo" is not 60% of an album —
it is one decision made six times and nothing finished. Album Mode answers one question loudly:
*what is the single thing that moves this record closest to done today.*

Switch it on from a release's detail panel. It **unlocks at six tracks**, because below that the
answer is obvious and a board is just decoration. One record at a time — turning it on elsewhere
turns it off here, since two competing "focus" screens is the opposite of focus.

The board then sits at the top of Studio:

- **Completion**, weighted by stage rather than counting finished tracks. The weights are not evenly
  spaced: tracking is the long middle (`0.45`), and mastering → released is an upload, not a month
  (`0.9` → `1`). Shelved tracks count neither toward the six nor against the percentage.
- **The next objective** — exactly one, never a list. Something genuinely late beats something
  merely next; an unstarted track beats a nearly-finished one; an upload beats both once the work
  is done.
- **The track map**, six dots per song, so the whole record reads at a glance.
- **Milestones** that unlock — every track demoed, half of it tracked, first master back, budget
  held, shipped.

Tasks gains an "Only \<album\>" filter while it is on.

---

## Receipts and taxes

Attach invoice photos to any expense — the camera button on each ledger row. They go one of two
places, in this order:

1. **A receipts folder you linked**, written as real JPEGs into `<folder>/<year>/<release>/`. Files
   that outlive this browser profile and that an accountant can open.
2. **Failing that, inside the app**, where they ride along in the JSON backup export.

This receipts folder is the **only** folder Remix ever writes to. The music vault is opened
read-only and is entirely unaffected — separate handle, separate permission, and write access to
one grants nothing over the other.

Photos are downscaled to a 1800px long edge at JPEG quality 0.82 before storing. A phone camera
produces a 4 MB wall of pixels for a piece of paper; receipts need to be legible, not archival, and
the difference across a few hundred of them decides whether the backup file is still openable.

The **Taxes** section in Money answers the question the tiles do not: not "what did I spend" but
"which of it can I actually prove". Pick a year, and it shows deductible totals by category, how
much of the spend has a photo behind it, and a list of what is still missing one. *Export summary*
gives you a CSV indexed to the photo paths.

---

## Finding files in a big folder

The title matcher handles the tidy case. For the real one — ten thousand files, half of them called
`bounce_3.wav` — open a song and hit **Search the folder…**. Type any part of a filename or path,
attach what belongs to the song.

An attachment is permanent for that path: it overrides the matcher, and detaching pins the file to
*nobody* rather than handing it straight back to be re-claimed.

The scan itself lists names first and then reads file metadata 24 at a time, because doing that
one-at-a-time inside the directory walk is what made a real stem library take minutes. It stops at
20,000 files or 8 levels deep, and says so when it does.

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
| Which folders are linked | IndexedDB (`remix-vault`, store `handles`) | until you clear site data |
| Receipt photos, folder linked | your receipts folder, as JPEGs | anything — they are just files |
| Receipt photos, no folder | IndexedDB (`remix-vault`, store `blobs`) | until you clear site data |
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
person would — clicking nav tabs, filling forms, toggling checkboxes, attaching a photo — then
asserts on what actually rendered. 110 assertions at last count.

It has to run in **two passes**, and the reason matters:

```powershell
# with serve.ps1 already running
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$prof = "$env:TEMP\remix-test"

# Pass one: real time. Runs the suite, parks the report in localStorage,
# then closes itself -- so wait for the exit rather than guessing a sleep.
$p = Start-Process -PassThru $edge -ArgumentList '--headless=new','--disable-gpu',
     "--user-data-dir=$prof",'http://localhost:8124/selftest.html'
if (-not $p.WaitForExit(60000)) { Stop-Process -Id $p.Id -Force }

# Pass two: read the report back out of the same profile.
& $edge --headless=new --disable-gpu --user-data-dir="$prof" --virtual-time-budget=5000 `
        --dump-dom "http://localhost:8124/selftest.html?read=1"
```

Look for `=== ALL PASS ===` near the top of the dumped DOM.

**Why two passes.** The obvious one-liner — `--dump-dom --virtual-time-budget=15000` — reports
false failures on anything touching receipts. Chromium's virtual clock fast-forwards timers but
never schedules IndexedDB's backend callbacks, so a transaction simply never completes and the
`await` inside `addReceipt` hangs with no error and no rejection. Canvas and image decoding are
unaffected, which makes it look like a storage bug in the app when it is an artifact of the flag.
Pass one therefore runs in real time; since `--dump-dom` fires at the load event, long before the
suite finishes, pass two exists purely to read the result back.

**Why the page closes itself.** Force-killing Chromium can discard a `localStorage` write that has
not been flushed yet. That loses the entire report and is indistinguishable from the suite hanging —
it cost a debugging round exactly once. The suite calls `window.close()` after writing, which
flushes cleanly and gives the runner a real exit to wait on.

Four things the harness has already caught:

- **The by-release table has to reconcile with the tiles above it.** Unassigned spend got its own
  row; unassigned income did not, so the footer total quietly disagreed with the Net tile.
- **`.inp` is `width: 100%`,** which inside a flex row means "take the whole line" — a row of four
  dropdowns rendered as four stacked rows. That is what `.inp-fit` exists to undo.
- **`.td-act` was used before it existed** — a class carried over from Cense with no matching rule,
  so the ledger's trailing buttons did not align.
- Expanded cards accumulate in `ui.openSongs` / `ui.openReleases`, so `.song.open` matches whichever
  was opened *first*. Tests address cards by title for this reason, and so should any future one.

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
