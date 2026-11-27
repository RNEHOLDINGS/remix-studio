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
  var IDB_BLOBS = 'blobs';             /* receipt photos, when no folder is linked */
  var ROOT_KEY  = 'root';
  var RECEIPTS_KEY = 'receipts-root';  /* the one folder Remix is allowed to write to */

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
      /* Loose writing that is not a song yet — a bar, a hook, a title. The
         moment it becomes a song it stops living here: "turn it into a song"
         moves the text into song.lyrics and the note goes. Two homes for the
         same lyric is how you end up with three versions and no idea which
         one you sang. */
      notes: [],
      /* Photo records only. The image itself is on disk or in IndexedDB —
         never in here, which is what keeps the JSON export openable. */
      receipts: [],
      /* path -> songId, written only when you assign a file by hand. An empty
         string means "explicitly nobody", which is how you detach a file the
         title matcher grabbed by mistake. Absent means "let the matcher
         decide". */
      fileLinks: {},
      /* id -> when it was deleted. Sync merges two devices by union, so
         without these a record deleted here comes straight back from the
         device that still has a copy. A tombstone newer than the record is
         what makes a delete stick. */
      deleted: {},
      /* Last local write, for the handful of fields that cannot be merged
         row by row and have to pick a winner. */
      touched: 0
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
    openNotes: {},
    noteQuery: '',
    undos: [],
    playing: '',            /* path of the file with a live <audio> */
    searchSong: '',         /* song the file-search modal is attaching to */
    receiptFor: '',         /* expense the receipt modal is open on */
    taxYear: ''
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
        albumMode: !!x.albumMode,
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

    arr(s.notes).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.notes.push({
        id: fixId(x.id),
        title: str(x.title, 200),
        /* Generous, because a note is where a whole set of lyrics can live
           before it is a song, but not unbounded — localStorage is a few
           megabytes for everything and one runaway paste should not take the
           catalog down with it. */
        body: str(x.body, 60000),
        songId: str(x.songId, 64),
        pinned: !!x.pinned,
        created: date(x.created) || todayISO(),
        updatedAt: isFinite(Number(x.updatedAt)) && Number(x.updatedAt) > 0 ? Number(x.updatedAt) : Date.now()
      });
    });

    arr(s.receipts).forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      out.receipts.push({
        id: fixId(x.id),
        expenseId: str(x.expenseId, 64),
        added: date(x.added) || todayISO(),
        name: str(x.name, 200),
        size: num(x.size),
        store: x.store === 'disk' ? 'disk' : 'app',
        path: str(x.path, 500)
      });
    });

    if (s.deleted && typeof s.deleted === 'object') {
      Object.keys(s.deleted).slice(0, 20000).forEach(function (k) {
        var when = num(s.deleted[k]);
        if (SAFE_ID.test(k) && when > 0) out.deleted[k] = when;
      });
    }
    out.touched = num(s.touched);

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
    out.expenses.forEach(function (x) { live[x.id] = 'expense'; });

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
    /* A note whose song is gone becomes a loose note again rather than
       vanishing — the writing is the point, the link was incidental. */
    out.notes.forEach(function (x) { fix(x, 'songId', 'song'); });
    out.receipts.forEach(function (x) { fix(x, 'expenseId', 'expense'); });
    /* A photo whose expense did not survive the file has nothing to hang off
       and would be invisible forever. The blob is left in IndexedDB rather
       than deleted here — migrate runs on import previews too, and silently
       destroying data during a preview would be indefensible. */
    out.receipts = out.receipts.filter(function (x) { return !!x.expenseId; });

    Object.keys(out.fileLinks).forEach(function (p) {
      var v = out.fileLinks[p];
      if (v === '') return;                       /* deliberate "nobody" */
      if (remap[v]) v = remap[v];
      if (live[v] === 'song') out.fileLinks[p] = v;
      else delete out.fileLinks[p];
    });

    return out;
  }

  /* `keepStamp` is for the write that lands a merge: the merged state already
     carries the newer of the two devices' timestamps, and stamping it again
     here would claim this device touched everything last. */
  function save(keepStamp) {
    if (!keepStamp) state.touched = Date.now();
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

  /* ---------- sync ----------

     Two devices, no account, and nothing in the middle that can read your
     catalog. A passphrase you choose is stretched into an id and an encryption
     key; the app encrypts before it sends, so the store holds a block of
     random bytes under a name that cannot be worked back into a passphrase.

     The same passphrase in Cense and in Remix lands on different ids, because
     the salt carries the app's name. One Cloudflare Worker can therefore serve
     both without either being able to read the other.

     Lose the passphrase and the data is gone. There is nobody to ask. */

  var SYNC_KEY = 'remix.sync';         /* endpoint + last-synced, on this device */
  var SYNC_SALT = 'remix.sync.v1';     /* app-specific: do not reuse Cense's */
  var PBKDF2_ROUNDS = 310000;
  var SYNC_MAX_BYTES = 2 * 1024 * 1024;

  var te = new TextEncoder();

  function toHex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  function unhex(s) {
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }

  /* One derivation yields 512 bits: the first half names the bucket, the
     second half unlocks it. Deriving them together means the id cannot be
     turned back into the key, and neither can be turned back into the
     passphrase. */
  function deriveSync(passphrase) {
    return crypto.subtle
      .importKey('raw', te.encode(passphrase), 'PBKDF2', false, ['deriveBits'])
      .then(function (base) {
        return crypto.subtle.deriveBits({
          name: 'PBKDF2',
          salt: te.encode(SYNC_SALT),
          iterations: PBKDF2_ROUNDS,
          hash: 'SHA-256'
        }, base, 512);
      })
      .then(function (bits) {
        var all = new Uint8Array(bits);
        return crypto.subtle
          .importKey('raw', all.slice(32, 64), 'AES-GCM', false, ['encrypt', 'decrypt'])
          .then(function (key) {
            return { id: toHex(all.slice(0, 32)), key: key };
          });
      });
  }

  function encryptState(key, obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle
      .encrypt({ name: 'AES-GCM', iv: iv }, key, te.encode(JSON.stringify(obj)))
      .then(function (ct) {
        return { v: 1, iv: toHex(iv), ct: toHex(ct), at: Date.now() };
      });
  }

  function decryptState(key, blob) {
    return crypto.subtle
      .decrypt({ name: 'AES-GCM', iv: unhex(blob.iv) }, key, unhex(blob.ct))
      .then(function (plain) { return JSON.parse(new TextDecoder().decode(plain)); });
  }

  /* ---------- tombstones ---------- */

  function tomb(id) { if (id) state.deleted[id] = Date.now(); }
  function untomb(id) { if (id) delete state.deleted[id]; }

  /* ---------- merge ----------

     Records carry unique ids, so two devices are reconciled by union rather
     than by one overwriting the other.

     Where a record carries its own timestamp — notes do, because they are
     edited in place for minutes at a time — the newer side wins. Everything
     else keeps whichever copy this device already had, so a song edited on
     both devices since the last sync keeps the local wording. That is a real
     limitation rather than a subtle one, and it is why syncing often beats
     syncing rarely. */

  function mergeById(mine, theirs, deleted, tsField) {
    var out = [], at = {};
    mine.concat(theirs).forEach(function (row) {
      if (!row || !row.id) return;
      if (deleted[row.id]) return;              /* removed on one of the two */
      var have = at[row.id];
      if (have === undefined) {
        at[row.id] = out.length;
        out.push(row);
        return;
      }
      if (tsField && num(row[tsField]) > num(out[have][tsField])) out[have] = row;
    });
    return out;
  }

  function mergeStates(local, remote) {
    /* Tombstones are additive; the later timestamp for an id survives. */
    var deleted = {};
    [local.deleted || {}, remote.deleted || {}].forEach(function (d) {
      Object.keys(d).forEach(function (k) {
        if (!deleted[k] || d[k] > deleted[k]) deleted[k] = d[k];
      });
    });

    /* Whole-object fields cannot be merged row by row, so the device that
       touched them most recently wins. */
    var newer = num(remote.touched) > num(local.touched) ? remote : local;

    var merged = {
      v: 1,
      artist: newer.artist || '',
      songs:    mergeById(local.songs    || [], remote.songs    || [], deleted),
      releases: mergeById(local.releases || [], remote.releases || [], deleted),
      tasks:    mergeById(local.tasks    || [], remote.tasks    || [], deleted),
      notes:    mergeById(local.notes    || [], remote.notes    || [], deleted, 'updatedAt'),
      expenses: mergeById(local.expenses || [], remote.expenses || [], deleted),
      income:   mergeById(local.income   || [], remote.income   || [], deleted),
      /* Records only. The photos themselves are not in here — see runSync. */
      receipts: mergeById(local.receipts || [], remote.receipts || [], deleted),
      /* Hand-made file assignments are paths inside a music folder, which is
         a different folder on each device. Union them and let this device win
         a disagreement; a path the other device invented is harmless here
         because nothing in the vault will match it. */
      fileLinks: Object.assign({}, remote.fileLinks || {}, local.fileLinks || {}),
      deleted: deleted,
      touched: Math.max(num(local.touched), num(remote.touched))
    };

    var before = (local.songs || []).length + (local.notes || []).length +
                 (local.tasks || []).length;
    var after = merged.songs.length + merged.notes.length + merged.tasks.length;

    return {
      state: migrate(merged),
      report: {
        gained: Math.max(0, after - before),
        songs: merged.songs.length,
        notes: merged.notes.length,
        artistFrom: newer === remote ? 'the other device' : 'this device'
      }
    };
  }

  /* Pull, merge, push — in that order, always. Pushing first would overwrite
     whatever the other device did since this one last looked. */
  function runSync(passphrase, endpoint) {
    var creds;
    var base = endpoint.replace(/\/+$/, '');
    return deriveSync(passphrase)
      .then(function (c) {
        creds = c;
        return fetch(base + '/s/' + creds.id, { method: 'GET' })
          .then(function (r) {
            if (r.status === 404) return null;              /* nothing there yet */
            if (!r.ok) throw new Error('Store returned ' + r.status);
            return r.json();
          });
      })
      .then(function (blob) {
        if (!blob) return { state: state, report: { gained: 0, songs: state.songs.length,
                                                    notes: state.notes.length, first: true } };
        return decryptState(creds.key, blob)
          .then(function (remote) { return mergeStates(state, remote); })
          .catch(function (e) {
            /* AES-GCM fails closed: a wrong passphrase cannot silently decrypt
               to something plausible, it throws. Say which it was. */
            if (e && e.name === 'OperationError') throw new Error('WRONG_PASSPHRASE');
            throw e;
          });
      })
      .then(function (merged) {
        state = merged.state;
        matchSig = '';                 /* song titles may have changed */
        save(true);                    /* keep the merged timestamp */
        return encryptState(creds.key, state).then(function (blob) {
          var body = JSON.stringify(blob);
          if (body.length > SYNC_MAX_BYTES) throw new Error('TOO_LARGE');
          return fetch(base + '/s/' + creds.id, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: body
          }).then(function (r) {
            if (!r.ok) throw new Error('Store refused the write (' + r.status + ')');
            return merged.report;
          });
        });
      });
  }

  function syncConfig() {
    try { return JSON.parse(localStorage.getItem(SYNC_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }
  function saveSyncConfig(c) {
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(c)); } catch (e) { /* not sticky */ }
  }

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

  function noteById(id) {
    for (var i = 0; i < state.notes.length; i++) if (state.notes[i].id === id) return state.notes[i];
    return null;
  }

  /* An untitled note still needs something to call it in a list. The first
     line of the writing is almost always the right answer — it is either the
     title you were going to give it or the hook itself. */
  function noteLabel(n) {
    if (n.title) return n.title;
    var first = String(n.body || '').split('\n').filter(function (l) { return l.trim(); })[0];
    if (!first) return 'Empty note';
    return first.length > 60 ? first.slice(0, 60) + '…' : first;
  }

  function wordCount(s) {
    var t = String(s == null ? '' : s).trim();
    return t ? t.split(/\s+/).length : 0;
  }

  /* Blank lines separate verses, so counting them would report a structure
     rather than an amount of writing. */
  function lineCount(s) {
    return String(s == null ? '' : s).split('\n').filter(function (l) { return l.trim(); }).length;
  }

  function timeAgo(ms) {
    var n = Number(ms);
    if (!isFinite(n) || n <= 0) return '';
    var d = Date.now() - n;
    if (d < 45000) return 'just now';
    if (d < 3600000) return Math.max(1, Math.round(d / 60000)) + 'm ago';
    if (d < 86400000) return Math.round(d / 3600000) + 'h ago';
    if (d < 604800000) return Math.round(d / 86400000) + 'd ago';
    var dt = new Date(n);
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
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

  /* ---------- album mode ----------

     A record is a different job from a song. Six tracks all sitting at "demo"
     is not 60% of an album — it is one decision made six times and nothing
     finished. Album Mode answers a single question, loudly: what is the one
     thing that moves this record closest to done today.

     It unlocks at six tracks because below that the answer is obvious and a
     board is just decoration. */

  var ALBUM_MIN_TRACKS = 6;

  /* How far through the pipeline each stage actually is. Not evenly spaced:
     tracking is the long middle, and the jump from mastering to released is
     an upload, not a month. */
  var STAGE_WEIGHT = {
    idea: 0, demo: 0.2, tracking: 0.45, mixing: 0.7, mastering: 0.9, released: 1
  };

  /* A shelved track is not part of the record, so it counts neither toward the
     six nor against the percentage. */
  function albumTracks(r) {
    return songsIn(r.id).filter(function (s) { return s.status !== 'shelved'; });
  }

  function canAlbumMode(r) { return albumTracks(r).length >= ALBUM_MIN_TRACKS; }

  function albumRelease() {
    var on = state.releases.filter(function (r) { return r.albumMode && !r.done; });
    return on.length ? on[0] : null;
  }

  function albumProgress(r) {
    var t = albumTracks(r);
    if (!t.length) return 0;
    return sum(t, function (s) { return STAGE_WEIGHT[s.status] || 0; }) / t.length;
  }

  function atLeast(song, stage) {
    return (STAGE_WEIGHT[song.status] || 0) >= STAGE_WEIGHT[stage];
  }

  function albumTasks(r) {
    var ids = {};
    albumTracks(r).forEach(function (s) { ids[s.id] = 1; });
    return state.tasks.filter(function (t) {
      return t.releaseId === r.id || (t.songId && ids[t.songId]);
    });
  }

  function albumMilestones(r) {
    var t = albumTracks(r);
    var n = t.length;
    var atOrPast = function (stage) {
      return t.filter(function (s) { return atLeast(s, stage); }).length;
    };
    var spent = spentOnRelease(r.id);
    return [
      { label: 'The record exists', hint: n + ' tracks attached', done: n >= ALBUM_MIN_TRACKS },
      { label: 'Every track demoed', hint: atOrPast('demo') + ' of ' + n, done: atOrPast('demo') === n },
      { label: 'Half of it tracked', hint: atOrPast('tracking') + ' of ' + n, done: atOrPast('tracking') >= Math.ceil(n / 2) },
      { label: 'Every track tracked', hint: atOrPast('tracking') + ' of ' + n, done: atOrPast('tracking') === n },
      { label: 'First master back', hint: atOrPast('mastering') + ' mastered', done: atOrPast('mastering') >= 1 },
      { label: 'Every track mastered', hint: atOrPast('mastering') + ' of ' + n, done: atOrPast('mastering') === n },
      { label: 'Budget held', hint: r.budget ? money0(spent) + ' of ' + money0(r.budget) : 'no budget set',
        done: !!r.budget && spent <= r.budget && atOrPast('mastering') === n },
      { label: 'Shipped', hint: r.done ? 'out in the world' : 'not yet', done: !!r.done }
    ];
  }

  /* One objective, never a list. The order below is the argument: something
     genuinely late beats something merely next, an unstarted track beats a
     nearly-finished one, and an upload beats both once the work is done. */
  function albumObjective(r) {
    var tracks = albumTracks(r);
    var tasks = albumTasks(r).filter(function (t) { return !t.done; });

    var late = tasks.filter(function (t) {
      var d = daysUntil(t.due);
      return d !== null && d < 0;
    }).sort(function (a, b) { return a.due < b.due ? -1 : 1; });
    if (late.length) {
      var d = -daysUntil(late[0].due);
      return { title: late[0].title, why: plural(d, 'day', 'days') + ' late — it is holding up the record.', tag: 'Overdue' };
    }

    var behind = tracks.slice().sort(function (a, b) {
      return (STAGE_WEIGHT[a.status] || 0) - (STAGE_WEIGHT[b.status] || 0);
    });
    var worst = behind[0];
    var allMastered = tracks.filter(function (s) { return atLeast(s, 'mastering'); }).length === tracks.length;

    if (allMastered && !r.done) {
      return { title: 'Ship it', why: 'Every track is mastered. The only thing left is the upload.', tag: 'Final' };
    }

    if (worst && (STAGE_WEIGHT[worst.status] || 0) < 0.9) {
      var next = STATUSES[Math.min(STATUS_IX[worst.status] + 1, STATUS_IX.released)];
      return {
        title: 'Move "' + (worst.title || 'Untitled') + '" to ' + next.label.toLowerCase(),
        why: 'It is the furthest behind, so it is what the finish date is waiting on.',
        tag: 'Weakest link'
      };
    }

    var due = tasks.filter(function (t) { return isYMD(t.due); })
      .sort(function (a, b) { return a.due < b.due ? -1 : 1; });
    if (due.length) return { title: due[0].title, why: 'Next thing with a date on it.', tag: 'Next up' };
    if (tasks.length) return { title: tasks[0].title, why: 'Nothing is dated, so this is as good a place as any.', tag: 'Next up' };
    return { title: 'Add what is left to do', why: 'No open tasks on this record, and it is not finished yet.', tag: 'Empty' };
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
    total: 0,
    phase: '',          /* listing | reading, while scanning */
    truncated: false,
    error: ''
  };

  /* A serious stem library runs to five figures. The listing pass is cheap and
     the metadata pass is parallel, so the ceiling is about memory and the
     honesty of the search box rather than time. */
  var MAX_FILES = 20000;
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
      /* Version 2 added the blob store for receipt photos. The upgrade is
         additive and guarded, so an install that already has version 1 keeps
         its linked folder rather than being handed an empty database. */
      var req = indexedDB.open(IDB_NAME, 2);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        if (!db.objectStoreNames.contains(IDB_BLOBS)) db.createObjectStore(IDB_BLOBS);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbSet(key, val, store) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var s = store || IDB_STORE;
        var tx = db.transaction(s, 'readwrite');
        tx.objectStore(s).put(val, key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function idbGet(key, store) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var s = store || IDB_STORE;
        var tx = db.transaction(s, 'readonly');
        var r = tx.objectStore(s).get(key);
        r.onsuccess = function () { resolve(r.result || null); };
        r.onerror = function () { reject(r.error); };
      });
    });
  }

  function idbDel(key, store) {
    return idb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var s = store || IDB_STORE;
        var tx = db.transaction(s, 'readwrite');
        tx.objectStore(s).delete(key);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  /* --- walking the folder --- */

  /* Phase one: names only. Enumerating a directory is cheap; asking each entry
     for its File (which is what yields size and modified date) is a syscall,
     and doing that one-at-a-time inside the walk is what made a real stem
     library take minutes. Collect handles here, resolve metadata in parallel
     below. */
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

      out.push({
        path: path,
        name: name,
        ext: ext,
        kind: kindOf(path, ext),
        audio: isAudio(ext),
        size: 0,
        mtime: 0,
        sq: squash(path),
        lower: name.toLowerCase(),
        h: entry
      });
      vault.counted = out.length;
    }
  }

  /* Phase two: metadata, a slice at a time. A fixed number of stats in flight
     keeps thousands of files fast without opening thousands of handles at
     once, which is its own way to make a machine unhappy. */
  var META_CONCURRENCY = 24;

  async function fillMeta(files, onProgress) {
    var i = 0;
    async function worker() {
      while (i < files.length) {
        var me = i++;
        var f = files[me];
        try {
          var file = await f.h.getFile();
          f.size = file.size;
          f.mtime = file.lastModified;
        } catch (e) { /* locked by a DAW, list it anyway */ }
        if ((me & 255) === 0 && onProgress) onProgress(me);
      }
    }
    var pool = [];
    for (var w = 0; w < Math.min(META_CONCURRENCY, files.length); w++) pool.push(worker());
    await Promise.all(pool);
  }

  async function scanVault(quiet) {
    if (!vault.handle || vault.scanning) return;
    vault.scanning = true;
    vault.truncated = false;
    vault.error = '';
    vault.counted = 0;
    vault.phase = 'listing';
    if (!quiet) render();

    var out = [];
    try {
      await walk(vault.handle, '', 0, out);
      vault.phase = 'reading';
      vault.total = out.length;   /* vault.files is still last scan's list here */
      if (!quiet) render();
      await fillMeta(out, function (n) { vault.counted = n; });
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
    vault.phase = '';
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

    /* The receipts folder is independent of the music folder — either, both or
       neither may be linked, and one being unavailable must not stop the other
       from coming back. */
    try {
      var rh = await idbGet(RECEIPTS_KEY);
      if (rh) {
        receipts.handle = rh;
        receipts.name = rh.name || 'your receipts folder';
        try { receipts.perm = await rh.queryPermission({ mode: 'readwrite' }); }
        catch (e) { receipts.perm = 'prompt'; }
        render();
      }
    } catch (e) { /* no receipts folder linked */ }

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

  /* ---------- receipts ----------

     Invoice photos, for the version of you that has to answer a tax question
     eighteen months from now. Two storage paths, in this order:

       1. A receipts folder you linked. Remix writes real JPEGs into
          <folder>/<year>/<release>/ — files an accountant can open, that
          outlive this browser profile entirely.
       2. Failing that, IndexedDB, and the photo rides along in the JSON
          backup so it is at least recoverable.

     This is the ONLY folder Remix ever asks to write to. The music vault is
     opened read-only and stays that way; the two handles are separate, and
     write access to one grants nothing over the other. */

  var receipts = {
    handle: null,
    name: '',
    perm: 'unknown',
    error: ''
  };

  /* A phone camera produces a 4-megapixel wall of JPEG for a piece of paper
     the size of a hand. Receipts have to stay legible, not archival, so the
     long edge is capped and the rest is thrown away — the difference between
     a 4 MB original and a 250 KB copy across a few hundred receipts is what
     decides whether the backup file is still openable. */
  var RECEIPT_MAX_EDGE = 1800;
  var RECEIPT_QUALITY = 0.82;

  function downscaleImage(file) {
    return new Promise(function (resolve) {
      if (!/^image\//.test(file.type)) { resolve(file); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var scale = Math.min(1, RECEIPT_MAX_EDGE / Math.max(w, h));
        if (scale >= 1 && file.size < 400000) { URL.revokeObjectURL(url); resolve(file); return; }
        var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
        var c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        var ctx = c.getContext('2d');
        /* White underneath: a transparent PNG receipt flattened onto nothing
           becomes black-on-black the moment it is saved as JPEG. */
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        c.toBlob(function (blob) {
          URL.revokeObjectURL(url);
          resolve(blob || file);
        }, 'image/jpeg', RECEIPT_QUALITY);
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  /* Windows will not take these in a filename, and neither will anyone trying
     to read the folder later. */
  function safeName(s) {
    return String(s == null ? '' : s).replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'untitled';
  }

  function receiptFileName(exp, n) {
    var who = safeName(exp.payee || 'receipt');
    return exp.date + ' ' + who + (n > 1 ? ' (' + n + ')' : '') + '.jpg';
  }

  async function ensureDir(root, parts) {
    var dir = root;
    for (var i = 0; i < parts.length; i++) {
      dir = await dir.getDirectoryHandle(safeName(parts[i]), { create: true });
    }
    return dir;
  }

  async function receiptsWritable() {
    if (!receipts.handle) return false;
    try {
      if (receipts.perm !== 'granted') {
        receipts.perm = await receipts.handle.queryPermission({ mode: 'readwrite' });
      }
      return receipts.perm === 'granted';
    } catch (e) { return false; }
  }

  async function addReceipt(expenseId, file) {
    var exp = state.expenses.filter(function (x) { return x.id === expenseId; })[0];
    if (!exp) return;

    var blob = await downscaleImage(file);
    var existing = receiptsFor(expenseId).length;
    var id = uid();
    var name = receiptFileName(exp, existing + 1);
    var rec = {
      id: id, expenseId: expenseId, added: todayISO(), name: name,
      size: blob.size, store: 'app', path: ''
    };

    if (await receiptsWritable()) {
      try {
        var year = (exp.date || todayISO()).slice(0, 4);
        var folder = exp.releaseId ? releaseTitle(exp.releaseId) : 'Unfiled';
        var dir = await ensureDir(receipts.handle, [year, folder]);
        var fh = await dir.getFileHandle(name, { create: true });
        var w = await fh.createWritable();
        await w.write(blob);
        await w.close();
        rec.store = 'disk';
        rec.path = year + '/' + safeName(folder) + '/' + name;
      } catch (e) {
        receipts.error = String(e && e.message ? e.message : e);
        rec.store = 'app';
      }
    }

    if (rec.store === 'app') {
      try { await idbSet('r:' + id, blob, IDB_BLOBS); }
      catch (e) { toast('Could not store that photo — browser storage refused it.'); return; }
    }

    state.receipts.push(rec);
    commit();
    toast(rec.store === 'disk'
      ? 'Saved to your receipts folder as ' + rec.path
      : 'Saved in the app. Link a receipts folder to keep these as real files.');
  }

  async function receiptBlob(rec) {
    if (rec.store === 'disk') {
      if (!receipts.handle) return null;
      var parts = rec.path.split('/');
      var dir = receipts.handle;
      for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
      var fh = await dir.getFileHandle(parts[parts.length - 1]);
      return await fh.getFile();
    }
    return await idbGet('r:' + rec.id, IDB_BLOBS);
  }

  /* Deleting the record always works; deleting the file is best-effort, since
     the folder may not be connected this session. Better to drop the pointer
     than to refuse and leave a receipt attached to a deleted expense. */
  async function removeReceipt(id) {
    var rec = state.receipts.filter(function (r) { return r.id === id; })[0];
    if (!rec) return;
    state.receipts = state.receipts.filter(function (r) { return r.id !== id; });
    tomb(id);
    commit();
    try {
      if (rec.store === 'app') await idbDel('r:' + rec.id, IDB_BLOBS);
      else if (await receiptsWritable()) {
        var parts = rec.path.split('/');
        var dir = receipts.handle;
        for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
        await dir.removeEntry(parts[parts.length - 1]);
      }
    } catch (e) { /* the record is gone either way */ }
  }

  function receiptsFor(expenseId) {
    return state.receipts.filter(function (r) { return r.expenseId === expenseId; });
  }

  async function linkReceiptsFolder() {
    if (!vault.supported) return;
    var handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'remix-receipts', mode: 'readwrite' });
    } catch (e) { return; }
    receipts.handle = handle;
    receipts.name = handle.name;
    receipts.perm = 'granted';
    receipts.error = '';
    try { await idbSet(RECEIPTS_KEY, handle); } catch (e) { /* will not survive reload */ }
    render();
    toast('Receipts folder linked. New photos are written here as real files.');
  }

  async function reconnectReceipts() {
    if (!receipts.handle) return;
    try {
      receipts.perm = await receipts.handle.requestPermission({ mode: 'readwrite' });
    } catch (e) {
      receipts.error = String(e && e.message ? e.message : e);
    }
    render();
  }

  async function forgetReceiptsFolder() {
    receipts.handle = null;
    receipts.name = '';
    receipts.perm = 'unknown';
    try { await idbDel(RECEIPTS_KEY); } catch (e) { /* nothing to forget */ }
    render();
    toast('Receipts folder unlinked. The files already written stay where they are.');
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

  /* The scan already holds a handle for every file, so the common case is one
     call. Walking the path from the root is the fallback for a record that
     outlived its scan. */
  async function fileAt(path) {
    for (var i = 0; i < vault.files.length; i++) {
      if (vault.files[i].path === path && vault.files[i].h) return await vault.files[i].h.getFile();
    }
    var parts = path.split('/');
    var dir = vault.handle;
    for (var j = 0; j < parts.length - 1; j++) dir = await dir.getDirectoryHandle(parts[j]);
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

  /* ---------- album board ---------- */

  function progressRing(pct) {
    var R = 34, C = 2 * Math.PI * R;
    var len = (pct / 100) * C;
    var col = pct >= 90 ? 'var(--series-4)' : (pct >= 50 ? 'var(--series-2)' : 'var(--series-5)');
    return '<svg viewBox="0 0 84 84" width="84" height="84" class="ring" role="img" ' +
      'aria-label="Album ' + Math.round(pct) + ' percent complete">' +
      '<circle cx="42" cy="42" r="' + R + '" fill="none" stroke="var(--grid)" stroke-width="9"></circle>' +
      '<circle cx="42" cy="42" r="' + R + '" fill="none" stroke="' + col + '" stroke-width="9" ' +
      'stroke-linecap="round" stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" ' +
      'transform="rotate(-90 42 42)"></circle>' +
      '<text x="42" y="47" text-anchor="middle" class="ring-n" fill="var(--ink)">' + Math.round(pct) + '%</text>' +
      '</svg>';
  }

  /* Six dots per track — the pipeline as a progress bar you can read at a
     glance across the whole record, which is the thing a per-song list of
     status pills never quite shows. */
  function trackMap(tracks) {
    var stages = ['idea', 'demo', 'tracking', 'mixing', 'mastering', 'released'];
    var h = '<div class="trackmap">';
    tracks.slice().sort(function (a, b) {
      return (STAGE_WEIGHT[b.status] || 0) - (STAGE_WEIGHT[a.status] || 0);
    }).forEach(function (s) {
      h += '<div class="track"><span class="track-name">' + esc(s.title || 'Untitled') + '</span><span class="dots">';
      stages.forEach(function (st) {
        var on = atLeast(s, st);
        h += '<span class="dot-stage' + (on ? ' on' : '') + '" title="' + esc(statusLabel(st)) + '"></span>';
      });
      h += '</span><span class="track-stage">' + esc(statusLabel(s.status)) + '</span></div>';
    });
    return h + '</div>';
  }

  function albumBoard(r) {
    var tracks = albumTracks(r);
    var pct = albumProgress(r) * 100;
    var stones = albumMilestones(r);
    var got = stones.filter(function (m) { return m.done; }).length;
    var obj = albumObjective(r);
    var tasks = albumTasks(r).filter(function (t) { return !t.done; })
      .sort(function (a, b) {
        if (isYMD(a.due) !== isYMD(b.due)) return isYMD(a.due) ? -1 : 1;
        return a.due < b.due ? -1 : 1;
      });
    var d = daysUntil(r.target);

    var h = '<div class="card quest">';

    h += '<div class="quest-top">' + progressRing(pct) +
      '<div class="song-grow">' +
      '<div class="row" style="gap:9px">' +
      '<span class="pill pill-album">Album Mode</span>' +
      '<b class="quest-title">' + esc(r.title || 'Untitled') + '</b>' +
      '</div>' +
      '<div class="hint" style="margin-top:3px">' +
      plural(tracks.length, 'track', 'tracks') + ' · ' + got + ' of ' + stones.length + ' milestones' +
      (r.target ? ' · ' + (d === null ? '' : (d < 0 ? (-d) + ' days past target' :
        (d === 0 ? 'target is today' : plural(d, 'day', 'days') + ' to target'))) : '') +
      '</div></div>' +
      '<button class="btn btn-sm" data-act="open-release" data-id="' + esc(r.id) + '">Open release</button>' +
      '</div>';

    h += '<div class="objective">' +
      '<div class="obj-tag">' + esc(obj.tag) + '</div>' +
      '<div class="obj-title">' + esc(obj.title) + '</div>' +
      '<div class="obj-why">' + esc(obj.why) + '</div>' +
      '</div>';

    h += '<div class="subhead">The record</div>' + trackMap(tracks);

    h += '<div class="subhead">Milestones</div><div class="stones">';
    stones.forEach(function (m) {
      h += '<div class="stone' + (m.done ? ' got' : '') + '">' +
        '<span class="stone-mark">' + (m.done ? '&#10003;' : '&#9679;') + '</span>' +
        '<span class="song-grow"><span class="stone-label">' + esc(m.label) + '</span>' +
        '<span class="stone-hint">' + esc(m.hint) + '</span></span></div>';
    });
    h += '</div>';

    h += '<div class="subhead">What is left' + (tasks.length ? ' — ' + tasks.length : '') + '</div>';
    if (!tasks.length) {
      h += '<div class="hint">No open tasks on this record.</div>';
    } else {
      tasks.slice(0, 8).forEach(function (t) { h += taskRow(t, true); });
      if (tasks.length > 8) h += '<div class="hint" style="margin-top:8px">' + (tasks.length - 8) + ' more.</div>';
    }

    return h + '</div>';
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

    /* When a record is in Album Mode it leads, because that is the entire
       point of turning it on. Everything else keeps its place underneath. */
    var album = albumRelease();
    if (album) h += albumBoard(album);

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

  var PIN_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14l-1.7-4.3a2 2 0 0 1-.3-1V4H7v7.7a2 2 0 0 1-.3 1z"/></svg>';

  var CAMERA_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>' +
    '<circle cx="12" cy="13" r="4"/></svg>';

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
    h += '<div class="subhead">Files' + (files.length ? ' — ' + files.length : '') +
      (vault.files.length ? '<button class="btn btn-sm" style="margin-left:auto" data-act="find-files" data-id="' +
        esc(s.id) + '">Search the folder…</button>' : '') + '</div>';
    if (!vault.handle) {
      h += '<div class="hint">No folder linked yet. <button class="btn btn-sm" data-view="settings">Link one</button></div>';
    } else if (!files.length) {
      h += '<div class="hint">Nothing in the vault matches this title. Remix matches on the title, so a file ' +
        'named after this song — anywhere in the folder — will show up here. If it is named something else, ' +
        'search the folder and attach it by hand.</div>';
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

  /* ---------- notepad ----------

     Capture first, organise never. The whole point is that an idea arrives
     while you are doing something else, and the cost of writing it down has
     to be near zero — one box, always on the same screen, no title required
     and no decision about where it belongs.

     Notes autosave as you type rather than on blur like every other field in
     the app. A half-typed expense is an inconvenience; a half-typed verse
     that vanished because the tab closed is the reason people stop trusting
     software with their writing. */

  function noteCard(n) {
    var open = !!ui.openNotes[n.id];
    var words = wordCount(n.body);
    var lines = lineCount(n.body);
    var song = n.songId ? songById(n.songId) : null;

    var meta = [timeAgo(n.updatedAt)];
    if (words) meta.push(plural(words, 'word', 'words'));
    if (lines > 1) meta.push(lines + ' lines');
    if (song) meta.push('→ ' + esc(song.title || 'Untitled'));

    var h = '<div class="note-card' + (open ? ' open' : '') + (n.pinned ? ' pinned' : '') + '">';

    h += '<div class="note-head">' +
      '<button class="note-open" data-act="toggle-note" data-id="' + esc(n.id) + '" ' +
      'aria-expanded="' + (open ? 'true' : 'false') + '">' +
      '<span class="caret">&#9654;</span>' +
      '<span class="song-grow">' +
      '<span class="note-title">' + esc(noteLabel(n)) + '</span>' +
      '<span class="song-meta">' + meta.join('<span>·</span>') + '</span>' +
      '</span></button>' +
      '<button class="btn-pin' + (n.pinned ? ' on' : '') + '" data-act="pin-note" data-id="' + esc(n.id) + '" ' +
      'title="' + (n.pinned ? 'Unpin' : 'Pin to the top') + '" aria-pressed="' + (n.pinned ? 'true' : 'false') + '">' +
      PIN_ICON + '</button>' +
      '</div>';

    if (!open) {
      var peek = String(n.body || '').split('\n').filter(function (l) { return l.trim(); }).slice(1, 3).join(' / ');
      if (peek) h += '<div class="note-peek">' + esc(peek.length > 110 ? peek.slice(0, 110) + '…' : peek) + '</div>';
      return h + '</div>';
    }

    h += '<div class="note-body">' +
      '<input class="inp bordered note-title-input" data-note="' + esc(n.id) + '" data-nfield="title" ' +
      'value="' + esc(n.title) + '" placeholder="Title (optional)">' +
      '<textarea class="inp bordered note-text" data-note="' + esc(n.id) + '" data-nfield="body" ' +
      'placeholder="Write.">' + esc(n.body) + '</textarea>' +
      '<div class="row" style="margin-top:10px">' +
      '<span class="hint" data-nstat="' + esc(n.id) + '">' + plural(words, 'word', 'words') + ' · ' + lines + ' lines</span>' +
      '<span class="saved" data-nsaved="' + esc(n.id) + '"></span>' +
      '<span class="spacer"></span>';

    if (song) {
      h += '<button class="btn btn-sm" data-act="open-note-song" data-id="' + esc(n.id) + '">Open ' +
        esc(song.title || 'the song') + '</button>' +
        '<button class="btn btn-sm" data-act="unlink-note" data-id="' + esc(n.id) + '">Unlink</button>';
    } else {
      h += '<button class="btn btn-sm btn-primary" data-act="note-to-song" data-id="' + esc(n.id) + '">Turn into a song</button>';
    }

    h += '<button class="btn-icon" data-act="del-note" data-id="' + esc(n.id) + '" ' +
      'title="Delete note" aria-label="Delete note">&#10005;</button>' +
      '</div></div>';

    return h + '</div>';
  }

  function viewNotepad() {
    var h = head('Notepad', '<span class="hint">' + plural(state.notes.length, 'note', 'notes') + '</span>');

    h += '<div class="card"><h2>New note</h2>' +
      '<input class="inp bordered" id="new-note-title" placeholder="Title — or skip it and just write">' +
      '<textarea class="inp bordered note-text" id="new-note-body" style="margin-top:8px" ' +
      'placeholder="A bar, a hook, a whole verse. Whatever turned up."></textarea>' +
      '<div class="row" style="margin-top:10px">' +
      '<span class="hint">Ctrl+Enter saves it.</span><span class="spacer"></span>' +
      '<button class="btn btn-primary" data-act="add-note">Save note</button>' +
      '</div></div>';

    if (!state.notes.length) {
      return h + '<div class="card"><div class="empty">Nothing written down yet. This is the place ' +
        'for the stuff that is not a song yet — a line you thought of on the bus, a title, ' +
        'four bars with no home. Turn one into a song whenever it earns it.</div></div>';
    }

    /* Four is where a stack stops being scannable. Below that the search box
       is furniture. */
    if (state.notes.length > 3) {
      h += '<div class="row" style="margin-bottom:14px">' +
        '<input class="inp bordered" id="note-q" placeholder="Search your writing…" ' +
        'value="' + esc(ui.noteQuery) + '" style="max-width:280px">' +
        '<span class="spacer"></span></div>';
    }

    var q = squash(ui.noteQuery);
    var list = state.notes.filter(function (n) {
      if (!q) return true;
      return squash(n.title + ' ' + n.body).indexOf(q) >= 0;
    });

    /* Pinned first, then most recently touched — a notepad is a stack, not a
       filing cabinet. */
    list.sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    if (!list.length) {
      return h + '<div class="card"><div class="empty">Nothing matches that.</div></div>';
    }

    list.forEach(function (n) { h += noteCard(n); });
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

    var album = albumRelease();
    var filters = ['open', 'all', 'done'];
    if (album) filters.push('album');

    h += '<div class="row" style="margin-bottom:14px">' +
      filters.map(function (f) {
        var label = f === 'open' ? 'Open' : (f === 'all' ? 'Everything' :
          (f === 'done' ? 'Done' : 'Only ' + (album.title || 'the album')));
        return '<button class="chip' + (f === 'album' ? ' chip-album' : '') +
          '" data-act="filter-tasks" data-id="' + f + '" aria-pressed="' +
          (ui.taskFilter === f ? 'true' : 'false') + '">' + esc(label) + '</button>';
      }).join('') + '</div>';

    /* The album filter can outlive the mode being switched off, which would
       otherwise leave the screen empty with no obvious way back. */
    if (ui.taskFilter === 'album' && !album) ui.taskFilter = 'open';

    var albumIds = {};
    if (album) albumTasks(album).forEach(function (t) { albumIds[t.id] = 1; });

    var list = state.tasks.filter(function (t) {
      if (ui.taskFilter === 'open') return !t.done;
      if (ui.taskFilter === 'done') return t.done;
      if (ui.taskFilter === 'album') return !t.done && albumIds[t.id];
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

    /* --- album mode --- */
    var n = albumTracks(r).length;
    var can = canAlbumMode(r);
    h += '<div class="subhead">Album Mode</div>';
    if (can || r.albumMode) {
      h += '<div class="row">' +
        '<label class="switch" style="gap:8px">' +
        '<input type="checkbox" data-act="toggle-album" data-id="' + esc(r.id) + '"' +
        (r.albumMode ? ' checked' : '') + '>' +
        '<span class="switch-track"></span></label>' +
        '<span class="hint">' + (r.albumMode
          ? 'On. The quest board is at the top of Studio.'
          : 'Turn it on to put this record\'s quest board at the top of Studio.') + '</span></div>';
      if (r.albumMode && !can) {
        h += '<div class="note note-warn" style="margin-top:10px"><div>' +
          'This record is down to ' + plural(n, 'track', 'tracks') + '. Album Mode needs ' + ALBUM_MIN_TRACKS +
          ' to switch on, but it is staying on rather than vanishing mid-project.</div></div>';
      }
    } else {
      h += '<div class="hint">Unlocks at ' + ALBUM_MIN_TRACKS + ' tracks — ' +
        (n ? 'this one has ' + n + '. ' + plural(ALBUM_MIN_TRACKS - n, 'more track', 'more tracks') + ' to go.'
           : 'nothing is attached yet.') +
        ' Below that, a board telling you what to work on is just decoration.</div>';
    }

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

  /* ---------- taxes ----------

     The question this answers is not "what did I spend" — the tiles above
     already do that. It is "which of these can I actually prove", which is
     the only version of the question that matters in April. */

  function taxYears() {
    var ys = {};
    state.expenses.forEach(function (e) { if (e.date) ys[e.date.slice(0, 4)] = 1; });
    state.income.forEach(function (e) { if (e.date) ys[e.date.slice(0, 4)] = 1; });
    var out = Object.keys(ys).sort().reverse();
    return out;
  }

  function taxSection() {
    var years = taxYears();
    if (!years.length) return '';
    var year = years.indexOf(ui.taxYear) >= 0 ? ui.taxYear : years[0];

    var exp = state.expenses.filter(function (e) { return (e.date || '').slice(0, 4) === year; });
    var inc = state.income.filter(function (e) { return (e.date || '').slice(0, 4) === year; });
    var withShot = exp.filter(function (e) { return receiptsFor(e.id).length > 0; });
    var missing = exp.filter(function (e) { return receiptsFor(e.id).length === 0; });
    var spent = sum(exp, function (e) { return e.amount; });
    var proven = sum(withShot, function (e) { return e.amount; });
    var pct = spent ? Math.round((proven / spent) * 100) : 0;

    var h = '<div class="section-title">Taxes</div><div class="card">';

    h += '<div class="row" style="margin-bottom:14px">' +
      years.map(function (y) {
        return '<button class="chip" data-act="tax-year" data-id="' + esc(y) + '" aria-pressed="' +
          (y === year ? 'true' : 'false') + '">' + esc(y) + '</button>';
      }).join('') +
      '<span class="spacer"></span>' +
      '<button class="btn btn-sm" data-act="export-tax" data-id="' + esc(year) + '">Export ' + esc(year) + ' summary</button>' +
      '</div>';

    h += '<div class="grid grid-4" style="margin-bottom:14px">' +
      tile('Deductible', money0(spent), plural(exp.length, 'receipt', 'receipts') + ' logged') +
      tile('Income', money0(sum(inc, function (e) { return e.amount; })), plural(inc.length, 'payment', 'payments')) +
      tile('With a photo', pct + '%', money0(proven) + ' of ' + money0(spent),
        pct === 100 ? 'pos' : (pct < 50 ? 'neg' : '')) +
      tile('No photo', String(missing.length), missing.length ? 'worth ' + money0(spent - proven) : 'all covered',
        missing.length ? 'neg' : 'pos') +
      '</div>';

    var cats = byCategory(exp, 'cat');
    if (cats.length) {
      h += '<div class="table-wrap"><table class="stack"><thead><tr><th>Category</th>' +
        '<th class="num">Spent</th><th class="num">Receipts</th><th class="num">With photo</th></tr></thead><tbody>';
      cats.forEach(function (c) {
        var rows = exp.filter(function (e) { return (e.cat || 'Other') === c.label; });
        var shot = rows.filter(function (e) { return receiptsFor(e.id).length > 0; }).length;
        h += '<tr><td data-label="Category">' + esc(c.label) + '</td>' +
          '<td class="num" data-label="Spent">' + money0(c.value) + '</td>' +
          '<td class="num" data-label="Receipts">' + rows.length + '</td>' +
          '<td class="num ' + (shot === rows.length ? 'pos' : '') + '" data-label="With photo">' +
          shot + ' of ' + rows.length + '</td></tr>';
      });
      h += '</tbody></table></div>';
    }

    if (missing.length) {
      h += '<div class="subhead">Missing a photo</div>';
      missing.slice(0, 10).forEach(function (e) {
        h += '<div class="file">' +
          '<div class="song-grow"><div class="file-name">' + esc(e.payee || 'No name') + '</div>' +
          '<div class="file-path">' + esc(e.date) + ' · ' + esc(e.cat) + '</div></div>' +
          '<span class="file-size">' + money(e.amount) + '</span>' +
          '<button class="btn btn-sm btn-primary" data-act="receipts" data-id="' + esc(e.id) + '">Add photo</button>' +
          '</div>';
      });
      if (missing.length > 10) h += '<div class="hint" style="margin-top:8px">…and ' + (missing.length - 10) + ' more.</div>';
    }

    return h + '</div>';
  }

  /* A CSV rather than a PDF, because a CSV opens in whatever your accountant
     already uses and needs no library to produce. The photos themselves are
     already files in the receipts folder — this is the index to them. */
  function exportTaxYear(year) {
    var rows = [['Date', 'Payee', 'Category', 'Release', 'Song', 'Amount', 'Receipt photo']];
    state.expenses.filter(function (e) { return (e.date || '').slice(0, 4) === year; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; })
      .forEach(function (e) {
        var shots = receiptsFor(e.id);
        rows.push([e.date, e.payee, e.cat,
          e.releaseId ? releaseTitle(e.releaseId) : '',
          e.songId ? songTitle(e.songId) : '',
          String(num(e.amount).toFixed(2)),
          shots.length ? shots.map(function (r) { return r.store === 'disk' ? r.path : r.name + ' (in app)'; }).join('; ') : 'MISSING']);
      });

    var csv = rows.map(function (r) {
      return r.map(function (c) {
        var v = String(c == null ? '' : c);
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(',');
    }).join('\r\n');

    var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'remix-taxes-' + year + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Exported ' + year + ' to your downloads.');
  }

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

    /* --- taxes --- */
    h += taxSection();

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
        '<td class="td-act">' +
        (isExp ? '<button class="btn-shot' + (receiptsFor(e.id).length ? ' has' : '') +
          '" data-act="receipts" data-id="' + esc(e.id) + '" title="Receipt photos" aria-label="Receipt photos">' +
          CAMERA_ICON + (receiptsFor(e.id).length > 1 ? '<b>' + receiptsFor(e.id).length + '</b>' : '') +
          '</button>' : '') +
        '<button class="btn-icon" data-act="del-entry" data-kind="' + row.kind + '" data-id="' + esc(e.id) +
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
    if (vault.scanning) {
      dot = 'dot-warn';
      stateLine = vault.phase === 'reading'
        ? 'Reading details… ' + vault.counted + ' of ' + vault.total
        : 'Listing… ' + vault.counted + ' files so far';
    }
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

  function receiptsCard() {
    var h = '<div class="card"><h2>Receipts folder</h2>';
    var n = state.receipts.length;
    var inApp = state.receipts.filter(function (r) { return r.store === 'app'; }).length;

    if (!vault.supported) {
      h += '<p class="sub">Receipt photos are being kept inside the app and travel in your backup export. ' +
        'Writing them to a folder as real files needs Chrome or Edge over ' +
        '<span class="mono">http://localhost</span>.</p>';
      h += '<div class="hint">' + plural(n, 'photo', 'photos') + ' stored.</div>';
      return h + '</div>';
    }

    h += '<p class="sub">This is the <b>only</b> folder Remix ever writes to. Photos land in ' +
      '<span class="mono">&lt;folder&gt;/&lt;year&gt;/&lt;release&gt;/</span> as real JPEGs — files that outlive this ' +
      'browser and that an accountant can open. Your music folder is opened read-only and is unaffected by this.</p>';

    if (!receipts.handle) {
      h += '<button class="btn btn-primary" data-act="link-receipts">Choose receipts folder…</button>';
      if (inApp) {
        h += '<div class="note" style="margin-top:12px"><div>' + plural(inApp, 'photo is', 'photos are') +
          ' currently stored inside the app. They stay readable, and they are included in your backup export — ' +
          'but clearing site data would take them. Linking a folder writes new photos to disk.</div></div>';
      }
      return h + '</div>';
    }

    var dot = receipts.perm === 'granted' ? 'dot-on' : 'dot-warn';
    h += '<div class="vault-state"><span class="dot ' + dot + '"></span><b>' + esc(receipts.name) + '</b>' +
      '<span class="hint">' + (receipts.perm === 'granted'
        ? plural(n, 'photo', 'photos') + ' filed'
        : 'needs permission again this session') + '</span></div>';

    if (receipts.error) {
      h += '<div class="note note-warn" style="margin-top:12px"><div><b>Last write failed.</b><br>' +
        esc(receipts.error) + '</div></div>';
    }

    h += '<div class="row" style="margin-top:14px">';
    if (receipts.perm !== 'granted') {
      h += '<button class="btn btn-primary" data-act="reconnect-receipts">Reconnect folder</button>';
    }
    h += '<button class="btn" data-act="link-receipts">Choose a different folder…</button>' +
      '<button class="btn btn-danger" data-act="forget-receipts">Unlink</button></div>';

    if (inApp) {
      h += '<div class="hint" style="margin-top:12px">' + plural(inApp, 'older photo is', 'older photos are') +
        ' still stored inside the app from before this folder was linked. They keep working.</div>';
    }
    return h + '</div>';
  }

  function syncCard() {
    var cfg = syncConfig();
    var last = cfg.at ? new Date(cfg.at).toLocaleString('en-US',
      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;

    var h = '<div class="card"><h2>Sync to your other devices</h2>' +
      '<p class="sub" style="margin-bottom:14px">Pick a passphrase and enter the same one on your phone. ' +
      'Your catalog is encrypted on this device before it goes anywhere, so the store in the middle holds ' +
      'a block of random bytes and no idea whose it is. There is no account and no email.</p>';

    if (inDemo()) {
      h += '<div class="note note-warn"><div><b>Not while the sample catalog is loaded.</b> ' +
        'Syncing now would push a fictional artist to your other devices. Leave the sample first.</div></div>';
    }

    h += '<div class="row">' +
      '<label class="field" style="margin:0;flex:2;min-width:210px"><span>Passphrase</span>' +
      '<input class="inp bordered" id="s-passphrase" type="password" autocomplete="off" ' +
      'placeholder="four or more words you will remember" value="' + esc(cfg.pass || '') + '"></label>' +
      '<label class="field" style="margin:0;flex:2;min-width:210px"><span>Sync address</span>' +
      '<input class="inp bordered" id="s-endpoint" autocomplete="off" ' +
      'placeholder="https://…workers.dev" value="' + esc(cfg.endpoint || '') + '"></label>' +
      '</div>' +
      '<div class="row" style="margin-top:4px">' +
      '<button class="btn btn-primary" data-act="sync-now"' + (inDemo() ? ' disabled' : '') + '>Sync now</button>' +
      (cfg.endpoint || cfg.pass ? '<button class="btn" data-act="sync-forget">Forget on this device</button>' : '') +
      '<span class="spacer"></span>' +
      '<span class="hint" id="sync-status">' + (last ? 'Last synced ' + esc(last) : 'Not synced yet') + '</span>' +
      '</div>';

    h += '<div class="note note-warn" style="margin-top:14px"><div>' +
      '<b>The passphrase is the only key and nobody else has a copy.</b> Forget it and the synced catalog ' +
      'cannot be recovered by you, by the host, or by anyone — that is the point of it, and it is also ' +
      'the risk. Write it down somewhere real.</div></div>';

    h += '<div class="hint" style="margin-top:12px"><b>What does not travel:</b> receipt photos, and which ' +
      'folder your music is in. Photos stay on the device that took them — the expense still syncs, and the ' +
      'other device marks it as having a photo elsewhere. Each device links its own music folder, because a ' +
      'folder handle means nothing on another machine.</div>';

    h += '<div class="hint" style="margin-top:8px">No sync address yet? <b>SYNC-SETUP.md</b> in the project ' +
      'folder sets one up in about ten minutes — free, no card, no command line. One address serves both ' +
      'Remix and Cense.</div>';

    return h + '</div>';
  }

  function viewSettings() {
    var h = head('Settings');

    h += vaultCard();

    h += receiptsCard();

    h += '<div class="card"><h2>Who this is</h2>' +
      '<label class="field" style="max-width:340px"><span>Artist or band name</span>' +
      '<input class="inp" data-kind="settings" data-field="artist" value="' + esc(state.artist) + '" placeholder="shows on the dashboard"></label>' +
      '</div>';

    h += syncCard();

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

    /* Six tracks on the EP exactly, so the sample shows Album Mode switched on
       rather than describing a screen nobody can reach. */
    var rel = { id: 'rel1', title: 'Low Ceilings', type: 'EP', target: shift(52), budget: 4200,
                notes: 'Six tracks. Distributor wants masters two weeks before the date.',
                done: false, albumMode: true, created: shift(-90) };
    var rel2 = { id: 'rel2', title: 'Paper Thin', type: 'Single', target: shift(-40), budget: 900,
                 notes: 'Out already. Made most of it back on sync.',
                 done: true, albumMode: false, created: shift(-160) };
    d.releases = [rel, rel2];

    var songs = [
      ['s1', 'Blue Hour', 'mixing', '92', 'F minor', 'Dea on keys', 'rel1'],
      ['s2', 'Low Ceilings', 'tracking', '104', 'A minor', 'live drums booked', 'rel1'],
      ['s3', 'Static on the Line', 'demo', '128', 'C major', '', 'rel1'],
      ['s4', 'Nothing Doing', 'idea', '', '', '', 'rel1'],
      ['s5', 'Paper Thin', 'released', '86', 'D minor', 'prod. Kite', 'rel2'],
      ['s6', 'Second Winter', 'mastering', '74', 'G minor', 'Ruiz mixing', 'rel1'],
      ['s7', 'Halfway Home', 'tracking', '98', 'B flat', 'horns on Thursday', 'rel1']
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

    d.notes = [
      { id: 'nt1', title: 'Bridge for Static', pinned: true,
        body: 'the line goes dead but the light stays on\nsomebody talking, everybody gone\n\n— too many syllables in the second one, cut "everybody"',
        songId: '', created: shift(-4), updatedAt: Date.now() - 5400000 },
      { id: 'nt2', title: '', pinned: false,
        body: 'title idea: LOW CEILINGS AND HIGH RENT\nprobably too on the nose. park it.',
        songId: '', created: shift(-11), updatedAt: Date.now() - 190000000 },
      { id: 'nt3', title: 'Verse nobody has a home for', pinned: false,
        body: 'I keep the receipts in a shoebox\nlike that proves I was ever here\ncounting out the quiet in the doorway\nwaiting on a better year',
        songId: '', created: shift(-26), updatedAt: Date.now() - 900000000 }
    ];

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
    ui.searchSong = '';
    ui.receiptFor = '';
    /* Every thumbnail in that dialog pinned a decoded image in memory. A few
       dozen receipts is tens of megabytes to leave lying around. */
    modalURLs.forEach(function (u) { URL.revokeObjectURL(u); });
    modalURLs = [];
  }

  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3800);
  }

  /* ---------- file search ----------

     The title matcher handles the tidy case. This handles the real one: ten
     thousand files, half of them called bounce_3.wav, and a song whose folder
     nobody named after it. Attaching by hand writes to fileLinks, which
     outranks the matcher permanently for that path. */

  var FILE_RESULTS = 60;

  function searchFiles(q) {
    var sq = squash(q);
    if (!sq) {
      /* No query: the most recently touched files, because the thing you are
         looking for is usually the thing you just bounced. */
      return vault.files.slice().sort(function (a, b) { return b.mtime - a.mtime; }).slice(0, FILE_RESULTS);
    }
    var hits = [];
    for (var i = 0; i < vault.files.length && hits.length < FILE_RESULTS; i++) {
      if (vault.files[i].sq.indexOf(sq) >= 0) hits.push(vault.files[i]);
    }
    return hits;
  }

  function fileSearchResults(songId, q) {
    var rows = searchFiles(q);
    if (!rows.length) return '<div class="empty">Nothing matches that.</div>';

    var total = squash(q)
      ? vault.files.filter(function (f) { return f.sq.indexOf(squash(q)) >= 0; }).length
      : vault.files.length;

    var h = '';
    rows.forEach(function (f) {
      var owner = songForFile(f);
      var mine = owner === songId;
      h += '<div class="file">' +
        '<span class="kind kind-' + esc(f.kind) + '">' + esc(f.kind) + '</span>' +
        '<div class="song-grow">' +
        '<div class="file-name">' + esc(f.name) + '</div>' +
        '<div class="file-path">' + esc(f.path) +
        (owner && !mine ? ' · <b>' + esc(songTitle(owner)) + '</b>' : '') + '</div>' +
        '<div data-player="' + esc(f.path) + '"></div>' +
        '</div>' +
        '<span class="file-size">' + esc(fmtSize(f.size)) + '</span>' +
        (f.audio ? '<button class="btn btn-sm" data-act="play" data-path="' + esc(f.path) + '" title="Play">' + PLAY_ICON + '</button>' : '') +
        '<button class="btn btn-sm' + (mine ? '' : ' btn-primary') + '" data-act="' +
        (mine ? 'detach-file' : 'attach-file') + '" data-path="' + esc(f.path) + '" data-id="' + esc(songId) + '">' +
        (mine ? 'Detach' : 'Attach') + '</button>' +
        '</div>';
    });

    if (total > rows.length) {
      h += '<div class="hint" style="margin-top:10px">Showing ' + rows.length + ' of ' + total +
        ' matches. Narrow the search to see the rest.</div>';
    }
    return h;
  }

  function openFileSearch(songId) {
    var s = songById(songId);
    if (!s) return;
    ui.searchSong = songId;
    showModal('<h2>Find files for &ldquo;' + esc(s.title || 'Untitled') + '&rdquo;</h2>' +
      '<p class="sub">Searching ' + plural(vault.files.length, 'file', 'files') + ' in ' + esc(vault.name) +
      '. Attaching a file overrides the title matcher for that file, permanently.</p>' +
      '<input class="inp bordered" id="file-q" placeholder="Search filenames and folders…" autocomplete="off">' +
      '<div id="file-results" style="margin-top:12px">' + fileSearchResults(songId, '') + '</div>' +
      '<div class="row row-end" style="margin-top:16px">' +
      '<button class="btn" data-act="close-modal">Done</button></div>');
    var q = document.getElementById('file-q');
    if (q) q.focus();
  }

  function refreshFileResults() {
    var box = document.getElementById('file-results');
    if (!box || !ui.searchSong) return;
    var q = document.getElementById('file-q');
    box.innerHTML = fileSearchResults(ui.searchSong, q ? q.value : '');
  }

  /* ---------- receipt photos ---------- */

  var modalURLs = [];

  function receiptModal(expenseId) {
    var exp = state.expenses.filter(function (x) { return x.id === expenseId; })[0];
    if (!exp) return '';
    var rows = receiptsFor(expenseId);

    var where = receipts.handle
      ? (receipts.perm === 'granted'
        ? 'Photos are written into <b>' + esc(receipts.name) + '</b> as real JPEGs.'
        : 'Your receipts folder needs permission again this session — until then photos are kept in the app.')
      : 'No receipts folder linked, so photos are kept inside the app and travel in your backup export. ' +
        'Linking a folder in Settings writes them to disk instead.';

    var h = '<h2>Receipts — ' + esc(exp.payee || 'this expense') + '</h2>' +
      '<p class="sub">' + esc(exp.date) + ' · ' + money(exp.amount) + ' · ' + esc(exp.cat) +
      (exp.releaseId ? ' · ' + esc(releaseTitle(exp.releaseId)) : '') + '</p>' +
      '<div class="note"><div>' + where + '</div></div>';

    if (!rows.length) {
      h += '<div class="empty">No photo attached yet.</div>';
    } else {
      h += '<div class="shots">';
      rows.forEach(function (r) {
        h += '<div class="shot">' +
          '<div class="shot-img" data-shot="' + esc(r.id) + '"><span class="hint">loading…</span></div>' +
          '<div class="shot-meta">' +
          '<span class="song-grow">' + esc(r.name) + '</span>' +
          '<span class="kind kind-' + (r.store === 'disk' ? 'master' : '') + '">' +
          (r.store === 'disk' ? 'on disk' : 'in app') + '</span>' +
          '</div>' +
          '<div class="row row-end">' +
          '<span class="hint">' + esc(fmtSize(r.size)) + '</span><span class="spacer"></span>' +
          '<button class="btn btn-sm" data-act="open-shot" data-id="' + esc(r.id) + '">Full size</button>' +
          '<button class="btn btn-sm btn-danger" data-act="del-shot" data-id="' + esc(r.id) + '">Remove</button>' +
          '</div></div>';
      });
      h += '</div>';
    }

    h += '<div class="row row-end" style="margin-top:16px">' +
      '<button class="btn btn-primary" data-act="add-shot" data-id="' + esc(expenseId) + '">Add photo…</button>' +
      '<button class="btn" data-act="close-modal">Done</button></div>';
    return h;
  }

  function openReceipts(expenseId) {
    ui.receiptFor = expenseId;
    showModal(receiptModal(expenseId));
    paintShots(expenseId);
  }

  /* Thumbnails resolve after the modal is already on screen — a receipt is
     either a disk read or an IndexedDB fetch, and blocking the dialog on a
     dozen of them would make the whole thing feel broken. */
  function paintShots(expenseId) {
    receiptsFor(expenseId).forEach(function (r) {
      receiptBlob(r).then(function (blob) {
        var slot = document.querySelector('[data-shot="' + r.id + '"]');
        if (!slot) return;
        if (!blob) {
          /* Receipt records sync between devices; the photos themselves do
             not. So the usual reason a blob is absent is that this is not the
             device that took it — which is not the same as lost, and should
             not read like it. */
          slot.innerHTML = '<span class="hint">' + (rec.store === 'disk'
            ? 'on disk — link the receipts folder on this device to see it'
            : 'photo is on the device that took it') + '</span>';
          return;
        }
        var url = URL.createObjectURL(blob);
        modalURLs.push(url);
        slot.innerHTML = '<img src="' + esc(url) + '" alt="' + esc(r.name) + '">';
      }).catch(function () {
        var slot = document.querySelector('[data-shot="' + r.id + '"]');
        if (slot) slot.innerHTML = '<span class="hint">could not be read</span>';
      });
    });
  }

  function pickReceiptPhoto(expenseId) {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    /* On a phone this offers the camera directly, which is where a receipt
       usually is at the moment you want to file it. */
    inp.setAttribute('capture', 'environment');
    inp.addEventListener('change', async function () {
      var files = [].slice.call(inp.files || []);
      if (!files.length) return;
      for (var i = 0; i < files.length; i++) await addReceipt(expenseId, files[i]);
      if (ui.receiptFor === expenseId) { showModal(receiptModal(expenseId)); paintShots(expenseId); }
    });
    inp.click();
  }

  async function openFullSize(id) {
    var rec = state.receipts.filter(function (r) { return r.id === id; })[0];
    if (!rec) return;
    var blob = await receiptBlob(rec);
    if (!blob) { toast('That photo could not be found.'); return; }
    var url = URL.createObjectURL(blob);
    modalURLs.push(url);
    window.open(url, '_blank');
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

  function addNote(focusBack) {
    var title = val('new-note-title').trim();
    var body = val('new-note-body');
    if (!title && !body.trim()) { toast('Write something first.'); return; }
    state.notes.push({
      id: uid(), title: title, body: body, songId: '', pinned: false,
      created: todayISO(), updatedAt: Date.now()
    });
    commit();
    var t = document.getElementById('new-note-title');
    var b = document.getElementById('new-note-body');
    if (t) t.value = '';
    if (b) b.value = '';
    if (focusBack && b) b.focus();
    toast('Saved.');
  }

  /* --- autosave ---
     Typing must not re-render: rebuilding the view mid-word throws the caret
     to the end of the textarea and, in a lyric, silently reorders what you
     were writing. So the state is updated in place, the counter and the
     "saved" flag are patched by hand, and localStorage is written on a short
     debounce rather than on every keystroke. */

  var noteTimers = {};

  function markSaved(id) {
    var el = document.querySelector('[data-nsaved="' + id + '"]');
    if (!el) return;
    el.textContent = 'saved';
    el.classList.add('show');
    setTimeout(function () { el.classList.remove('show'); }, 1400);
  }

  function noteInput(el) {
    var id = el.getAttribute('data-note');
    var field = el.getAttribute('data-nfield');
    var n = noteById(id);
    if (!n) return;

    n[field] = field === 'title' ? el.value.slice(0, 200) : el.value.slice(0, 60000);
    n.updatedAt = Date.now();

    if (field === 'body') {
      var stat = document.querySelector('[data-nstat="' + id + '"]');
      if (stat) {
        stat.textContent = plural(wordCount(n.body), 'word', 'words') + ' · ' + lineCount(n.body) + ' lines';
      }
    }

    clearTimeout(noteTimers[id]);
    noteTimers[id] = setTimeout(function () {
      save();
      markSaved(id);
    }, 500);
  }

  /* Anything pending has to hit storage before the tab goes, otherwise the
     last half-second of writing is the half you lose. */
  function flushNotes() {
    var any = false;
    Object.keys(noteTimers).forEach(function (id) {
      if (noteTimers[id]) { clearTimeout(noteTimers[id]); noteTimers[id] = null; any = true; }
    });
    if (any) save();
  }

  /* PBKDF2 at 310k rounds takes a noticeable moment on a phone, and the whole
     thing is a network round trip after that — so the button has to say it is
     working rather than appear dead. */
  function doSync(btn) {
    if (inDemo()) { toast('Leave the sample catalog before syncing.'); return; }
    var pass = (val('s-passphrase') || '').trim();
    var endpoint = (val('s-endpoint') || '').trim();

    if (pass.length < 8) { toast('Use a longer passphrase — four words or more.'); return; }
    if (!/^https?:\/\//.test(endpoint)) { toast('The sync address should start with https://'); return; }

    var statusEl = document.getElementById('sync-status');
    if (statusEl) statusEl.textContent = 'Working…';
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing…'; }

    flushNotes();

    runSync(pass, endpoint).then(function (report) {
      saveSyncConfig({ pass: pass, endpoint: endpoint, at: Date.now() });
      render();
      if (report.first) {
        /* The id is derived from the passphrase, so a typo does not fail to
           decrypt — it quietly addresses a different, empty bucket. Without
           this wording that looks like a successful sync that lost
           everything, which is the worst way for it to read. */
        toast('Sent — nothing was at that address yet, so this device is the master copy now. ' +
              'If you expected to find data here, the passphrase does not match the other device exactly.');
      } else if (report.gained) {
        toast('Synced — ' + plural(report.gained, 'new record', 'new records') + ' from the other device.');
      } else {
        toast('Synced. Both devices already matched.');
      }
    }).catch(function (e) {
      render();
      var msg = String(e && e.message || e);
      if (msg === 'WRONG_PASSPHRASE') {
        toast('That passphrase does not match the one used for this address.');
      } else if (msg === 'TOO_LARGE') {
        toast('Catalog is too large to sync. Export a backup instead.');
      } else if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
        toast('Could not reach the sync address. Check the URL and that you are online.');
      } else {
        toast('Sync failed: ' + msg);
      }
    });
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
      tomb(id);
      stashUndo('Deleted "' + dt.title + '".', function () {
        state.tasks.splice(Math.min(at, state.tasks.length), 0, dt);
        untomb(id);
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
      /* The song AND the tasks that went with it, or the other device sends
         the tasks back as orphans pointing at a song that no longer exists. */
      tomb(id);
      orphanTasks.forEach(function (x) { tomb(x.id); });
      stashUndo('Deleted "' + (ds.title || 'Untitled') + '"' +
        (orphanTasks.length ? ' and ' + plural(orphanTasks.length, 'task', 'tasks') : '') + '.', function () {
        state.songs.splice(Math.min(sAt, state.songs.length), 0, ds);
        orphanTasks.forEach(function (x) { state.tasks.push(x); untomb(x.id); });
        orphanExp.forEach(function (x) { x.songId = id; });
        untomb(id);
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
      /* Only the release itself. Everything that pointed at it was detached,
         not deleted, so tombstoning those would destroy them on sync. */
      tomb(id);
      stashUndo('Deleted "' + (dr.title || 'Untitled') + '". Its songs and receipts were kept.', function () {
        untomb(id);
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
      tomb(id);
      stashUndo('Deleted ' + money(de.amount) + ' — ' + (de.payee || de.source || 'no name') + '.', function () {
        var l = kind === 'exp' ? state.expenses : state.income;
        l.splice(Math.min(eAt, l.length), 0, de);
        untomb(id);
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

    else if (act === 'add-note') addNote(true);
    else if (act === 'toggle-note') {
      /* Collapsing is a save point — the debounce may still be pending and
         the textarea is about to stop existing. */
      flushNotes();
      if (ui.openNotes[id]) delete ui.openNotes[id];
      else ui.openNotes[id] = 1;
      render();
    }
    else if (act === 'pin-note') {
      var pn = noteById(id);
      if (!pn) return;
      pn.pinned = !pn.pinned;
      commit();
    }
    else if (act === 'del-note') {
      var dn = noteById(id);
      if (!dn) return;
      var nAt = state.notes.indexOf(dn);
      state.notes = state.notes.filter(function (x) { return x.id !== id; });
      delete ui.openNotes[id];
      tomb(id);
      stashUndo('Deleted "' + noteLabel(dn) + '".', function () {
        state.notes.splice(Math.min(nAt, state.notes.length), 0, dn);
        untomb(id);
      });
      commit();
    }
    else if (act === 'note-to-song') {
      var sn = noteById(id);
      if (!sn) return;
      if (!sn.title && !sn.body.trim()) { toast('Nothing in this note to make a song out of.'); return; }
      flushNotes();
      var newId = uid();
      var title = sn.title || noteLabel(sn);
      state.songs.push({
        id: newId, title: title.slice(0, 200), status: 'idea',
        bpm: '', key: '', collab: '', notes: '',
        /* The writing MOVES. Copying it would leave two lyrics that drift
           apart, and no way to tell which one you actually sang. */
        lyrics: sn.body,
        releaseId: '', created: todayISO()
      });
      var noteAt = state.notes.indexOf(sn);
      state.notes = state.notes.filter(function (x) { return x.id !== id; });
      delete ui.openNotes[id];
      matchSig = '';
      /* The note really is gone, so it needs a tombstone like any delete —
         otherwise the other device syncs it back and you have the writing
         twice, once as a note and once as a song. */
      tomb(id);
      stashUndo('"' + title + '" went back to being a note.', function () {
        state.songs = state.songs.filter(function (x) { return x.id !== newId; });
        state.notes.splice(Math.min(noteAt, state.notes.length), 0, sn);
        tomb(newId);
        untomb(id);
        matchSig = '';
      });
      ui.view = 'songs';
      ui.openSongs[newId] = 1;
      commit();
      toast('"' + title + '" is a song now — the writing moved into its lyrics.');
    }
    else if (act === 'open-note-song') {
      var on = noteById(id);
      if (!on || !on.songId) return;
      flushNotes();
      ui.view = 'songs';
      ui.openSongs[on.songId] = 1;
      render();
    }
    else if (act === 'unlink-note') {
      var un = noteById(id);
      if (!un) return;
      un.songId = '';
      commit();
    }

    else if (act === 'find-files') openFileSearch(id);
    else if (act === 'attach-file' || act === 'detach-file') {
      var p = btn.getAttribute('data-path');
      /* An empty string is not the same as absent: absent hands the file back
         to the title matcher, empty pins it to nobody. Detaching has to mean
         the second, or the matcher would immediately re-claim it. */
      state.fileLinks[p] = act === 'attach-file' ? id : '';
      save();
      refreshFileResults();
      render();
    }

    else if (act === 'receipts') openReceipts(id);
    else if (act === 'add-shot') pickReceiptPhoto(id);
    else if (act === 'open-shot') openFullSize(id);
    else if (act === 'del-shot') {
      var forExp = ui.receiptFor;
      removeReceipt(id).then(function () {
        if (forExp && ui.receiptFor === forExp) { showModal(receiptModal(forExp)); paintShots(forExp); }
      });
    }
    else if (act === 'link-receipts') linkReceiptsFolder();
    else if (act === 'reconnect-receipts') reconnectReceipts();
    else if (act === 'forget-receipts') forgetReceiptsFolder();

    else if (act === 'sync-now') doSync(btn);
    else if (act === 'sync-forget') {
      saveSyncConfig({});
      render();
      toast('Sync details cleared from this device. Nothing stored was deleted.');
    }

    else if (act === 'tax-year') { ui.taxYear = id; render(); }
    else if (act === 'export-tax') exportTaxYear(id);

    else if (act === 'toggle-album') {
      var ar = releaseById(id);
      if (!ar) return;
      if (!ar.albumMode && !canAlbumMode(ar)) {
        btn.checked = false;
        toast('Album Mode needs ' + ALBUM_MIN_TRACKS + ' tracks on the release.');
        return;
      }
      /* One board at a time. Two records both claiming to be "the" focus is
         the opposite of what this mode is for. */
      if (!ar.albumMode) {
        state.releases.forEach(function (o) { if (o.id !== ar.id) o.albumMode = false; });
      }
      ar.albumMode = !ar.albumMode;
      commit();
      toast(ar.albumMode ? 'Album Mode on. The board is at the top of Studio.' : 'Album Mode off.');
    }
    else if (act === 'open-release') {
      ui.view = 'releases';
      ui.openReleases[id] = 1;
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
      /* Tombstone every id before clearing, or the next sync treats this
         device as the empty one and the other device cheerfully sends the
         whole catalog back. Erasing has to mean erasing everywhere. */
      var graves = {};
      ['songs', 'notes', 'releases', 'tasks', 'expenses', 'income', 'receipts'].forEach(function (k) {
        (state[k] || []).forEach(function (row) { if (row && row.id) graves[row.id] = Date.now(); });
      });
      Object.keys(state.deleted || {}).forEach(function (k) {
        if (!graves[k]) graves[k] = state.deleted[k];
      });
      state = blankState();
      state.deleted = graves;
      ui.openSongs = {};
      ui.openReleases = {};
      ui.openNotes = {};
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
    /* Leaving a note field is a save point: the debounce may still be
       pending, and blur is the last moment we are certain the text exists. */
    if (el.getAttribute && el.getAttribute('data-note')) { flushNotes(); return; }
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

    /* Ctrl+Enter commits the capture box without reaching for the mouse.
       Plain Enter has to stay a newline — it is a lyric. */
    if ((e.ctrlKey || e.metaKey) && (el.id === 'new-note-body' || el.id === 'new-note-title')) {
      e.preventDefault();
      addNote(true);
      return;
    }

    if (el.tagName === 'TEXTAREA') return;
    if (el.getAttribute('data-note')) return;   /* a note title is not a form to submit */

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
    /* Note fields autosave in place and must never reach render(). */
    if (e.target.getAttribute && e.target.getAttribute('data-note')) { noteInput(e.target); return; }
    if (e.target.id === 'note-q') {
      ui.noteQuery = e.target.value;
      render();
      return;
    }
    if (e.target.id !== 'song-q') return;
    ui.songQuery = e.target.value;
    render();
  }

  /* ---------- render ---------- */

  function render() {
    var hold = focusKey();

    viewEl.innerHTML = loadWarning() + demoBanner() + undoBanner() + (
      ui.view === 'songs' ? viewSongs() :
      ui.view === 'notepad' ? viewNotepad() :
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
    flushNotes();          /* navigating away is a save point */
    ui.view = b.getAttribute('data-view');
    render();
  });

  /* The last line you typed must survive the tab closing. pagehide fires on
     close, navigation and the phone backgrounding the browser, which is more
     of those cases than beforeunload catches. */
  window.addEventListener('pagehide', flushNotes);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushNotes();
  });

  viewEl.addEventListener('click', onClick);
  viewEl.addEventListener('change', onChange);
  viewEl.addEventListener('input', onInput);
  viewEl.addEventListener('keydown', onKey);
  modalEl.addEventListener('click', function (e) {
    if (e.target === modalEl) { pendingImport = null; closeModal(); return; }
    onClick(e);
  });
  /* The file search filters as you type, and must not go through render() —
     that rebuilds the view behind the dialog, not the dialog. */
  modalEl.addEventListener('input', function (e) {
    if (e.target.id === 'file-q') refreshFileResults();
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
