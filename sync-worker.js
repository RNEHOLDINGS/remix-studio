/* ---------------------------------------------------------------
   Sync — Cloudflare Worker

   A dumb safe. It stores a block of bytes under a name it was given
   and hands the same bytes back to whoever asks for that name. It
   cannot read them: the contents are encrypted with AES-GCM on the
   device before they are sent, and the key never leaves the device.

   What this Worker knows about you: nothing. No account, no email,
   no name, no password. The id is a PBKDF2 hash of a passphrase it
   never sees, so it cannot be worked backwards into one cheaply.

   ONE DEPLOYMENT SERVES EVERY APP. Each app salts its passphrase with
   its own name before deriving the id, so Cense and Remix land on
   different ids even when you use the identical passphrase for both,
   and neither can read the other's bucket. That means one Cloudflare
   setup instead of one per app.

   Setup instructions are in SYNC-SETUP.md.
   --------------------------------------------------------------- */

/* Only these origins may call it. Narrow on purpose — an open endpoint
   is free storage for anyone who finds it. Both apps are served from the
   same github.io origin; the localhost ports are for development. */
const ALLOWED = [
  'https://rneholdings.github.io',
  'http://localhost:8123',   /* Cense */
  'http://localhost:8124'    /* Remix */
];

const MAX_BYTES = 2 * 1024 * 1024;   /* ~2 MB, far above a real budget */
const ID_RE = /^[a-f0-9]{64}$/;      /* exactly what deriveSync produces */

function cors(origin) {
  const allow = ALLOWED.indexOf(origin) !== -1 ? origin : ALLOWED[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function reply(body, status, origin, type) {
  return new Response(body, {
    status: status,
    headers: Object.assign({
      'Content-Type': type || 'application/json',
      'Cache-Control': 'no-store'
    }, cors(origin))
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors(origin) });
    }

    const match = url.pathname.match(/^\/s\/([a-f0-9]+)$/);
    if (!match) return reply('{"error":"not found"}', 404, origin);

    const id = match[1];
    /* Reject anything that is not the exact shape the app produces, so the
       store cannot be used as a general-purpose pastebin. */
    if (!ID_RE.test(id)) return reply('{"error":"bad id"}', 400, origin);

    /* STORE is the name to use for a new setup. CENSE is still accepted so an
       earlier deployment keeps working without being rebound. */
    const kv = env.STORE || env.CENSE;
    if (!kv) {
      return reply('{"error":"no KV binding — bind a namespace as STORE"}', 500, origin);
    }

    if (request.method === 'GET') {
      const blob = await kv.get(id);
      if (!blob) return reply('{"error":"empty"}', 404, origin);
      return reply(blob, 200, origin);
    }

    if (request.method === 'PUT') {
      const body = await request.text();
      if (body.length > MAX_BYTES) return reply('{"error":"too large"}', 413, origin);

      /* Confirm it is the envelope the app writes, and nothing else. The
         ciphertext itself stays opaque — this only checks the shape. */
      let parsed;
      try { parsed = JSON.parse(body); } catch (e) {
        return reply('{"error":"not json"}', 400, origin);
      }
      if (!parsed || typeof parsed.iv !== 'string' || typeof parsed.ct !== 'string' ||
          !/^[a-f0-9]{24}$/.test(parsed.iv) || !/^[a-f0-9]+$/.test(parsed.ct)) {
        return reply('{"error":"not a sync blob"}', 400, origin);
      }

      await kv.put(id, body);
      return reply('{"ok":true}', 200, origin);
    }

    return reply('{"error":"method not allowed"}', 405, origin);
  }
};
