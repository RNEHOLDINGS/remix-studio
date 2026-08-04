/* ---------------------------------------------------------------
   Remix — an RNE Holdings product

   The catalog (songs, tasks, releases, money) lives in this browser
   via localStorage. Your audio never moves: Remix reads the folder
   you point it at, in place, read-only. It cannot write, rename,
   move or delete a file, and there is no network code in here at
   all — no server, no account, no upload, nothing to leak.
   --------------------------------------------------------------- */

(function () {
  'use strict';

  var STORE_KEY   = 'remix.v1';
  var THEME_KEY   = 'remix.theme';
  var PRIVATE_KEY = 'remix.private';   /* amounts masked for shoulder-surfing */
  var DEMO_KEY    = 'remix.demo';      /* '1' while the sample catalog is loaded */
  var PREDEMO_KEY = 'remix.predemo';   /* the real catalog, parked while it is */

  var IDB_NAME  = 'remix-vault';
  var IDB_STORE = 'handles';
  var ROOT_KEY  = 'root';

  /* ---------- small helpers ---------- */

  var uid = function () {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  };

  /* Ids end up inside HTML attributes and are used as cross-references between
     songs, tasks, releases and receipts. A backup file is outside data —
     anything that is not a plain token gets a fresh id, and every reference to
     it is rewritten to match so nothing is orphaned. */
  var SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

  var fmtMoney = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 2
  });
  var fmtMoney0 = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0
  });

  /* Privacy mode. Masking only the totals would be theatre — a release prints
     its budget beside a percentage meter, so anyone glancing at the screen
     could recover the figure from the bar. Every currency figure goes at once
     or none of them do. */
  var MASK = '••••';
  var hideMoney = false;

  var money  = function (n) { return hideMoney ? MASK : fmtMoney.format(n || 0); };
  var money0 = function (n) { return hideMoney ? MASK : fmtMoney0.format(n || 0); };

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  var num = function (v) {
    var n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
  };

  var pad = function (n) { return n < 10 ? '0' + n : String(n); };

  var todayISO = function () {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  };

  /* A date string is only real if the calendar agrees. "2026-02-31" and
     "2025-25-12" both look like dates and belong to no week the app can ever
     display — a task due either one is invisible everywhere while still
     sitting in storage. */
  var isYMD = function (v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? '' : v));
    if (!m) return false;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1) return false;
    return d <= new Date(y, mo, 0).getDate();
  };

  var monthOf = function (iso) { return (iso || '').slice(0, 7); };

  /* Whole days between two ISO dates, positive when `iso` is in the future.
     Built from local midnights rather than Date.parse so daylight saving
     cannot make "tomorrow" come out as 0.96 days and round to today. */
  var daysUntil = function (iso) {
    if (!isYMD(iso)) return null;
    var p = iso.split('-');
    var then = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((then - today) / 86400000);
  };

  var dateLabel = function (iso) {
    if (!isYMD(iso)) return '';
    var p = iso.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]))
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  var dateLong = function (iso) {
    if (!isYMD(iso)) return '';
    var p = iso.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]))
      .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  };

  /* "3 days late" reads as a problem; "in 3 days" reads as a plan. The class
     comes back with the words so a caller cannot colour one and label the
     other. */
  var dueLabel = function (iso) {
    var d = daysUntil(iso);
    if (d === null) return null;
    if (d < -1) return { text: (-d) + ' days late', cls: 'due-over' };
    if (d === -1) return { text: 'Yesterday', cls: 'due-over' };
    if (d === 0) return { text: 'Today', cls: 'due-today' };
    if (d === 1) return { text: 'Tomorrow', cls: 'due-today' };
    if (d < 14) return { text: 'in ' + d + ' days', cls: '' };
    return { text: dateLabel(iso), cls: '' };
  };

  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };

  var fmtSize = function (b) {
    if (!b && b !== 0) return '';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return Math.round(b / 1024) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
  };

  /* Titles are matched against file paths, and neither side agrees on how to
     write a space. "Blue Hour", "blue-hour", "BlueHour" and "blue_hour_v3"
     are one song to a human, so everything collapses to bare alphanumerics
     before comparison. */
  var squash = function (s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); };

  var words = function (s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  };

  var sum = function (arr, f) {
    var t = 0;
    for (var i = 0; i < arr.length; i++) t += num(f(arr[i]));
    return t;
  };

  /* ---------- vocabulary ---------- */

  /* Seven stages, in the order a song actually moves through them. The index
     doubles as sort order everywhere a list wants "furthest along last". */
  var STATUSES = [
    { id: 'idea',      label: 'Idea',      blurb: 'a voice memo and a feeling' },
    { id: 'demo',      label: 'Demo',      blurb: 'rough but the shape is there' },
    { id: 'tracking',  label: 'Tracking',  blurb: 'recording the real parts' },
    { id: 'mixing',    label: 'Mixing',    blurb: 'balancing what you captured' },
    { id: 'mastering', label: 'Mastering', blurb: 'final polish before it ships' },
    { id: 'released',  label: 'Released',  blurb: 'out in the world' },
    { id: 'shelved',   label: 'Shelved',   blurb: 'parked, not dead' }
  ];

  var STATUS_IX = {};
  for (var si = 0; si < STATUSES.length; si++) STATUS_IX[STATUSES[si].id] = si;

  var statusLabel = function (id) {
    var s = STATUSES[STATUS_IX[id]];
    return s ? s.label : 'Idea';
  };

  /* "In flight" is everything you could plausibly work on today. It drives the
     dashboard count and deliberately excludes both ends of the pipeline. */
  var inFlight = function (song) {
    return song.status !== 'released' && song.status !== 'shelved';
  };

  var RELEASE_TYPES = ['Single', 'EP', 'Album', 'Mixtape', 'Feature', 'Beat tape'];

  /* Where money goes in music, in roughly the order a project spends it. */
  var EXPENSE_CATS = [
    'Studio time', 'Session players', 'Feature', 'Production / beat',
    'Mixing', 'Mastering', 'Artwork', 'Video', 'Promo & ads',
    'Distribution', 'Gear', 'Rehearsal', 'Travel', 'Legal & admin', 'Other'
  ];

  var INCOME_CATS = [
    'Streaming', 'Live show', 'Merch', 'Sync / licensing',
    'Beat sales', 'Feature fee', 'Advance', 'Other'
  ];

  /* Chart colours cycle the validated categorical palette. Fifteen categories
     against six slots means repeats — the legend carries the name, so a
     repeated hue is a smaller lie than a fifteen-hue rainbow nobody can read. */
  var SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)',
                'var(--series-4)', 'var(--series-5)', 'var(--series-6)'];

  var seriesFor = function (i) { return SERIES[i % SERIES.length]; };

  /* ---------- state ---------- */

  function blankState() {
    return {
      v: 1,
      artist: '',
      songs: [],
      releases: [],
      tasks: [],
      expenses: [],
      income: [],
      /* path -> songId, written only when you assign a file by hand. An empty
         string means "explicitly nobody", which is how you detach a file the
         title matcher grabbed by mistake. Absent means "let the matcher
         decide". */
      fileLinks: {}
    };
  }

  var state = blankState();

  var ui = {
    view: 'studio',
    songFilter: 'all',      /* a status id, or 'all' */
    songQuery: '',
    openSongs: {},          /* songId -> 1 while its detail is expanded */
    taskFilter: 'open',     /* open | all | done */
    openReleases: {},
    undos: [],
    playing: ''             /* path of the file with a live <audio> */
  };

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) { raw = null; }
    if (!raw) { state = blankState(); return; }
    var parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { parsed = null; }
    /* Unreadable storage is not an empty catalog. Starting blank would render
       an inviting first-run screen over the top of data that is still sitting
       in localStorage, and the first save would overwrite it for real. */
    if (!parsed || typeof parsed !== 'object') {
      state = blankState();
      loadFailed = true;
      return;
    }
    state = migrate(parsed);
  }

  var loadFailed = false;

  /* Everything that comes back from storage or a backup file goes through
     here. It is the only place that trusts nothing: shapes, types, ids and
     cross-references are all rebuilt rather than assumed. */
  function migrate(s) {
    var out = blankState();
    if (!s || typeof s !== 'object') return out;

    out.artist = typeof s.artist === 'string' ? s.artist.slice(0, 120) : '';

    var seen = {};
    var remap = {};

    /* A backup can carry ids that are unsafe in an HTML attribute, or two
       records claiming the same id. Both get a fresh one, and the remap is
       replayed over every reference below so nothing is orphaned. */
    var fixId = function (raw) {
      var id = (typeof raw === 'string' && SAFE_ID.test(raw) && !seen[raw]) ? raw : uid();
      if (typeof raw === 'string' && raw !== id) remap[raw] = id;
      seen[id] = 1;
      return id;
    };

    var arr = function (v) { return Object.prototype.toString.call(v) === '[object Array]' ? v : []; };
    var str = function (v, max) { return typeof v === 'string' ? v.slice(0, max || 500) : ''; };
    var date = function (v) { return isYMD(v) ? v : ''; };

    arr(s.songs).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.songs.push({
        id: fixId(x.id),
        title: str(x.title, 200),
        status: STATUS_IX[x.status] === undefined ? 'idea' : x.status,
        bpm: str(x.bpm, 12),
        key: str(x.key, 24),
        collab: str(x.collab, 300),
        notes: str(x.notes, 4000),
        lyrics: str(x.lyrics, 20000),
        releaseId: str(x.releaseId, 64),
        created: date(x.created) || todayISO()
      });
    });

    arr(s.releases).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.releases.push({
        id: fixId(x.id),
        title: str(x.title, 200),
        type: RELEASE_TYPES.indexOf(x.type) >= 0 ? x.type : 'Single',
        target: date(x.target),
        budget: num(x.budget),
        notes: str(x.notes, 4000),
        done: !!x.done,
        created: date(x.created) || todayISO()
      });
    });

    arr(s.tasks).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.tasks.push({
        id: fixId(x.id),
        title: str(x.title, 300),
        done: !!x.done,
        due: date(x.due),
        songId: str(x.songId, 64),
        releaseId: str(x.releaseId, 64),
        created: date(x.created) || todayISO(),
        doneAt: date(x.doneAt)
      });
    });

    arr(s.expenses).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.expenses.push({
        id: fixId(x.id),
        date: date(x.date) || todayISO(),
        amount: num(x.amount),
        cat: EXPENSE_CATS.indexOf(x.cat) >= 0 ? x.cat : 'Other',
        payee: str(x.payee, 200),
        note: str(x.note, 500),
        songId: str(x.songId, 64),
        releaseId: str(x.releaseId, 64)
      });
    });

    arr(s.income).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.income.push({
        id: fixId(x.id),
        date: date(x.date) || todayISO(),
        amount: num(x.amount),
        cat: INCOME_CATS.indexOf(x.cat) >= 0 ? x.cat : 'Other',
        source: str(x.source, 200),
        note: str(x.note, 500),
        releaseId: str(x.releaseId, 64)
      });
    });

    if (s.fileLinks && typeof s.fileLinks === 'object') {
      Object.keys(s.fileLinks).slice(0, 20000).forEach(function (path) {
        var v = s.fileLinks[path];
        if (typeof path !== 'string' || !path) return;
        if (typeof v !== 'string') return;
        out.fileLinks[path.slice(0, 1000)] = v.slice(0, 64);
      });
    }

    /* Replay the id remap across every reference, then drop any pointer that
       still names a record this file did not contain. */
    var live = {};
    out.songs.forEach(function (x) { live[x.id] = 'song'; });
    out.releases.forEach(function (x) { live[x.id] = 'release'; });

    var fix = function (obj, field, want) {
      var v = obj[field];
      if (!v) { obj[field] = ''; return; }
      if (remap[v]) v = remap[v];
      obj[field] = live[v] === want ? v : '';
    };

    out.songs.forEach(function (x) { fix(x, 'releaseId', 'release'); });
    out.tasks.forEach(function (x) { fix(x, 'songId', 'song'); fix(x, 'releaseId', 'release'); });
    out.expenses.forEach(function (x) { fix(x, 'songId', 'song'); fix(x, 'releaseId', 'release'); });
    out.income.forEach(function (x) { fix(x, 'releaseId', 'release'); });

    Object.keys(out.fileLinks).forEach(function (p) {
      var v = out.fileLinks[p];
      if (v === '') return;                       /* deliberate "nobody" */
      if (remap[v]) v = remap[v];
      if (live[v] === 'song') out.fileLinks[p] = v;
      else delete out.fileLinks[p];
    });

    return out;
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) {
      /* Quota, or a browser in private mode that refuses to persist. Saying
         nothing would let someone type an afternoon of work into a page that
         is dropping every keystroke on reload. */
      toast('Could not save — this browser is refusing to store data.');
    }
  }

  function commit() { save(); render(); }

  /* ---------- undo ---------- */

  /* Deletes are one click and a catalog is the kind of thing you rebuild from
     memory badly. Every destructive action parks a closure that puts the
     record back where it was, index and all. */
  function stashUndo(label, fn) {
    ui.undos.push({ label: label, fn: fn });
    if (ui.undos.length > 12) ui.undos.shift();
  }

  function undoBanner() {
    if (!ui.undos.length) return '';
    var last = ui.undos[ui.undos.length - 1];
    return '<div class="banner">' +
      '<span>' + esc(last.label) + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-sm" data-act="undo">Undo</button>' +
      '<button class="btn btn-sm" data-act="dismiss-undo">Dismiss</button>' +
      '</div>';
  }

  /* ---------- lookups ---------- */

  function songById(id) {
    for (var i = 0; i < state.songs.length; i++) if (state.songs[i].id === id) return state.songs[i];
    return null;
  }

  function releaseById(id) {
    for (var i = 0; i < state.releases.length; i++) if (state.releases[i].id === id) return state.releases[i];
    return null;
  }

  function songTitle(id) {
    var s = songById(id);
    return s ? (s.title || 'Untitled') : '';
  }

  function releaseTitle(id) {
    var r = releaseById(id);
    return r ? (r.title || 'Untitled') : '';
  }

  function songsIn(releaseId) {
    return state.songs.filter(function (s) { return s.releaseId === releaseId; });
  }

  function tasksFor(kind, id) {
    return state.tasks.filter(function (t) { return t[kind] === id; });
  }

  function openTasks() {
    return state.tasks.filter(function (t) { return !t.done; });
  }

  function overdueTasks() {
    return openTasks().filter(function (t) {
      var d = daysUntil(t.due);
      return d !== null && d < 0;
    });
  }

  /* ---------- money ---------- */

  function spentOnRelease(id) {
    return sum(state.expenses.filter(function (e) { return e.releaseId === id; }), function (e) { return e.amount; });
  }

  function earnedOnRelease(id) {
    return sum(state.income.filter(function (e) { return e.releaseId === id; }), function (e) { return e.amount; });
  }

  function spentOnSong(id) {
    return sum(state.expenses.filter(function (e) { return e.songId === id; }), function (e) { return e.amount; });
  }

  function totalSpent() { return sum(state.expenses, function (e) { return e.amount; }); }
  function totalEarned() { return sum(state.income, function (e) { return e.amount; }); }
  function netTotal() { return totalEarned() - totalSpent(); }

  function budgetTotal() { return sum(state.releases, function (r) { return r.budget; }); }

  function spentThisMonth() {
    var ym = monthOf(todayISO());
    return sum(state.expenses.filter(function (e) { return monthOf(e.date) === ym; }), function (e) { return e.amount; });
  }

  /* Money with no release attached. It is the difference between "this project
     cost more than I budgeted" and "I have been bleeding money nowhere near a
     project", and only one of those shows up in a per-release table.

     Both directions matter: a live fee and a merch run are real income that
     belong to no release, and dropping them would leave the table's total
     disagreeing with the Net tile a few inches above it. */
  function unassignedSpend() {
    return sum(state.expenses.filter(function (e) { return !e.releaseId; }), function (e) { return e.amount; });
  }

  function unassignedIncome() {
    return sum(state.income.filter(function (e) { return !e.releaseId; }), function (e) { return e.amount; });
  }

  function byCategory(rows, field) {
    var map = {};
    rows.forEach(function (r) {
      var k = r[field] || 'Other';
      map[k] = (map[k] || 0) + num(r.amount);
    });
    return Object.keys(map).map(function (k) {
      return { label: k, value: map[k] };
    }).sort(function (a, b) { return b.value - a.value; });
  }

  /* ---------- the vault ----------

     "Vault" is the folder on your disk where the music actually lives. Remix
     asks for it once, remembers the handle, and from then on reads it in
     place. Three things it deliberately never does: ask for write access,
     copy audio into browser storage, or touch the network. The permission it
     requests is `read`, so even a bug in this file cannot rename your stems.

     This is the one corner of the app written with async/await. Directory
     enumeration is an async iterator with no callback form, so there is no
     ES5 way to express it — and the API is Chromium-only anyway, which is a
     far tighter constraint than the syntax. */

  var vault = {
    supported: false,
    secure: false,
    handle: null,
    name: '',
    files: [],
    perm: 'unknown',    /* granted | prompt | denied | unknown */
    scanning: false,
    scanned: false,
    counted: 0,
    truncated: false,
    error: ''
  };

  var MAX_FILES = 6000;
  var MAX_DEPTH = 8;

  var AUDIO_EXT = ['wav', 'mp3', 'aif', 'aiff', 'flac', 'm4a', 'ogg', 'opus', 'aac', 'wma', 'caf'];
  var ART_EXT   = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'tif', 'tiff'];
  var DOC_EXT   = ['txt', 'md', 'rtf', 'pdf', 'doc', 'docx', 'csv'];

  /* Folders a DAW owns. Walking into a Logic project means thousands of files
     nobody wants listed, and on some systems the bundle is a directory that
     looks exactly like a normal one. */
  var SKIP_DIRS = ['node_modules', 'freeze files', 'bounces cache', 'audio files.bak',
                   'undo data', 'project file backups', '.git', '$recycle.bin'];
  var SKIP_EXT  = ['logicx', 'band', 'als', 'flp', 'ptx', 'cpr', 'rpp', 'song', 'omg', 'ptf', 'aup3'];

  var extOf = function (name) {
    var i = name.lastIndexOf('.');
    return i < 0 ? '' : name.slice(i + 1).toLowerCase();
  };

  var isAudio = function (ext) { return AUDIO_EXT.indexOf(ext) >= 0; };

  /* The badge on a file row. Order matters: "final master mix" is a master,
     not a mix, so the strongest claim is tested first. */
  function kindOf(path, ext) {
    var w = ' ' + words(path) + ' ';
    if (ART_EXT.indexOf(ext) >= 0) return 'art';
    if (DOC_EXT.indexOf(ext) >= 0) return 'doc';
    if (!isAudio(ext)) return 'other';
    if (/(^| )(master|mastered|final)( |$)/.test(w)) return 'master';
    if (/(^| )(stem|stems|multitrack|tracks)( |$)/.test(w)) return 'stem';
    if (/(^| )(mix|mixdown|rough|bounce)( |$)/.test(w)) return 'mix';
    if (/(^| )(demo|idea|sketch|voice memo|memo|scratch)( |$)/.test(w)) return 'demo';
    if (/(^| )(inst|instrumental|beat|acapella|acappella)( |$)/.test(w)) return 'stem';
    return 'audio';
  }

  /* --- IndexedDB, only ever holding the directory handle ---
     localStorage cannot store one: a handle is a live object, and only
     structured clone (which IndexedDB uses) preserves it across a reload. */

  function idb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbSet(key, val) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function idbGet(key) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readonly');
        var r = tx.objectStore(IDB_STORE).get(key);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function idbDel(key) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  /* --- walking the folder --- */

  async function walk(dir, prefix, depth, out) {
    if (depth > MAX_DEPTH) return;
    for await (var entry of dir.values()) {
      if (out.length >= MAX_FILES) { vault.truncated = true; return; }
      var name = entry.name;
      if (name.charAt(0) === '.') continue;
      var path = prefix ? prefix + '/' + name : name;

      if (entry.kind === 'directory') {
        if (SKIP_DIRS.indexOf(name.toLowerCase()) >= 0) continue;
        if (SKIP_EXT.indexOf(extOf(name)) >= 0) continue;
        try { await walk(entry, path, depth + 1, out); } catch (e) { /* unreadable subfolder, keep going */ }
        continue;
      }

      var ext = extOf(name);
      /* Everything the app can show is audio, art or a lyric sheet. Listing a
         folder's worth of .asd peak files helps nobody. */
      if (!isAudio(ext) && ART_EXT.indexOf(ext) < 0 && DOC_EXT.indexOf(ext) < 0) continue;

      var size = 0, mtime = 0;
      try {
        var f = await entry.getFile();
        size = f.size;
        mtime = f.lastModified;
      } catch (e) { /* locked by a DAW, list it anyway */ }

      out.push({
        path: path,
        name: name,
        ext: ext,
        kind: kindOf(path, ext),
        audio: isAudio(ext),
        size: size,
        mtime: mtime,
        sq: squash(path)
      });
      vault.counted = out.length;
    }
  }

  async function scanVault(quiet) {
    if (!vault.handle || vault.scanning) return;
    vault.scanning = true;
    vault.truncated = false;
    vault.error = '';
    vault.counted = 0;
    if (!quiet) render();

    var out = [];
    try {
      await walk(vault.handle, '', 0, out);
      out.sort(function (a, b) { return a.path.localeCompare(b.path); });
      vault.files = out;
      vault.scanned = true;
      matchSig = '';                 /* titles may not have changed, but files did */
      if (!quiet) {
        toast('Read ' + plural(out.length, 'file', 'files') + ' — nothing was modified.' +
              (vault.truncated ? ' Stopped at ' + MAX_FILES + '.' : ''));
      }
    } catch (e) {
      vault.error = String(e && e.message ? e.message : e);
      vault.scanned = false;
    }
    vault.scanning = false;
    render();
  }

  async function linkVault() {
    if (!vault.supported) return;
    var handle;
    try {
      /* `read` is the whole security story: the browser will not hand this
         app write access later without another explicit prompt, and it never
         asks for one. */
      handle = await window.showDirectoryPicker({ id: 'remix-music', mode: 'read' });
    } catch (e) {
      return;   /* the picker was dismissed — not an error worth a toast */
    }
    vault.handle = handle;
    vault.name = handle.name;
    vault.perm = 'granted';
    try { await idbSet(ROOT_KEY, handle); } catch (e) { /* handle just will not survive reload */ }
    await scanVault(false);
  }

  async function reconnectVault() {
    if (!vault.handle) return;
    try {
      var p = await vault.handle.requestPermission({ mode: 'read' });
      vault.perm = p;
      if (p === 'granted') await scanVault(false);
      else render();
    } catch (e) {
      vault.error = String(e && e.message ? e.message : e);
      render();
    }
  }

  async function forgetVault() {
    vault.handle = null;
    vault.name = '';
    vault.files = [];
    vault.scanned = false;
    vault.perm = 'unknown';
    try { await idbDel(ROOT_KEY); } catch (e) { /* nothing to forget */ }
    matchSig = '';
    render();
    toast('Folder unlinked. Not one file was touched.');
  }

  async function initVault() {
    vault.secure = !!window.isSecureContext;
    vault.supported = vault.secure && typeof window.showDirectoryPicker === 'function';
    if (!vault.supported) return;

    var handle = null;
    try { handle = await idbGet(ROOT_KEY); } catch (e) { handle = null; }
    if (!handle) return;

    vault.handle = handle;
    vault.name = handle.name || 'your folder';
    try {
      /* query, not request: a permission prompt on page load with no click
         behind it is exactly what browsers block, and rightly. */
      vault.perm = await handle.queryPermission({ mode: 'read' });
    } catch (e) {
      vault.perm = 'prompt';
    }
    if (vault.perm === 'granted') await scanVault(true);
    else render();
  }

  /* --- matching files to songs --- */

  var matchMap = {};
  var matchSig = '';

  function songSig() {
    var parts = [];
    for (var i = 0; i < state.songs.length; i++) parts.push(state.songs[i].id + ':' + state.songs[i].title);
    return parts.join('|') + '#' + vault.files.length;
  }

  /* Longest title first, so "Blue Hour (Reprise)" claims its own file before
     "Blue Hour" can. Titles under four characters are matched on whole words
     only — otherwise a song called "Up" swallows every file with "up" buried
     inside it, which is most of them. */
  function ensureMatch() {
    var sig = songSig();
    if (sig === matchSig) return;
    matchSig = sig;
    matchMap = {};

    var keys = state.songs.map(function (s) {
      return { id: s.id, sq: squash(s.title), w: words(s.title) };
    }).filter(function (k) { return k.sq.length > 0; })
      .sort(function (a, b) { return b.sq.length - a.sq.length; });

    for (var i = 0; i < vault.files.length; i++) {
      var f = vault.files[i];
      var wp = ' ' + words(f.path) + ' ';
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var hit = k.sq.length >= 4
          ? f.sq.indexOf(k.sq) >= 0
          : wp.indexOf(' ' + k.w + ' ') >= 0;
        if (hit) { matchMap[f.path] = k.id; break; }
      }
    }
  }

  function songForFile(f) {
    var manual = state.fileLinks[f.path];
    if (manual !== undefined) return manual;      /* '' means deliberately none */
    ensureMatch();
    return matchMap[f.path] || '';
  }

  function filesForSong(songId) {
    if (!vault.files.length) return [];
    ensureMatch();
    return vault.files.filter(function (f) { return songForFile(f) === songId; });
  }

  function unmatchedFiles() {
    if (!vault.files.length) return [];
    ensureMatch();
    return vault.files.filter(function (f) { return !songForFile(f); });
  }

  /* --- playback ---
     One <audio> at a time, injected straight into the row. Rendering an
     element per file would have the browser open every take in the folder
     just to draw a list, and the object URL is revoked on the way out so a
     long session does not pin a gigabyte of decoded audio in memory. */

  var playingURL = '';

  async function fileAt(path) {
    var parts = path.split('/');
    var dir = vault.handle;
    for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
    var fh = await dir.getFileHandle(parts[parts.length - 1]);
    return await fh.getFile();
  }

  async function playFile(path) {
    var slot = document.querySelector('[data-player="' + CSS.escape(path) + '"]');
    if (!slot) return;
    if (playingURL) { URL.revokeObjectURL(playingURL); playingURL = ''; }
    /* Clear any other open player first — two tracks at once is never what
       anyone meant by clicking play. */
    [].forEach.call(document.querySelectorAll('[data-player]'), function (el) { el.innerHTML = ''; });
    try {
      var f = await fileAt(path);
      playingURL = URL.createObjectURL(f);
      ui.playing = path;
      slot.innerHTML = '<audio class="player" controls autoplay src="' + esc(playingURL) + '"></audio>';
    } catch (e) {
      slot.innerHTML = '<div class="hint">Could not open that file — it may have been moved or renamed. Rescan the folder.</div>';
    }
  }

  /* ---------- components ---------- */

  function head(title, right) {
    return '<div class="view-head"><h1>' + esc(title) + '</h1>' + (right || '') + '</div>';
  }

  function tile(label, value, note, cls) {
    return '<div class="tile"><div class="tile-label">' + esc(label) + '</div>' +
      '<div class="tile-value ' + (cls || '') + '">' + value + '</div>' +
      (note ? '<div class="tile-note">' + note + '</div>' : '') + '</div>';
  }

  function statusPill(id) {
    return '<span class="status st-' + esc(id) + '">' + esc(statusLabel(id)) + '</span>';
  }

  /* Spend can pass a budget, so the fill is clamped to the track and the
     overage is said in words. A bar drawn past its own end just looks broken. */
  function meter(spent, budget) {
    if (!budget) return '';
    var pct = Math.min(spent / budget, 1) * 100;
    var over = spent > budget;
    var colour = over ? 'var(--critical)' : (spent / budget > 0.85 ? 'var(--warning)' : 'var(--series-4)');
    return '<div class="meter' + (over ? ' meter-over' : '') + '">' +
      '<div class="meter-fill" style="width:' + pct.toFixed(1) + '%;background:' + colour + '"></div></div>';
  }

  function selectOf(list, selected, kind, id, field, blank) {
    var h = '<select class="inp" data-kind="' + kind + '" data-id="' + esc(id) + '" data-field="' + field + '">';
    if (blank) h += '<option value=""' + (!selected ? ' selected' : '') + '>' + esc(blank) + '</option>';
    list.forEach(function (o) {
      var val = typeof o === 'string' ? o : o.id;
      var lab = typeof o === 'string' ? o : o.label;
      h += '<option value="' + esc(val) + '"' + (val === selected ? ' selected' : '') + '>' + esc(lab) + '</option>';
    });
    return h + '</select>';
  }

  /* These three build the dropdowns in entry rows, so they carry `inp-fit`.
     Inline table and detail-panel dropdowns go through selectOf, which stays
     full width on purpose. */
  function releaseOptions(selected, elId) {
    var h = '<select class="inp inp-fit" id="' + elId + '"><option value="">No release</option>';
    state.releases.forEach(function (r) {
      h += '<option value="' + esc(r.id) + '"' + (r.id === selected ? ' selected' : '') + '>' +
        esc(r.title || 'Untitled') + '</option>';
    });
    return h + '</select>';
  }

  function songOptions(selected, elId) {
    var h = '<select class="inp inp-fit" id="' + elId + '"><option value="">No song</option>';
    state.songs.forEach(function (s) {
      h += '<option value="' + esc(s.id) + '"' + (s.id === selected ? ' selected' : '') + '>' +
        esc(s.title || 'Untitled') + '</option>';
    });
    return h + '</select>';
  }

  function plainOptions(list, selected, elId) {
    var h = '<select class="inp inp-fit" id="' + elId + '">';
    list.forEach(function (o) {
      h += '<option value="' + esc(o) + '"' + (o === selected ? ' selected' : '') + '>' + esc(o) + '</option>';
    });
    return h + '</select>';
  }

  /* A donut, drawn as one stroked circle per slice. Percentages under three
     points get folded into "Everything else" — a one-degree wedge is a colour
     nobody can find in the legend. */
  function donut(rows, centreValue, centreLabel) {
    var total = sum(rows, function (r) { return r.value; });
    if (!total) return '';

    var big = rows.filter(function (r) { return r.value / total >= 0.03; });
    var restVal = total - sum(big, function (r) { return r.value; });
    var slices = big.slice(0, 8);
    if (restVal > 0) slices.push({ label: 'Everything else', value: restVal });

    var R = 54, C = 2 * Math.PI * R, off = 0;
    var arcs = '', legend = '';

    slices.forEach(function (r, i) {
      var len = (r.value / total) * C;
      var col = seriesFor(i);
      arcs += '<circle cx="70" cy="70" r="' + R + '" fill="none" stroke="' + col + '" stroke-width="26" ' +
        'stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" ' +
        'stroke-dashoffset="' + (-off).toFixed(2) + '" transform="rotate(-90 70 70)"></circle>';
      off += len;
      legend += '<div class="legend-item"><span class="swatch" style="background:' + col + '"></span>' +
        '<span class="spacer">' + esc(r.label) + '</span><b>' + money0(r.value) + '</b>' +
        '<span class="hint">' + Math.round((r.value / total) * 100) + '%</span></div>';
    });

    return '<div class="donut-wrap"><svg viewBox="0 0 140 140" width="150" height="150" role="img" ' +
      'aria-label="Spending by category">' + arcs +
      '<text x="70" y="68" text-anchor="middle" class="donut-center-1" fill="var(--ink)">' + esc(centreValue) + '</text>' +
      '<text x="70" y="84" text-anchor="middle" class="donut-center-2">' + esc(centreLabel) + '</text>' +
      '</svg><div class="legend">' + legend + '</div></div>';
  }

  function demoBanner() {
    if (!inDemo()) return '';
    return '<div class="banner banner-demo">' +
      '<b>Sample catalog.</b><span>Nothing here is yours. Your own work is parked and comes back untouched.</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-sm" data-act="exit-demo">Leave the sample</button></div>';
  }

  function loadWarning() {
    if (!loadFailed) return '';
    return '<div class="note note-warn"><b>Saved data could not be read.</b> ' +
      'Rather than overwrite it, Remix started empty and has not saved anything yet. ' +
      'Export a backup from another device before adding work here.</div>';
  }

  /* ---------- studio ---------- */

  function pipelineStrip() {
    var counts = {};
    state.songs.forEach(function (s) { counts[s.status] = (counts[s.status] || 0) + 1; });
    var h = '<div class="pipeline">';
    STATUSES.forEach(function (st, i) {
      var n = counts[st.id] || 0;
      h += '<button class="stage" data-act="filter-stage" data-id="' + st.id + '" ' +
        'aria-pressed="' + (ui.songFilter === st.id ? 'true' : 'false') + '" ' +
        'title="' + esc(st.blurb) + '">' +
        '<div class="stage-n">' + n + '</div>' +
        '<div class="stage-l">' + esc(st.label) + '</div>' +
        '<div class="stage-bar" style="background:' + (n ? seriesFor(i) : 'var(--grid)') + '"></div>' +
        '</button>';
    });
    return h + '</div>';
  }

  function upNext() {
    var open = openTasks();
    /* Dated work first and soonest at the top; undated tasks are a someday
       list and do not belong in a "what do I do now" panel unless nothing
       else is competing for the space. */
    var dated = open.filter(function (t) { return isYMD(t.due); })
      .sort(function (a, b) { return a.due < b.due ? -1 : 1; });
    var rows = dated.slice(0, 7);
    if (!rows.length) rows = open.slice(0, 5);

    if (!rows.length) {
      return '<div class="card"><h2>Up next</h2><div class="empty">' +
        (state.tasks.length ? 'Everything is done. Genuinely nothing is due.' : 'No tasks yet.') +
        '</div></div>';
    }

    var h = '<div class="card"><h2>Up next</h2>';
    rows.forEach(function (t) { h += taskRow(t); });
    var more = open.length - rows.length;
    if (more > 0) h += '<div class="hint" style="margin-top:10px">' + plural(more, 'more open task', 'more open tasks') + '.</div>';
    return h + '</div>';
  }

  function latestFiles() {
    if (!vault.files.length) return '';
    var recent = vault.files.filter(function (f) { return f.audio && f.mtime; })
      .sort(function (a, b) { return b.mtime - a.mtime; }).slice(0, 5);
    if (!recent.length) return '';

    var h = '<div class="card"><h2>Latest in the vault</h2>';
    recent.forEach(function (f) { h += fileRow(f, true); });
    return h + '</div>';
  }

  function viewStudio() {
    var flight = state.songs.filter(inFlight);
    var open = openTasks();
    var over = overdueTasks();
    var net = netTotal();
    var who = state.artist ? esc(state.artist) : 'Studio';

    var h = head(who, '<span class="hint">' + esc(dateLong(todayISO())) + '</span>');

    if (!state.songs.length && !state.tasks.length && !state.releases.length && !inDemo()) {
      return h + firstRun();
    }

    h += '<div class="grid grid-4" style="margin-bottom:16px">' +
      tile('In flight', String(flight.length),
        flight.length ? esc(flight.slice(0, 2).map(function (s) { return s.title || 'Untitled'; }).join(', ')) +
          (flight.length > 2 ? ' +' + (flight.length - 2) : '') : 'nothing on the bench') +
      tile('Open tasks', String(open.length),
        over.length ? '<span class="neg">' + plural(over.length, 'is late', 'are late') + '</span>' : 'nothing late') +
      tile('Spent', money0(totalSpent()), esc(money0(spentThisMonth())) + ' this month') +
      tile('Net', money0(net), net >= 0 ? 'in the black' : 'in the red', net >= 0 ? 'pos' : 'neg') +
      '</div>';

    h += '<div class="card"><h2>The pipeline</h2>' + pipelineStrip() +
      '<div class="hint" style="margin-top:10px">Click a stage to see just those songs.</div></div>';

    h += upNext();

    var soon = state.releases.filter(function (r) {
      var d = daysUntil(r.target);
      return !r.done && d !== null && d >= -30;
    }).sort(function (a, b) { return a.target < b.target ? -1 : 1; }).slice(0, 3);

    if (soon.length) {
      h += '<div class="card"><h2>On the calendar</h2>';
      soon.forEach(function (r) {
        var spent = spentOnRelease(r.id);
        var d = daysUntil(r.target);
        var when = d < 0 ? (-d) + ' days ago' : (d === 0 ? 'today' : 'in ' + plural(d, 'day', 'days'));
        h += '<div style="padding:9px 0;border-bottom:1px solid var(--grid)">' +
          '<div class="row"><b>' + esc(r.title || 'Untitled') + '</b>' +
          '<span class="pill">' + esc(r.type) + '</span>' +
          '<span class="spacer"></span>' +
          '<span class="hint">' + esc(when) + '</span></div>' +
          (r.budget ? '<div class="row" style="margin-top:4px"><span class="hint">' +
            money(spent) + ' of ' + money(r.budget) + '</span></div>' + meter(spent, r.budget) : '') +
          '</div>';
      });
      h += '</div>';
    }

    h += latestFiles();
    return h;
  }

  function firstRun() {
    return '<div class="card invite">' +
      '<h2>Nothing in here but you</h2>' +
      '<p class="sub">Remix keeps a catalog the way a working artist actually holds one: songs moving through stages, ' +
      'money going out before it comes in, and a folder full of takes with names like <span class="mono">final_v3_REAL.wav</span>. ' +
      'It all stays on this machine.</p>' +
      '<div class="row">' +
      '<button class="btn btn-primary" data-view="songs">Add your first song</button>' +
      '<button class="btn" data-view="settings">Link your music folder</button>' +
      '<button class="btn" data-act="enter-demo">Show me a sample catalog</button>' +
      '</div></div>';
  }

  /* ---------- rows ---------- */

  function taskRow(t, hideContext) {
    var due = dueLabel(t.due);
    var meta = [];
    if (due && !t.done) meta.push('<span class="' + due.cls + '">' + esc(due.text) + '</span>');
    else if (t.due) meta.push('<span>' + esc(dateLabel(t.due)) + '</span>');
    if (!hideContext && t.songId) meta.push('<span>' + esc(songTitle(t.songId)) + '</span>');
    if (!hideContext && t.releaseId) meta.push('<span>' + esc(releaseTitle(t.releaseId)) + '</span>');

    return '<div class="task' + (t.done ? ' done' : '') + '">' +
      '<input type="checkbox" class="task-check" data-act="toggle-task" data-id="' + esc(t.id) + '"' +
      (t.done ? ' checked' : '') + ' aria-label="Mark done">' +
      '<div class="task-body">' +
      '<div class="task-title">' + esc(t.title) + '</div>' +
      (meta.length ? '<div class="task-meta">' + meta.join('<span>·</span>') + '</div>' : '') +
      '</div>' +
      '<button class="btn-icon" data-act="del-task" data-id="' + esc(t.id) + '" ' +
      'title="Delete task" aria-label="Delete task">&#10005;</button>' +
      '</div>';
  }

  var PLAY_ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">' +
    '<path d="M8 5v14l11-7z"/></svg>';

  function fileRow(f, showSong) {
    var sid = showSong ? songForFile(f) : '';
    return '<div class="file">' +
      '<span class="kind kind-' + esc(f.kind) + '">' + esc(f.kind) + '</span>' +
      '<div class="song-grow">' +
      '<div class="file-name">' + esc(f.name) + '</div>' +
      '<div class="file-path">' + esc(f.path) + (sid ? ' · ' + esc(songTitle(sid)) : '') + '</div>' +
      '<div data-player="' + esc(f.path) + '"></div>' +
      '</div>' +
      '<span class="file-size">' + esc(fmtSize(f.size)) + '</span>' +
      (f.audio ? '<button class="btn btn-sm" data-act="play" data-path="' + esc(f.path) + '" ' +
        'title="Play">' + PLAY_ICON + '</button>' : '') +
      '</div>';
  }

  /* ---------- songs ---------- */

  function songFilterBar() {
    var h = '<div class="row" style="margin-bottom:14px">' +
      '<button class="chip" data-act="filter-stage" data-id="all" aria-pressed="' +
      (ui.songFilter === 'all' ? 'true' : 'false') + '">All ' + state.songs.length + '</button>';
    STATUSES.forEach(function (st) {
      var n = state.songs.filter(function (s) { return s.status === st.id; }).length;
      if (!n && ui.songFilter !== st.id) return;
      h += '<button class="chip" data-act="filter-stage" data-id="' + st.id + '" aria-pressed="' +
        (ui.songFilter === st.id ? 'true' : 'false') + '">' + esc(st.label) + ' ' + n + '</button>';
    });
    h += '<span class="spacer"></span>' +
      '<input class="inp bordered" id="song-q" placeholder="Search titles…" style="max-width:200px" ' +
      'value="' + esc(ui.songQuery) + '">';
    return h + '</div>';
  }

  function songDetail(s) {
    var files = filesForSong(s.id);
    var tasks = tasksFor('songId', s.id);
    var openN = tasks.filter(function (t) { return !t.done; }).length;
    var spend = spentOnSong(s.id);

    var h = '<div class="song-body">';

    h += '<div class="grid grid-2" style="margin-top:12px">';
    h += '<div>' +
      '<label class="field"><span>Stage</span>' + selectOf(STATUSES, s.status, 'song', s.id, 'status') + '</label>' +
      '<label class="field"><span>Part of</span>' +
      selectOf(state.releases.map(function (r) { return { id: r.id, label: r.title || 'Untitled' }; }),
        s.releaseId, 'song', s.id, 'releaseId', 'No release') + '</label>' +
      '<div class="row">' +
      '<label class="field" style="flex:1"><span>BPM</span>' +
      '<input class="inp" data-kind="song" data-id="' + esc(s.id) + '" data-field="bpm" value="' + esc(s.bpm) + '" placeholder="—"></label>' +
      '<label class="field" style="flex:1"><span>Key</span>' +
      '<input class="inp" data-kind="song" data-id="' + esc(s.id) + '" data-field="key" value="' + esc(s.key) + '" placeholder="—"></label>' +
      '</div>' +
      '<label class="field"><span>Who is on it</span>' +
      '<input class="inp" data-kind="song" data-id="' + esc(s.id) + '" data-field="collab" value="' + esc(s.collab) + '" placeholder="features, producer, engineer"></label>' +
      '</div>';

    h += '<div>' +
      '<label class="field"><span>Notes</span>' +
      '<textarea class="inp" data-kind="song" data-id="' + esc(s.id) + '" data-field="notes" ' +
      'placeholder="what it needs, what is wrong with it, who owes you a verse">' + esc(s.notes) + '</textarea></label>' +
      '<label class="field"><span>Lyrics</span>' +
      '<textarea class="inp" data-kind="song" data-id="' + esc(s.id) + '" data-field="lyrics" ' +
      'style="min-height:120px" placeholder="">' + esc(s.lyrics) + '</textarea></label>' +
      '</div>';
    h += '</div>';

    /* --- tasks on this song --- */
    h += '<div class="subhead">Tasks' + (openN ? ' — ' + openN + ' open' : '') + '</div>';
    if (tasks.length) tasks.forEach(function (t) { h += taskRow(t, true); });
    h += '<div class="row" style="margin-top:8px">' +
      '<input class="inp bordered" data-songtask="' + esc(s.id) + '" placeholder="Add a task for this song…" style="flex:1">' +
      '<button class="btn btn-sm" data-act="add-song-task" data-id="' + esc(s.id) + '">Add</button></div>';

    /* --- files --- */
    h += '<div class="subhead">Files' + (files.length ? ' — ' + files.length : '') + '</div>';
    if (!vault.handle) {
      h += '<div class="hint">No folder linked yet. <button class="btn btn-sm" data-view="settings">Link one</button></div>';
    } else if (!files.length) {
      h += '<div class="hint">Nothing in the vault matches this title. Remix matches on the title, so a file ' +
        'named after this song — anywhere in the folder — will show up here.</div>';
    } else {
      files.forEach(function (f) { h += fileRow(f); });
    }

    /* --- money --- */
    if (spend) {
      h += '<div class="subhead">Money</div>' +
        '<div class="hint">' + money(spend) + ' logged against this song.</div>';
    }

    h += '<div class="row row-end" style="margin-top:18px">' +
      '<button class="btn btn-sm btn-danger" data-act="del-song" data-id="' + esc(s.id) + '">Delete song</button></div>';

    return h + '</div>';
  }

  function viewSongs() {
    var h = head('Songs', '<span class="hint">' + plural(state.songs.length, 'song', 'songs') + '</span>');

    h += '<div class="card"><div class="row">' +
      '<input class="inp bordered" id="new-song" placeholder="Song title…" style="flex:1;min-width:180px">' +
      plainOptions(STATUSES.map(function (s) { return s.label; }), 'Idea', 'new-song-status') +
      '<button class="btn btn-primary" data-act="add-song">Add song</button>' +
      '</div><div class="hint" style="margin-top:8px">Enter adds it. Everything else is editable once it exists.</div></div>';

    if (!state.songs.length) {
      return h + '<div class="card"><div class="empty">No songs yet. Even a title and a voice memo counts — ' +
        'the stage is there so you can be honest about how far along it really is.</div></div>';
    }

    h += songFilterBar();

    var q = squash(ui.songQuery);
    var list = state.songs.filter(function (s) {
      if (ui.songFilter !== 'all' && s.status !== ui.songFilter) return false;
      if (q && squash(s.title).indexOf(q) < 0) return false;
      return true;
    });

    /* Furthest along last, so the list reads like the pipeline does. Within a
       stage, newest first — that is the one you were just working on. */
    list.sort(function (a, b) {
      var d = STATUS_IX[a.status] - STATUS_IX[b.status];
      return d !== 0 ? d : (a.created < b.created ? 1 : -1);
    });

    if (!list.length) {
      h += '<div class="card"><div class="empty">No songs match that.</div></div>';
      return h;
    }

    list.forEach(function (s) {
      var open = !!ui.openSongs[s.id];
      var files = vault.files.length ? filesForSong(s.id).length : 0;
      var openN = tasksFor('songId', s.id).filter(function (t) { return !t.done; }).length;

      var bits = [];
      if (s.releaseId) bits.push(esc(releaseTitle(s.releaseId)));
      if (s.bpm) bits.push(esc(s.bpm) + ' bpm');
      if (s.key) bits.push(esc(s.key));
      if (files) bits.push(plural(files, 'file', 'files'));
      if (openN) bits.push(plural(openN, 'task', 'tasks'));

      h += '<div class="song' + (open ? ' open' : '') + '">' +
        '<button class="song-head" data-act="toggle-song" data-id="' + esc(s.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="caret">&#9654;</span>' +
        '<span class="song-grow">' +
        '<span class="song-title">' + esc(s.title || 'Untitled') + '</span>' +
        (bits.length ? '<span class="song-meta">' + bits.join('<span>·</span>') + '</span>' : '') +
        '</span>' +
        statusPill(s.status) +
        '</button>' +
        (open ? songDetail(s) : '') +
        '</div>';
    });

    return h;
  }

  /* ---------- tasks ---------- */

  function viewTasks() {
    var open = openTasks();
    var over = overdueTasks();

    var h = head('Tasks', over.length
      ? '<span class="hint neg">' + plural(over.length, 'task is late', 'tasks are late') + '</span>'
      : '<span class="hint">' + plural(open.length, 'open task', 'open tasks') + '</span>');

    h += '<div class="card"><div class="row">' +
      '<input class="inp bordered" id="new-task" placeholder="What needs doing…" style="flex:2;min-width:180px">' +
      '<input class="inp bordered" id="new-task-due" type="date" style="flex:0 0 150px">' +
      songOptions('', 'new-task-song') +
      releaseOptions('', 'new-task-release') +
      '<button class="btn btn-primary" data-act="add-task">Add</button>' +
      '</div></div>';

    h += '<div class="row" style="margin-bottom:14px">' +
      ['open', 'all', 'done'].map(function (f) {
        var label = f === 'open' ? 'Open' : (f === 'all' ? 'Everything' : 'Done');
        return '<button class="chip" data-act="filter-tasks" data-id="' + f + '" aria-pressed="' +
          (ui.taskFilter === f ? 'true' : 'false') + '">' + label + '</button>';
      }).join('') + '</div>';

    var list = state.tasks.filter(function (t) {
      if (ui.taskFilter === 'open') return !t.done;
      if (ui.taskFilter === 'done') return t.done;
      return true;
    });

    if (!list.length) {
      return h + '<div class="card"><div class="empty">' +
        (state.tasks.length ? 'Nothing in this filter.' : 'No tasks yet. Book the studio, chase the feature, pay the engineer.') +
        '</div></div>';
    }

    /* Buckets by urgency rather than a flat date sort: "late" and "this week"
       are different kinds of problem and a single ordered list hides that. */
    var groups = [
      { key: 'late',  title: 'Late',           rows: [] },
      { key: 'today', title: 'Today',          rows: [] },
      { key: 'week',  title: 'Next seven days', rows: [] },
      { key: 'later', title: 'Later',          rows: [] },
      { key: 'someday', title: 'No date',      rows: [] },
      { key: 'done',  title: 'Done',           rows: [] }
    ];
    var by = {};
    groups.forEach(function (g) { by[g.key] = g; });

    list.forEach(function (t) {
      if (t.done) { by.done.rows.push(t); return; }
      var d = daysUntil(t.due);
      if (d === null) by.someday.rows.push(t);
      else if (d < 0) by.late.rows.push(t);
      else if (d === 0) by.today.rows.push(t);
      else if (d <= 7) by.week.rows.push(t);
      else by.later.rows.push(t);
    });

    groups.forEach(function (g) {
      if (!g.rows.length) return;
      g.rows.sort(function (a, b) {
        if (g.key === 'done') return (b.doneAt || '') < (a.doneAt || '') ? -1 : 1;
        if (g.key === 'someday') return a.created < b.created ? 1 : -1;
        return a.due < b.due ? -1 : 1;
      });
      h += '<div class="card taskgroup"><h3>' + esc(g.title) +
        '<span class="hint">' + g.rows.length + '</span></h3>';
      g.rows.slice(0, g.key === 'done' ? 40 : 500).forEach(function (t) { h += taskRow(t); });
      if (g.key === 'done' && g.rows.length > 40) {
        h += '<div class="hint" style="margin-top:8px">Showing the 40 most recent.</div>';
      }
      h += '</div>';
    });

    return h;
  }

  /* ---------- releases ---------- */

  function releaseDetail(r) {
    var songs = songsIn(r.id);
    var spent = spentOnRelease(r.id);
    var earned = earnedOnRelease(r.id);
    var tasks = tasksFor('releaseId', r.id);
    var openN = tasks.filter(function (t) { return !t.done; }).length;

    var h = '<div class="song-body">';

    h += '<div class="grid grid-2" style="margin-top:12px">' +
      '<div>' +
      '<label class="field"><span>Kind</span>' + selectOf(RELEASE_TYPES, r.type, 'release', r.id, 'type') + '</label>' +
      '<label class="field"><span>Target date</span>' +
      '<input class="inp" type="date" data-kind="release" data-id="' + esc(r.id) + '" data-field="target" value="' + esc(r.target) + '"></label>' +
      '<label class="field"><span>Budget</span>' +
      '<input class="inp num" data-kind="release" data-id="' + esc(r.id) + '" data-field="budget" value="' + (r.budget || '') + '" placeholder="0"></label>' +
      '</div>' +
      '<div>' +
      '<label class="field"><span>Notes</span>' +
      '<textarea class="inp" data-kind="release" data-id="' + esc(r.id) + '" data-field="notes" style="min-height:150px" ' +
      'placeholder="distributor, deadlines, who is owed what">' + esc(r.notes) + '</textarea></label>' +
      '</div></div>';

    /* --- the budget --- */
    h += '<div class="subhead">Budget</div>';
    if (r.budget) {
      var left = r.budget - spent;
      h += '<div class="row"><span class="hint">' + money(spent) + ' spent of ' + money(r.budget) + '</span>' +
        '<span class="spacer"></span>' +
        '<b class="' + (left < 0 ? 'neg' : '') + '">' +
        (left < 0 ? money(-left) + ' over' : money(left) + ' left') + '</b></div>' +
        meter(spent, r.budget);
    } else {
      h += '<div class="hint">' + money(spent) + ' spent. Set a budget above to track it against a number.</div>';
    }
    if (earned) {
      h += '<div class="row" style="margin-top:10px"><span class="hint">Earned back</span>' +
        '<span class="spacer"></span><b class="' + (earned - spent >= 0 ? 'pos' : '') + '">' + money(earned) + '</b></div>' +
        '<div class="hint">' + (earned - spent >= 0
          ? 'This one has paid for itself, ' + money(earned - spent) + ' clear.'
          : money(spent - earned) + ' still to make back.') + '</div>';
    }

    /* --- songs on it --- */
    h += '<div class="subhead">Songs' + (songs.length ? ' — ' + songs.length : '') + '</div>';
    if (!songs.length) {
      h += '<div class="hint">Nothing attached yet. Open a song and set "Part of" to this release.</div>';
    } else {
      songs.sort(function (a, b) { return STATUS_IX[a.status] - STATUS_IX[b.status]; });
      songs.forEach(function (s) {
        h += '<div class="file"><div class="song-grow"><div class="file-name">' + esc(s.title || 'Untitled') + '</div></div>' +
          statusPill(s.status) + '</div>';
      });
      var doneN = songs.filter(function (s) { return s.status === 'released' || s.status === 'mastering'; }).length;
      h += '<div class="hint" style="margin-top:8px">' + doneN + ' of ' + songs.length + ' at mastering or beyond.</div>';
    }

    /* --- tasks --- */
    h += '<div class="subhead">Tasks' + (openN ? ' — ' + openN + ' open' : '') + '</div>';
    if (tasks.length) tasks.forEach(function (t) { h += taskRow(t, true); });
    h += '<div class="row" style="margin-top:8px">' +
      '<input class="inp bordered" data-reltask="' + esc(r.id) + '" placeholder="Add a task for this release…" style="flex:1">' +
      '<button class="btn btn-sm" data-act="add-release-task" data-id="' + esc(r.id) + '">Add</button></div>';

    h += '<div class="row row-end" style="margin-top:18px">' +
      '<label class="switch" style="gap:8px;margin-right:auto">' +
      '<input type="checkbox" data-act="toggle-release-done" data-id="' + esc(r.id) + '"' + (r.done ? ' checked' : '') + '>' +
      '<span class="switch-track"></span><span class="hint" style="margin-left:8px">Shipped</span></label>' +
      '<button class="btn btn-sm btn-danger" data-act="del-release" data-id="' + esc(r.id) + '">Delete release</button></div>';

    return h + '</div>';
  }

  function viewReleases() {
    var h = head('Releases', '<span class="hint">' + plural(state.releases.length, 'project', 'projects') + '</span>');

    h += '<div class="card"><div class="row">' +
      '<input class="inp bordered" id="new-release" placeholder="Release title…" style="flex:2;min-width:170px">' +
      plainOptions(RELEASE_TYPES, 'Single', 'new-release-type') +
      '<input class="inp bordered" id="new-release-date" type="date" style="flex:0 0 150px" title="Target date">' +
      '<input class="inp bordered num" id="p-budget" placeholder="Budget" style="flex:0 0 110px">' +
      '<button class="btn btn-primary" data-act="add-release">Add</button>' +
      '</div></div>';

    if (!state.releases.length) {
      return h + '<div class="card"><div class="empty">No releases yet. A release is the thing you budget — ' +
        'a single, an EP, a beat tape. Songs and receipts hang off it.</div></div>';
    }

    var list = state.releases.slice().sort(function (a, b) {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (a.target && b.target) return a.target < b.target ? -1 : 1;
      if (a.target) return -1;
      if (b.target) return 1;
      return a.created < b.created ? 1 : -1;
    });

    list.forEach(function (r) {
      var open = !!ui.openReleases[r.id];
      var spent = spentOnRelease(r.id);
      var songs = songsIn(r.id).length;
      var d = daysUntil(r.target);

      var bits = [esc(r.type)];
      if (songs) bits.push(plural(songs, 'song', 'songs'));
      if (r.target) {
        bits.push(r.done ? esc(dateLabel(r.target))
          : (d < 0 ? '<span class="due-over">' + (-d) + ' days past</span>'
            : (d === 0 ? '<span class="due-today">today</span>' : 'in ' + plural(d, 'day', 'days'))));
      }
      if (r.budget) bits.push(money0(spent) + ' of ' + money0(r.budget));
      else if (spent) bits.push(money0(spent) + ' spent');

      h += '<div class="song' + (open ? ' open' : '') + '">' +
        '<button class="song-head" data-act="toggle-release" data-id="' + esc(r.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
        '<span class="caret">&#9654;</span>' +
        '<span class="song-grow">' +
        '<span class="song-title">' + esc(r.title || 'Untitled') + '</span>' +
        '<span class="song-meta">' + bits.join('<span>·</span>') + '</span>' +
        '</span>' +
        (r.done ? '<span class="pill pill-on">Shipped</span>' : '') +
        '</button>' +
        (open ? releaseDetail(r) : '') +
        '</div>';
    });

    return h;
  }

  /* ---------- money ---------- */

  function viewMoney() {
    var spent = totalSpent(), earned = totalEarned(), net = earned - spent;

    var h = head('Money', '<span class="hint">every dollar, both directions</span>');

    h += '<div class="grid grid-4" style="margin-bottom:16px">' +
      tile('Spent', money0(spent), plural(state.expenses.length, 'receipt', 'receipts')) +
      tile('Earned', money0(earned), plural(state.income.length, 'payment', 'payments')) +
      tile('Net', money0(net), net >= 0 ? 'ahead, all time' : 'in the hole, all time', net >= 0 ? 'pos' : 'neg') +
      tile('Budgeted', money0(budgetTotal()), state.releases.length ? 'across ' + plural(state.releases.length, 'release', 'releases') : 'no releases yet') +
      '</div>';

    /* --- entry --- */
    h += '<div class="grid grid-2">';
    h += '<div class="card"><h2>Money out</h2><div class="row">' +
      '<input class="inp bordered" id="e-payee" placeholder="Paid who…" style="flex:2;min-width:130px">' +
      '<input class="inp bordered num" id="e-amount" placeholder="0.00" style="flex:0 0 100px">' +
      '</div><div class="row" style="margin-top:8px">' +
      '<input class="inp bordered" id="e-date" type="date" value="' + todayISO() + '" style="flex:0 0 145px">' +
      plainOptions(EXPENSE_CATS, 'Studio time', 'e-cat') +
      '</div><div class="row" style="margin-top:8px">' +
      releaseOptions('', 'e-release') + songOptions('', 'e-song') +
      '<button class="btn btn-primary" data-act="add-expense">Log</button>' +
      '</div></div>';

    h += '<div class="card"><h2>Money in</h2><div class="row">' +
      '<input class="inp bordered" id="i-source" placeholder="From where…" style="flex:2;min-width:130px">' +
      '<input class="inp bordered num" id="i-amount" placeholder="0.00" style="flex:0 0 100px">' +
      '</div><div class="row" style="margin-top:8px">' +
      '<input class="inp bordered" id="i-date" type="date" value="' + todayISO() + '" style="flex:0 0 145px">' +
      plainOptions(INCOME_CATS, 'Streaming', 'i-cat') +
      '</div><div class="row" style="margin-top:8px">' +
      releaseOptions('', 'i-release') +
      '<span class="spacer"></span>' +
      '<button class="btn btn-primary" data-act="add-income">Log</button>' +
      '</div></div>';
    h += '</div>';

    if (!state.expenses.length && !state.income.length) {
      return h + '<div class="card"><div class="empty">Nothing logged yet. Studio time, the mix engineer, ' +
        'the artwork, the ads — and on the other side, the payouts.</div></div>';
    }

    /* --- per release --- */
    if (state.releases.length) {
      h += '<div class="section-title">By release</div>' +
        '<div class="card"><div class="table-wrap"><table class="stack"><thead><tr>' +
        '<th>Release</th><th class="num">Budget</th><th class="num">Spent</th>' +
        '<th class="num">Left</th><th class="num">Earned</th><th class="num">Net</th>' +
        '</tr></thead><tbody>';

      var tb = 0, ts = 0, te = 0;
      state.releases.forEach(function (r) {
        var s = spentOnRelease(r.id), e = earnedOnRelease(r.id);
        var left = r.budget ? r.budget - s : 0;
        tb += num(r.budget); ts += s; te += e;
        h += '<tr>' +
          '<td data-label="Release">' + esc(r.title || 'Untitled') + '</td>' +
          '<td class="num" data-label="Budget">' + (r.budget ? money0(r.budget) : '—') + '</td>' +
          '<td class="num" data-label="Spent">' + money0(s) + '</td>' +
          '<td class="num ' + (r.budget && left < 0 ? 'neg' : '') + '" data-label="Left">' +
          (r.budget ? (left < 0 ? '-' + money0(-left) : money0(left)) : '—') + '</td>' +
          '<td class="num" data-label="Earned">' + (e ? money0(e) : '—') + '</td>' +
          '<td class="num ' + (e - s >= 0 ? 'pos' : 'neg') + '" data-label="Net">' +
          (e - s >= 0 ? money0(e - s) : '-' + money0(s - e)) + '</td>' +
          '</tr>';
      });

      var unS = unassignedSpend(), unI = unassignedIncome();
      if (unS || unI) {
        var unNet = unI - unS;
        h += '<tr><td data-label="Release"><i>Not on a release</i></td>' +
          '<td class="num" data-label="Budget">—</td>' +
          '<td class="num" data-label="Spent">' + (unS ? money0(unS) : '—') + '</td>' +
          '<td class="num" data-label="Left">—</td>' +
          '<td class="num" data-label="Earned">' + (unI ? money0(unI) : '—') + '</td>' +
          '<td class="num ' + (unNet >= 0 ? 'pos' : 'neg') + '" data-label="Net">' +
          (unNet >= 0 ? money0(unNet) : '-' + money0(-unNet)) + '</td></tr>';
        ts += unS;
        te += unI;
      }

      h += '</tbody><tfoot><tr><td>All in</td>' +
        '<td class="num">' + money0(tb) + '</td>' +
        '<td class="num">' + money0(ts) + '</td>' +
        '<td class="num">' + (tb ? money0(tb - ts) : '—') + '</td>' +
        '<td class="num">' + money0(te) + '</td>' +
        '<td class="num ' + (te - ts >= 0 ? 'pos' : 'neg') + '">' +
        (te - ts >= 0 ? money0(te - ts) : '-' + money0(ts - te)) + '</td>' +
        '</tr></tfoot></table></div></div>';
    }

    /* --- where it went --- */
    if (state.expenses.length) {
      var cats = byCategory(state.expenses, 'cat');
      h += '<div class="section-title">Where it went</div>' +
        '<div class="card">' + donut(cats, money0(spent), 'spent') + '</div>';
    }

    /* --- ledger --- */
    h += '<div class="section-title">The ledger</div>';

    var rows = state.expenses.map(function (e) { return { r: e, kind: 'exp' }; })
      .concat(state.income.map(function (e) { return { r: e, kind: 'inc' }; }))
      .sort(function (a, b) { return a.r.date < b.r.date ? 1 : (a.r.date > b.r.date ? -1 : 0); });

    h += '<div class="card"><div class="table-wrap"><table class="stack"><thead><tr>' +
      '<th style="width:130px">Date</th><th>Who / what</th><th style="width:150px">Category</th>' +
      '<th style="width:150px">Release</th><th class="num" style="width:110px">Amount</th><th style="width:44px"></th>' +
      '</tr></thead><tbody>';

    rows.slice(0, 300).forEach(function (row) {
      var e = row.r, isExp = row.kind === 'exp';
      h += '<tr>' +
        '<td data-label="Date"><input class="inp" type="date" data-kind="' + row.kind + '" data-id="' + esc(e.id) +
        '" data-field="date" value="' + esc(e.date) + '"></td>' +
        '<td data-label="Who"><input class="inp" data-kind="' + row.kind + '" data-id="' + esc(e.id) +
        '" data-field="' + (isExp ? 'payee' : 'source') + '" value="' + esc(isExp ? e.payee : e.source) + '"></td>' +
        '<td data-label="Category">' + selectOf(isExp ? EXPENSE_CATS : INCOME_CATS, e.cat, row.kind, e.id, 'cat') + '</td>' +
        '<td data-label="Release">' +
        selectOf(state.releases.map(function (r) { return { id: r.id, label: r.title || 'Untitled' }; }),
          e.releaseId, row.kind, e.id, 'releaseId', '—') + '</td>' +
        '<td data-label="Amount"><input class="inp num" data-kind="' + row.kind + '" data-id="' + esc(e.id) +
        '" data-field="amount" value="' + (e.amount || '') + '"></td>' +
        '<td><button class="btn-icon" data-act="del-entry" data-kind="' + row.kind + '" data-id="' + esc(e.id) +
        '" title="Delete" aria-label="Delete">&#10005;</button></td>' +
        '</tr>';
    });

    h += '</tbody></table></div>';
    if (rows.length > 300) h += '<div class="hint" style="margin-top:10px">Showing the 300 most recent of ' + rows.length + '.</div>';
    h += '</div>';

    return h;
  }

  /* ---------- settings ---------- */

  function vaultCard() {
    var h = '<div class="card"><h2>Your music folder</h2>';

    if (!vault.secure) {
      /* The picker is gated on a secure origin, and a double-clicked file://
         page is not one. Saying "unsupported" would be a lie — the browser is
         fine, the address bar is the problem. */
      h += '<div class="note note-warn"><div><b>Open Remix over localhost to link a folder.</b><br>' +
        'Browsers only hand out folder access on a secure address, and <span class="mono">file://</span> is not one. ' +
        'Run <span class="mono">serve.ps1</span> in this folder, then open ' +
        '<span class="mono">http://localhost:8124</span>. Songs, tasks and money all work fine either way.</div></div>';
      return h + '</div>';
    }

    if (!vault.supported) {
      h += '<div class="note note-warn"><div><b>This browser cannot link folders.</b><br>' +
        'The File System Access API is Chromium-only today — Chrome or Edge will do it. ' +
        'Everything else in Remix works here regardless.</div></div>';
      return h + '</div>';
    }

    if (!vault.handle) {
      h += '<p class="sub">Point Remix at wherever your music actually lives — the folder with the demos, ' +
        'the stems, the bounces. It reads that folder <b>read-only</b>, matches files to songs by title, ' +
        'and plays them straight off the disk. Nothing is copied, moved, renamed or uploaded.</p>' +
        '<button class="btn btn-primary" data-act="link-vault">Choose folder…</button>';
      return h + '</div>';
    }

    var stateLine, dot;
    if (vault.scanning) { dot = 'dot-warn'; stateLine = 'Reading… ' + vault.counted + ' files so far'; }
    else if (vault.perm !== 'granted') { dot = 'dot-warn'; stateLine = 'Linked, but this browser session needs permission again'; }
    else if (vault.error) { dot = 'dot-off'; stateLine = 'Could not read it'; }
    else { dot = 'dot-on'; stateLine = plural(vault.files.length, 'file', 'files') + ' visible'; }

    h += '<div class="vault-state"><span class="dot ' + dot + '"></span>' +
      '<b>' + esc(vault.name) + '</b><span class="hint">' + esc(stateLine) + '</span></div>';

    if (vault.error) {
      h += '<div class="note note-warn" style="margin-top:12px"><div><b>Read failed.</b><br>' +
        esc(vault.error) + '</div></div>';
    }

    if (vault.perm !== 'granted') {
      h += '<p class="sub" style="margin-top:12px">Browsers drop folder permission when you close the tab. ' +
        'One click puts it back — Remix remembered which folder, not the access.</p>' +
        '<button class="btn btn-primary" data-act="reconnect-vault">Reconnect folder</button> ';
    } else {
      var audioN = vault.files.filter(function (f) { return f.audio; }).length;
      var matchedN = vault.files.length - unmatchedFiles().length;
      h += '<div class="grid grid-4" style="margin-top:14px;margin-bottom:14px">' +
        tile('Audio', String(audioN), 'playable in the app') +
        tile('Matched', String(matchedN), 'attached to a song by title') +
        tile('Unmatched', String(vault.files.length - matchedN), 'no song claims them') +
        tile('Songs', String(state.songs.length), 'in the catalog') +
        '</div>';
      if (vault.truncated) {
        h += '<div class="note note-warn"><div><b>Stopped at ' + MAX_FILES + ' files.</b> ' +
          'That is deep enough to be a sample library rather than a music folder. Point Remix at something narrower.</div></div>';
      }
      h += '<button class="btn" data-act="rescan-vault"' + (vault.scanning ? ' disabled' : '') + '>' +
        (vault.scanning ? 'Reading…' : 'Rescan') + '</button> ';
      h += '<button class="btn" data-act="link-vault">Choose a different folder…</button> ';
    }

    h += '<button class="btn btn-danger" data-act="forget-vault">Unlink</button>';
    h += '<div class="hint" style="margin-top:12px">Remix asked for read access only. It has no code that writes, ' +
      'renames, moves or deletes a file, and the browser would prompt you again if it tried.</div>';

    if (vault.perm === 'granted' && vault.files.length) {
      var un = unmatchedFiles();
      if (un.length) {
        h += '<div class="subhead">Unmatched files</div>' +
          '<div class="hint" style="margin-bottom:8px">No song title appears in these paths. Rename the file, ' +
          'or add a song with a matching title.</div>';
        un.slice(0, 12).forEach(function (f) { h += fileRow(f); });
        if (un.length > 12) h += '<div class="hint" style="margin-top:8px">…and ' + (un.length - 12) + ' more.</div>';
      }
    }

    return h + '</div>';
  }

  function viewSettings() {
    var h = head('Settings');

    h += vaultCard();

    h += '<div class="card"><h2>Who this is</h2>' +
      '<label class="field" style="max-width:340px"><span>Artist or band name</span>' +
      '<input class="inp" data-kind="settings" data-field="artist" value="' + esc(state.artist) + '" placeholder="shows on the dashboard"></label>' +
      '</div>';

    h += '<div class="card"><h2>Backup</h2>' +
      '<p class="sub">Your catalog lives in this browser\'s storage. Clearing site data wipes it, and a browser ' +
      'profile does not follow you to another machine. The export is a plain JSON file — songs, tasks, releases ' +
      'and money, no audio.</p>' +
      '<div class="row">' +
      '<button class="btn btn-primary" data-act="export">Export a backup</button>' +
      '<button class="btn" data-act="import">Restore from a backup…</button>' +
      '</div></div>';

    h += '<div class="card"><h2>Try it with sample data</h2>' +
      '<p class="sub">Loads a fictional artist mid-EP so you can see a full catalog without inventing one. ' +
      'Your real work is parked and comes back exactly as it was.</p>' +
      (inDemo()
        ? '<button class="btn btn-primary" data-act="exit-demo">Leave the sample and restore mine</button>'
        : '<button class="btn" data-act="enter-demo">Load the sample catalog</button>') +
      '</div>';

    h += '<div class="card"><h2>What leaves this machine</h2>' +
      '<p class="sub">Nothing. There is no server, no account and no analytics in Remix — the whole app is ' +
      'four files in a folder. Your catalog sits in this browser\'s storage; your audio never leaves the ' +
      'folder it is already in. The service worker caches only Remix\'s own files so it opens with no ' +
      'connection at all.</p>' +
      '<div class="row"><span class="pill pill-on">No network calls</span>' +
      '<span class="pill pill-on">Read-only file access</span>' +
      '<span class="pill pill-on">No account</span></div></div>';

    h += '<div class="card"><h2>Erase everything</h2>' +
      '<p class="sub">Deletes the whole catalog from this browser. Your audio files are not touched — ' +
      'Remix cannot delete them even if you ask it to.</p>' +
      '<button class="btn btn-danger" data-act="wipe">Erase my catalog</button></div>';

    return h;
  }

  /* ---------- demo ---------- */

  function inDemo() {
    try { return localStorage.getItem(DEMO_KEY) === '1'; } catch (e) { return false; }
  }

  function demoState() {
    var d = blankState();
    var t = todayISO();
    var shift = function (days) {
      var p = t.split('-');
      var x = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days);
      return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
    };

    d.artist = 'Nell Varga';

    var rel = { id: 'rel1', title: 'Low Ceilings', type: 'EP', target: shift(52), budget: 4200,
                notes: 'Six tracks. Distributor wants masters two weeks before the date.', done: false, created: shift(-90) };
    var rel2 = { id: 'rel2', title: 'Paper Thin', type: 'Single', target: shift(-40), budget: 900,
                 notes: 'Out already. Made most of it back on sync.', done: true, created: shift(-160) };
    d.releases = [rel, rel2];

    var songs = [
      ['s1', 'Blue Hour', 'mixing', '92', 'F minor', 'Dea on keys', 'rel1'],
      ['s2', 'Low Ceilings', 'tracking', '104', 'A minor', 'live drums booked', 'rel1'],
      ['s3', 'Static on the Line', 'demo', '128', 'C major', '', 'rel1'],
      ['s4', 'Nothing Doing', 'idea', '', '', '', 'rel1'],
      ['s5', 'Paper Thin', 'released', '86', 'D minor', 'prod. Kite', 'rel2'],
      ['s6', 'Second Winter', 'mastering', '74', 'G minor', 'Ruiz mixing', 'rel1']
    ];
    songs.forEach(function (s, i) {
      d.songs.push({ id: s[0], title: s[1], status: s[2], bpm: s[3], key: s[4], collab: s[5],
                     notes: '', lyrics: '', releaseId: s[6], created: shift(-80 + i * 9) });
    });

    var tasks = [
      ['Send Blue Hour rough to Ruiz', shift(-3), 's1', 'rel1', false],
      ['Book two days for live drums', shift(1), 's2', 'rel1', false],
      ['Pay the mix engineer deposit', shift(4), '', 'rel1', false],
      ['Write a bridge for Static', shift(9), 's3', '', false],
      ['Artwork brief to Dea', shift(16), '', 'rel1', false],
      ['Upload masters to distributor', shift(38), '', 'rel1', false],
      ['Clear the sample in Paper Thin', shift(-60), 's5', 'rel2', true],
      ['Register the splits', '', '', 'rel1', false]
    ];
    tasks.forEach(function (x, i) {
      d.tasks.push({ id: 'tk' + i, title: x[0], due: x[1], songId: x[2], releaseId: x[3],
                     done: x[4], created: shift(-30), doneAt: x[4] ? shift(-58) : '' });
    });

    var exp = [
      [shift(-72), 640, 'Studio time', 'Harbour Rd Studios', 'rel1', 's1'],
      [shift(-58), 300, 'Session players', 'Dea — keys', 'rel1', 's1'],
      [shift(-40), 450, 'Mixing', 'Ruiz', 'rel1', 's6'],
      [shift(-22), 180, 'Artwork', 'Dea', 'rel1', ''],
      [shift(-14), 260, 'Promo & ads', 'Meta ads', 'rel2', ''],
      [shift(-9), 95, 'Distribution', 'DistroKid', 'rel2', ''],
      [shift(-6), 1200, 'Gear', 'Interface + mics', '', ''],
      [shift(-2), 120, 'Rehearsal', 'The Annex', 'rel1', 's2']
    ];
    exp.forEach(function (x, i) {
      d.expenses.push({ id: 'ex' + i, date: x[0], amount: x[1], cat: x[2], payee: x[3],
                        note: '', releaseId: x[4], songId: x[5] });
    });

    var inc = [
      [shift(-30), 1400, 'Sync / licensing', 'Indie film placement', 'rel2'],
      [shift(-18), 210, 'Streaming', 'Q2 payout', 'rel2'],
      [shift(-11), 380, 'Live show', 'The Annex, support slot', ''],
      [shift(-4), 95, 'Merch', 'Six shirts', '']
    ];
    inc.forEach(function (x, i) {
      d.income.push({ id: 'in' + i, date: x[0], amount: x[1], cat: x[2], source: x[3], note: '', releaseId: x[4] });
    });

    return d;
  }

  function enterDemo() {
    try {
      localStorage.setItem(PREDEMO_KEY, localStorage.getItem(STORE_KEY) || '');
      localStorage.setItem(DEMO_KEY, '1');
    } catch (e) { /* the parking space is the risky bit — without it, refuse */ }
    state = demoState();
    ui.view = 'studio';
    ui.openSongs = {};
    ui.openReleases = {};
    matchSig = '';
    commit();
  }

  function exitDemo() {
    var parked = null;
    try { parked = localStorage.getItem(PREDEMO_KEY); } catch (e) { parked = null; }
    try {
      localStorage.removeItem(DEMO_KEY);
      localStorage.removeItem(PREDEMO_KEY);
    } catch (e) { /* nothing to clear */ }
    if (parked) {
      try { state = migrate(JSON.parse(parked)); } catch (e) { state = blankState(); }
    } else {
      state = blankState();
    }
    ui.view = 'studio';
    ui.openSongs = {};
    ui.openReleases = {};
    matchSig = '';
    commit();
    toast('Your own catalog is back.');
  }

  /* ---------- modal + toast ---------- */

  var modalEl = document.getElementById('modal');
  var viewEl = document.getElementById('view');

  function showModal(html) {
    modalEl.innerHTML = '<div class="modal">' + html + '</div>';
    modalEl.hidden = false;
  }

  function closeModal() {
    modalEl.hidden = true;
    modalEl.innerHTML = '';
  }

  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3800);
  }

  /* ---------- backup ---------- */

  function exportBackup() {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'remix-backup-' + todayISO() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Backup saved to your downloads.');
  }

  function importBackup() {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/json,.json';
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      var r = new FileReader();
      r.onload = function () {
        var parsed = null;
        try { parsed = JSON.parse(String(r.result)); } catch (e) { parsed = null; }
        if (!parsed || typeof parsed !== 'object') { toast('That file is not a Remix backup.'); return; }
        var next = migrate(parsed);
        showModal('<h2>Restore this backup?</h2>' +
          '<p class="sub">It holds ' + plural(next.songs.length, 'song', 'songs') + ', ' +
          plural(next.tasks.length, 'task', 'tasks') + ', ' +
          plural(next.releases.length, 'release', 'releases') + ' and ' +
          plural(next.expenses.length + next.income.length, 'money entry', 'money entries') + '. ' +
          'This replaces everything currently in Remix.</p>' +
          '<div class="row row-end"><button class="btn" data-act="close-modal">Cancel</button>' +
          '<button class="btn btn-primary" data-act="confirm-import">Replace my catalog</button></div>');
        pendingImport = next;
      };
      r.readAsText(f);
    });
    inp.click();
  }

  var pendingImport = null;

  /* ---------- focus ----------
     Every commit re-renders the whole view, which would drop the caret out of
     whatever input you are typing in. The field is found again by the same
     attributes that drew it. */

  function focusKey() {
    var el = document.activeElement;
    if (!el || !el.matches || !el.matches('input, textarea, select')) return null;
    var key = el.id ? '#' + el.id : null;
    if (!key) {
      var k = el.getAttribute('data-kind'), i = el.getAttribute('data-id'), f = el.getAttribute('data-field');
      if (k && f) key = '[data-kind="' + k + '"]' + (i ? '[data-id="' + i + '"]' : '') + '[data-field="' + f + '"]';
    }
    if (!key) return null;
    var pos = null;
    try { pos = el.selectionStart; } catch (e) { pos = null; }
    return { key: key, pos: pos };
  }

  function restoreFocus(hold) {
    if (!hold) return;
    var el = null;
    try { el = document.querySelector(hold.key); } catch (e) { el = null; }
    if (!el) return;
    el.focus();
    if (hold.pos !== null && el.setSelectionRange) {
      try { el.setSelectionRange(hold.pos, hold.pos); } catch (e) { /* type has no caret */ }
    }
  }

  /* ---------- actions ---------- */

  function val(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
  }

  function addSong() {
    var title = val('new-song').trim();
    if (!title) { toast('Give it a title — even a bad one.'); return; }
    var label = val('new-song-status');
    var status = 'idea';
    STATUSES.forEach(function (s) { if (s.label === label) status = s.id; });
    var id = uid();
    state.songs.push({
      id: id, title: title, status: status, bpm: '', key: '', collab: '',
      notes: '', lyrics: '', releaseId: '', created: todayISO()
    });
    matchSig = '';
    commit();
    var el = document.getElementById('new-song');
    if (el) { el.value = ''; el.focus(); }
  }

  function addTask() {
    var title = val('new-task').trim();
    if (!title) { toast('What needs doing?'); return; }
    var due = val('new-task-due');
    state.tasks.push({
      id: uid(), title: title, done: false, due: isYMD(due) ? due : '',
      songId: val('new-task-song'), releaseId: val('new-task-release'),
      created: todayISO(), doneAt: ''
    });
    commit();
    var el = document.getElementById('new-task');
    if (el) { el.value = ''; el.focus(); }
  }

  function addRelease() {
    var title = val('new-release').trim();
    if (!title) { toast('Give the release a name.'); return; }
    var d = val('new-release-date');
    state.releases.push({
      id: uid(), title: title, type: val('new-release-type') || 'Single',
      target: isYMD(d) ? d : '', budget: num(val('p-budget')),
      notes: '', done: false, created: todayISO()
    });
    commit();
    var el = document.getElementById('new-release');
    if (el) { el.value = ''; el.focus(); }
  }

  function addExpense() {
    var payee = val('e-payee').trim();
    var amount = num(val('e-amount'));
    if (!payee && !amount) { toast('Needs who you paid and how much.'); return; }
    var d = val('e-date');
    state.expenses.push({
      id: uid(), date: isYMD(d) ? d : todayISO(), amount: amount,
      cat: val('e-cat') || 'Other', payee: payee, note: '',
      releaseId: val('e-release'), songId: val('e-song')
    });
    commit();
    var el = document.getElementById('e-payee');
    if (el) { el.value = ''; el.focus(); }
    var a = document.getElementById('e-amount');
    if (a) a.value = '';
  }

  function addIncome() {
    var source = val('i-source').trim();
    var amount = num(val('i-amount'));
    if (!source && !amount) { toast('Needs a source and an amount.'); return; }
    var d = val('i-date');
    state.income.push({
      id: uid(), date: isYMD(d) ? d : todayISO(), amount: amount,
      cat: val('i-cat') || 'Other', source: source, note: '',
      releaseId: val('i-release')
    });
    commit();
    var el = document.getElementById('i-source');
    if (el) { el.value = ''; el.focus(); }
    var a = document.getElementById('i-amount');
    if (a) a.value = '';
  }

  function onClick(e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    var id = btn.getAttribute('data-id');

    if (act === 'add-song') addSong();
    else if (act === 'add-task') addTask();
    else if (act === 'add-release') addRelease();
    else if (act === 'add-expense') addExpense();
    else if (act === 'add-income') addIncome();

    else if (act === 'toggle-song') {
      if (ui.openSongs[id]) delete ui.openSongs[id];
      else ui.openSongs[id] = 1;
      render();
    } else if (act === 'toggle-release') {
      if (ui.openReleases[id]) delete ui.openReleases[id];
      else ui.openReleases[id] = 1;
      render();
    } else if (act === 'filter-stage') {
      ui.songFilter = id;
      ui.view = 'songs';
      render();
    } else if (act === 'filter-tasks') {
      ui.taskFilter = id;
      render();
    }

    else if (act === 'toggle-task') {
      var t = state.tasks.filter(function (x) { return x.id === id; })[0];
      if (!t) return;
      t.done = !t.done;
      t.doneAt = t.done ? todayISO() : '';
      commit();
    } else if (act === 'del-task') {
      var dt = state.tasks.filter(function (x) { return x.id === id; })[0];
      if (!dt) return;
      var at = state.tasks.indexOf(dt);
      state.tasks = state.tasks.filter(function (x) { return x.id !== id; });
      stashUndo('Deleted "' + dt.title + '".', function () {
        state.tasks.splice(Math.min(at, state.tasks.length), 0, dt);
      });
      commit();
    }

    else if (act === 'add-song-task' || act === 'add-release-task') {
      var isSong = act === 'add-song-task';
      var inp = document.querySelector('[data-' + (isSong ? 'songtask' : 'reltask') + '="' + id + '"]');
      if (!inp) return;
      var title = inp.value.trim();
      if (!title) { toast('What needs doing?'); return; }
      state.tasks.push({
        id: uid(), title: title, done: false, due: '',
        songId: isSong ? id : '', releaseId: isSong ? '' : id,
        created: todayISO(), doneAt: ''
      });
      commit();
    }

    else if (act === 'del-song') {
      var ds = songById(id);
      if (!ds) return;
      var sAt = state.songs.indexOf(ds);
      var orphanTasks = state.tasks.filter(function (x) { return x.songId === id; });
      var orphanExp = state.expenses.filter(function (x) { return x.songId === id; });
      state.songs = state.songs.filter(function (x) { return x.id !== id; });
      state.tasks = state.tasks.filter(function (x) { return x.songId !== id; });
      /* Receipts survive — the money left your account whether or not the song
         did. They just stop pointing at a song that is gone. */
      orphanExp.forEach(function (x) { x.songId = ''; });
      delete ui.openSongs[id];
      matchSig = '';
      stashUndo('Deleted "' + (ds.title || 'Untitled') + '"' +
        (orphanTasks.length ? ' and ' + plural(orphanTasks.length, 'task', 'tasks') : '') + '.', function () {
        state.songs.splice(Math.min(sAt, state.songs.length), 0, ds);
        orphanTasks.forEach(function (x) { state.tasks.push(x); });
        orphanExp.forEach(function (x) { x.songId = id; });
        matchSig = '';
      });
      commit();
    }

    else if (act === 'del-release') {
      var dr = releaseById(id);
      if (!dr) return;
      var rAt = state.releases.indexOf(dr);
      var wasSongs = state.songs.filter(function (x) { return x.releaseId === id; });
      var wasTasks = state.tasks.filter(function (x) { return x.releaseId === id; });
      var wasExp = state.expenses.filter(function (x) { return x.releaseId === id; });
      var wasInc = state.income.filter(function (x) { return x.releaseId === id; });
      state.releases = state.releases.filter(function (x) { return x.id !== id; });
      /* Everything that pointed at it is detached, not deleted. Deleting an EP
         should not silently take six songs and a year of receipts with it. */
      wasSongs.forEach(function (x) { x.releaseId = ''; });
      wasTasks.forEach(function (x) { x.releaseId = ''; });
      wasExp.forEach(function (x) { x.releaseId = ''; });
      wasInc.forEach(function (x) { x.releaseId = ''; });
      delete ui.openReleases[id];
      stashUndo('Deleted "' + (dr.title || 'Untitled') + '". Its songs and receipts were kept.', function () {
        state.releases.splice(Math.min(rAt, state.releases.length), 0, dr);
        wasSongs.forEach(function (x) { x.releaseId = id; });
        wasTasks.forEach(function (x) { x.releaseId = id; });
        wasExp.forEach(function (x) { x.releaseId = id; });
        wasInc.forEach(function (x) { x.releaseId = id; });
      });
      commit();
    }

    else if (act === 'del-entry') {
      var kind = btn.getAttribute('data-kind');
      var list = kind === 'exp' ? state.expenses : state.income;
      var de = list.filter(function (x) { return x.id === id; })[0];
      if (!de) return;
      var eAt = list.indexOf(de);
      if (kind === 'exp') state.expenses = state.expenses.filter(function (x) { return x.id !== id; });
      else state.income = state.income.filter(function (x) { return x.id !== id; });
      stashUndo('Deleted ' + money(de.amount) + ' — ' + (de.payee || de.source || 'no name') + '.', function () {
        var l = kind === 'exp' ? state.expenses : state.income;
        l.splice(Math.min(eAt, l.length), 0, de);
      });
      commit();
    }

    else if (act === 'undo') {
      if (ui.undos.length) {
        ui.undos.pop().fn();
        commit();
        toast('Put it back.' + (ui.undos.length ? ' ' + ui.undos.length + ' left.' : ''));
      }
    } else if (act === 'dismiss-undo') {
      ui.undos = [];
      render();
    }

    else if (act === 'play') playFile(btn.getAttribute('data-path'));
    else if (act === 'link-vault') linkVault();
    else if (act === 'rescan-vault') scanVault(false);
    else if (act === 'reconnect-vault') reconnectVault();
    else if (act === 'forget-vault') forgetVault();

    else if (act === 'enter-demo') { enterDemo(); toast('Sample catalog loaded. Nothing of yours was touched.'); }
    else if (act === 'exit-demo') exitDemo();
    else if (act === 'export') exportBackup();
    else if (act === 'import') importBackup();
    else if (act === 'close-modal') { pendingImport = null; closeModal(); }
    else if (act === 'confirm-import') {
      if (pendingImport) {
        state = pendingImport;
        pendingImport = null;
        ui.openSongs = {};
        ui.openReleases = {};
        matchSig = '';
        closeModal();
        commit();
        toast('Backup restored.');
      }
    }

    else if (act === 'wipe') {
      showModal('<h2>Erase the whole catalog?</h2>' +
        '<p class="sub">Every song, task, release and receipt in this browser goes. Your audio files are not ' +
        'touched — Remix has read-only access and could not delete them if it tried. There is no undo for this one.</p>' +
        '<div class="row row-end"><button class="btn" data-act="close-modal">Keep it</button>' +
        '<button class="btn btn-danger" data-act="confirm-wipe">Erase everything</button></div>');
    } else if (act === 'confirm-wipe') {
      state = blankState();
      ui.openSongs = {};
      ui.openReleases = {};
      ui.undos = [];
      matchSig = '';
      try {
        localStorage.removeItem(DEMO_KEY);
        localStorage.removeItem(PREDEMO_KEY);
      } catch (e) { /* already gone */ }
      closeModal();
      commit();
      toast('Erased. Your files are exactly where they were.');
    }

    else if (act === 'toggle-release-done') {
      var tr = releaseById(id);
      if (!tr) return;
      tr.done = !tr.done;
      commit();
    }
  }

  /* Inline edits land here on blur rather than on every keystroke — a
     re-render mid-word would eat the caret and, in a lyrics box, the line. */
  function onChange(e) {
    var el = e.target;
    var field = el.getAttribute('data-field');
    if (!field) return;
    var kind = el.getAttribute('data-kind');
    var id = el.getAttribute('data-id');
    var v = el.value;

    if (kind === 'settings') {
      if (field === 'artist') state.artist = v.slice(0, 120);
      commit();
      return;
    }

    var rec = null;
    if (kind === 'song') rec = songById(id);
    else if (kind === 'release') rec = releaseById(id);
    else if (kind === 'exp') rec = state.expenses.filter(function (x) { return x.id === id; })[0];
    else if (kind === 'inc') rec = state.income.filter(function (x) { return x.id === id; })[0];
    if (!rec) return;

    if (field === 'amount' || field === 'budget') rec[field] = num(v);
    else if (field === 'date' || field === 'target') rec[field] = isYMD(v) ? v : '';
    else rec[field] = v;

    if (kind === 'song' && field === 'title') matchSig = '';
    commit();
  }

  function onKey(e) {
    if (e.key !== 'Enter') return;
    var el = e.target;
    if (el.tagName === 'TEXTAREA') return;

    if (el.id === 'new-song') { e.preventDefault(); addSong(); }
    else if (el.id === 'new-task' || el.id === 'new-task-due') { e.preventDefault(); addTask(); }
    else if (el.id === 'new-release' || el.id === 'p-budget') { e.preventDefault(); addRelease(); }
    else if (el.id === 'e-payee' || el.id === 'e-amount') { e.preventDefault(); addExpense(); }
    else if (el.id === 'i-source' || el.id === 'i-amount') { e.preventDefault(); addIncome(); }
    else if (el.getAttribute('data-songtask')) {
      e.preventDefault();
      var sBtn = document.querySelector('[data-act="add-song-task"][data-id="' + el.getAttribute('data-songtask') + '"]');
      if (sBtn) sBtn.click();
    } else if (el.getAttribute('data-reltask')) {
      e.preventDefault();
      var rBtn = document.querySelector('[data-act="add-release-task"][data-id="' + el.getAttribute('data-reltask') + '"]');
      if (rBtn) rBtn.click();
    }
  }

  /* The song search filters as you type, so it is the one control that wants
     input rather than change. */
  function onInput(e) {
    if (e.target.id !== 'song-q') return;
    ui.songQuery = e.target.value;
    render();
  }

  /* ---------- render ---------- */

  function render() {
    var hold = focusKey();

    viewEl.innerHTML = loadWarning() + demoBanner() + undoBanner() + (
      ui.view === 'songs' ? viewSongs() :
      ui.view === 'tasks' ? viewTasks() :
      ui.view === 'releases' ? viewReleases() :
      ui.view === 'money' ? viewMoney() :
      ui.view === 'settings' ? viewSettings() :
      viewStudio()
    );

    restoreFocus(hold);

    /* Every [data-view] control, not just .nav-btn — the settings gear lives
       in the top bar outside the strip and still needs to read as current. */
    [].forEach.call(document.querySelectorAll('[data-view]'), function (b) {
      if (b.getAttribute('data-view') === ui.view) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  /* ---------- privacy ---------- */

  var EYE = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

  var EYE_OFF = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24' +
    'A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>' +
    '<line x1="1" y1="1" x2="23" y2="23"/></svg>';

  function paintPrivacy() {
    var btn = document.getElementById('privacyToggle');
    if (!btn) return;
    document.body.classList.toggle('private', hideMoney);
    btn.innerHTML = hideMoney ? EYE_OFF : EYE;
    btn.setAttribute('aria-pressed', hideMoney ? 'true' : 'false');
    var label = hideMoney ? 'Show amounts' : 'Hide amounts';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label + ' (Ctrl+H)');
  }

  function togglePrivacy() {
    hideMoney = !hideMoney;
    try { localStorage.setItem(PRIVATE_KEY, hideMoney ? '1' : '0'); } catch (e) { /* fine, just not sticky */ }
    paintPrivacy();
    render();
  }

  function initPrivacy() {
    try { hideMoney = localStorage.getItem(PRIVATE_KEY) === '1'; } catch (e) { hideMoney = false; }
    paintPrivacy();
    document.getElementById('privacyToggle').addEventListener('click', togglePrivacy);
    /* Someone leaning over the desk in a studio is a two-second problem, and
       reaching for the mouse is most of those two seconds. */
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        togglePrivacy();
      }
    });
  }

  /* ---------- theme ---------- */

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) { saved = null; }
    if (saved) document.documentElement.setAttribute('data-theme', saved);
    document.getElementById('themeToggle').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var isDark = cur ? cur === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
      var next = isDark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* not sticky, still applied */ }
    });
  }

  /* ---------- boot ---------- */

  document.querySelector('.topbar').addEventListener('click', function (e) {
    var b = e.target.closest('[data-view]');
    if (!b) return;
    ui.view = b.getAttribute('data-view');
    render();
  });

  viewEl.addEventListener('click', onClick);
  viewEl.addEventListener('change', onChange);
  viewEl.addEventListener('input', onInput);
  viewEl.addEventListener('keydown', onKey);
  modalEl.addEventListener('click', function (e) {
    if (e.target === modalEl) { pendingImport = null; closeModal(); return; }
    onClick(e);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modalEl.hidden) { pendingImport = null; closeModal(); }
  });

  /* A view button in the body (the first-run card) routes like a nav tab. */
  viewEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-view]');
    if (!b) return;
    ui.view = b.getAttribute('data-view');
    render();
  });

  initTheme();
  initPrivacy();      /* before the first render, so nothing flashes unmasked */
  load();
  render();
  initVault();        /* async; re-renders itself once the folder is known */
})();
