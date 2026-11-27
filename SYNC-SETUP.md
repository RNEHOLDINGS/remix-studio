# Setting up sync

About ten minutes, free, no card, no command line. Everything below happens in
a browser.

You are creating somewhere for your apps to leave an encrypted block of bytes.
It never sees your passphrase and cannot read what it stores.

**One setup serves both Cense and Remix.** Each app salts your passphrase with
its own name before working out where to put things, so the same passphrase
lands on two different buckets and neither app can read the other's.

---

## 1. Make a Cloudflare account

<https://dash.cloudflare.com/sign-up> — email and a password. No card.

## 2. Create the storage

In the left sidebar: **Storage & Databases → KV → Create a namespace**.

Name it **`sync`**. Create.

## 3. Create the Worker

Left sidebar: **Compute (Workers) → Create → Start with Hello World → Deploy**.

Give it a name you will recognise, like `rne-sync`. Deploy the placeholder as-is;
you are about to replace it.

## 4. Paste in the code

On the Worker's page: **Edit code**.

Delete everything in the editor. Open **`sync-worker.js`** from this folder,
copy all of it, paste it in. **Deploy**.

## 5. Connect the storage to the Worker

Back on the Worker: **Settings → Bindings → Add → KV namespace**.

| Field | Value |
|---|---|
| Variable name | **`STORE`** — exactly this, capitals included |
| KV namespace | `sync` |

Save, then **Deploy** once more.

> The variable name has to be `STORE`. The Worker looks for `env.STORE`, and a
> different name means every sync fails with a 500. (If you set one up earlier
> with `CENSE`, that still works — the Worker accepts either.)

## 6. Copy the address

At the top of the Worker's page there is a URL like:

```
https://rne-sync.your-name.workers.dev
```

That is your sync address. The same one works for both apps.

## 7. Turn it on

**Settings → Sync to your other devices**, in Cense or Remix.

- **Passphrase** — four or more words you will remember. This is the only key.
- **Sync address** — the URL from step 6.

**Sync now.**

Then open the same app on your phone, enter **the same passphrase and the same
address**, and sync there. The two devices now share a catalog.

---

## Things worth knowing

**The passphrase cannot be recovered.** Not by you, not by Cloudflare, not by
anyone. It is what the encryption key is made from, and no copy of it is stored
anywhere but in your head and on your devices. Write it down somewhere real.

**A typo in the passphrase does not look like an error.** The address of your
bucket is worked out *from* the passphrase, so a mistyped one does not fail to
unlock your data — it points at a different, empty bucket and starts a fresh
catalog there. Both apps warn you when they find an empty bucket for exactly
this reason: if you sync on a second device and it says *nothing was at that
address yet*, the passphrase does not match. Check it before adding anything.

**Sync is manual, and deliberately so.** Press the button when you want to push
and pull. Nothing goes anywhere on its own.

**Pull, merge, push — in that order.** Records are matched by id and combined,
so two devices that both added things end up with both sets rather than one
overwriting the other. Deletes leave a marker behind so they stick instead of
being undone by the device that still had a copy.

**Edit the same record on two devices between syncs and one version wins.**
Notes keep whichever was edited most recently, because they carry a timestamp.
Everything else keeps the copy on the device doing the sync. Syncing often is
the way around this.

### What does not travel

| | |
|---|---|
| **Cense** | Everything syncs. |
| **Remix** | The catalog syncs — songs, notepad, tasks, releases and all the money. **Receipt photos do not**: they stay on the device that took them, and other devices show the expense marked as having its photo elsewhere. **Which folder your music is in does not either** — a folder permission means nothing on another machine, so each device links its own. |

### If something goes wrong

| What you see | What it means |
|---|---|
| *Nothing was at that address yet* on a device that should have data | The passphrase does not match the other device exactly. |
| *Could not reach the sync address* | Wrong URL, or offline. The address ends in `.workers.dev`. |
| *Store returned 500* | The KV binding is missing or misnamed. It must be `STORE`. |
| *Store refused the write (400)* | The Worker code did not paste cleanly. Re-paste and deploy. |
| Nothing happens on a phone | The app must be served over `https://` — the hosted link, not a file. |
