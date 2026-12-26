# Plan: download files straight from the phone

Date: 26 Dec 2026. Status: plan only. Nothing is built.

## 1. Why

`adb pull` and recording downloads go phone → Vercel → agent. Each byte is Vercel Fast Origin Transfer, and the Hobby plan has 10 GB for each 30 days. Uploads and live video already go straight to the phone (port 8791). Downloads do not.

What the data shows (`diagnostic_api_bytes` and `events`, UTC days):

| Measure | Value |
|---|---|
| Bytes out of `POST /adb`, 19 to 26 Dec | about 1.47 GB (pulls, adb screenshots and text output together) |
| Bytes out of recording reads, 19 to 26 Dec | about 0.81 GB (mostly MP4 files) |
| Both on 24 Dec, the highest day | 776 MB |
| `adb pull` calls, 18 to 26 Dec | 738, and two users made 681 of them |

We do not store the size of each pull. Step 1 fixes that, so we can measure the result.

**Goal:** a client that supports the new path sends no large download through Vercel. Old clients keep working with no change.

**Not in this plan:** screenshots (a smaller WebP format is a separate change), folders, and a daily limit on downloads.

## 2. Design

### 2.1 Small files stay as they are, large files get a ticket

The client adds `?direct=1` to the same call it makes today:

```
POST /v1/phones/{id}/adb?direct=1   {"args":["pull","/sdcard/video.mp4"]}

file of 256 KB or less  →  200, the file itself, as today (one trip)
larger file             →  200, JSON:
{
  "download": {
    "id": "…", "name": "video.mp4", "size": 1893221, "sha256": "…",
    "url": "https://<codespace>-8791.app.github.dev/downloads/<id>",
    "headers": { "Authorization": "Emuly-Download <ticket>" },
    "expires_at": "…",
    "fallback": "/v1/phones/{id}/downloads/<id>"
  }
}
```

The header `X-Emuly-Download: file` or `ticket` tells the client which reply it got. A pulled file can itself be JSON, so the content type is not enough.

```
agent ── POST /adb?direct=1 ──▶ Emuly ── {pull, stage: true} ──▶ runner: adb pull to a temporary file,
                                                                  size and SHA-256
agent ◀── ticket JSON ───────── Emuly ◀── {id, size, sha256} ──── runner

agent ── GET /downloads/<id>, ticket ─────────────────────────▶ runner (port 8791, not Vercel)
agent ◀── the bytes ──────────────────────────────────────────── runner
agent checks the size and the SHA-256

direct fails twice → GET the fallback path through Emuly, as today
```

### 2.2 Decisions and the reasons

| Decision | Reason |
|---|---|
| The runner copies the file first, then gives a ticket | adb errors (no such file, too large) come back on the normal call. A retry or the fallback does not run adb again. |
| 256 KB limit for the inline reply | A small file needs one trip, as today. A second trip would be slower than the bytes it saves. Tune it after step 1 gives real sizes. |
| The ticket is bound to one download id, not to a path | A leaked ticket gives one file only. The client can never name a path on the public port. |
| 10 minutes, and more than one GET (like the chunk ticket) | A slow network can continue with `Range`. A one-time ticket would force a new adb pull. |
| SHA-256 comes from Emuly, the bytes from the phone | The client can detect a damaged or cut file. |
| The ticket goes in a header, never in the URL | URLs end up in logs and shell history. |
| `adb` is free again before the transfer starts | Today one pull blocks every other adb command until the file is read. |

### 2.3 Old clients and old runners

- **No `?direct=1`:** nothing changes. The file comes through Emuly.
- **Old runner:** it ignores `stage: true` and returns the file. The server passes it on with `X-Emuly-Download: file`. No version check is needed.
- **No direct key, or the port is not public:** the server gets no ticket. It returns the file itself through Emuly, from the temporary copy.
- **Network that blocks `app.github.dev`:** the CLI tries 1.1.1.1 for DNS, as uploads do, then uses the fallback.

### 2.4 Recordings

`GET /v1/phones/{id}/recording/file?direct=1` gives the same `download` object. The MP4 is already a file in the codespace, so the runner makes no copy. `emuly recording` uses it, then falls back.

## 3. Security

- A new ticket kind `download` with its own key label. A stream, upload, chunk or agent ticket cannot open a download, and a download ticket cannot open anything else.
- Payload: codespace, phone, user, download id, expiry. The runner checks the signature, kind, expiry, codespace and id, then `isRevoked`.
- Agents only. A request with an `Origin` header is refused, and there are no CORS headers, so no web page can use a ticket.
- The device path goes through `adbArguments`, as today. The file name in the reply goes through `safeFilename`.
- The runner serves only files that it staged under a random id. It never builds a path from the request.
- A failed check always gives the same 401. The log gets the reason, never the ticket or the device path.
- Sign-out, stop and delete revoke tickets, as for uploads.
- Limit: 60 downloads each minute for each address.

## 4. Limits on the codespace disk

- One file: 100 MB, as today.
- All staged files together: 300 MB. The oldest finished one goes first. If none is finished, the call returns the file through Emuly.
- A staged file is deleted 10 minutes after its ticket starts, on a phone stop, and on a runner start.
- No staging when the free disk space is under the existing reserve.

## 5. Clients

**CLI.** A new command: `emuly pull <phone> <path on phone>... [-o <file or folder>]`.

- It writes to `<file>.part`, checks the size and SHA-256, then renames it. A failed download never leaves a file that looks complete.
- Order: direct → direct with 1.1.1.1 DNS → fallback through Emuly.
- Output: one JSON line for each file, with `route: "direct" | "relay" | "inline"`.
- `putToPhone` becomes `callPhone(url, { method, … })`, so uploads and downloads share the DNS code.

**Skill.** `adb.md` and `apps.md` name `emuly pull` first. The machine files keep a `curl` example with the two steps. Raise `AGENT_RUNBOOK_VERSION`.

**Hint.** `use_direct_pull`: after 5 pulls or 20 MB of pulls through Emuly in 10 minutes from one key. The pull reply is a file, so the hint goes in the headers and again in the next JSON reply (the existing mechanism in `lib/agent-hints.ts`). It names `emuly pull`, and `emuly dev` with local adb for many files.

## 6. What we measure

- The event `adb pull` gets `bytes` and `path`: `inline`, `direct` (ticket given) or `relay` (fallback used, or no `?direct=1`). No device path and no file name.
- The fallback request carries `X-Emuly-Direct-Error` with the same short codes as uploads.
- `diagnostic_api_bytes` already counts `/adb`. Add the fallback route and recording files as their own labels.

**Success, one week after the release:** more than 80% of pull bytes from clients that send `?direct=1` do not use Vercel, and pull errors do not rise.

## 7. Steps

Each step can ship alone.

| Step | Work | Main files |
|---|---|---|
| 0 | **Test first:** can GitHub's port proxy send 1, 20 and 100 MB in one GET, and does `Range` work? It refuses request bodies over 16 MiB; the limit for replies is not known. If it has one, the client reads 8 MiB ranges. | none (test phone) |
| 1 | Store `bytes` and `path` for each pull | `lib/phone/phone-agent-api.ts` |
| 2 | Runner: stage, serve with `Range`, clean up. Ticket kind `download`. Raise `RUNNER_VERSION` | `phone/runner/downloads.mjs` (new), `direct-server.mjs`, `direct-ticket.mjs`, `runner.mjs` |
| 3 | Server: `?direct=1`, the ticket reply, the fallback route, the API spec | `phone-agent-api.ts`, `lib/phone/direct-ticket.ts`, `lib/v1-api-spec.ts` |
| 4 | CLI `emuly pull` | `bin/emuly.mjs` |
| 5 | Skill text and the hint | `content/skills/`, `lib/agent-hints.ts` |
| 6 | Recordings with `?direct=1` | `runner.mjs`, `phone-agent-api.ts`, `bin/emuly.mjs` |

No database migration is needed: the new values go in `events.meta`.

## 8. Tests

- **Ticket:** a wrong kind, an expired, changed or revoked ticket, another phone, another id, and a request with an `Origin` each give 401.
- **Runner:** small file inline, large file staged, `Range`, two GETs with one ticket, cleanup after 10 minutes and after a restart, the 300 MB limit, and a full disk.
- **Server:** no `?direct=1` gives the same reply as today, byte for byte. An old runner works. No ticket gives the file through Emuly.
- **CLI:** direct works; DNS blocked; direct blocked → fallback; wrong SHA-256; the download stops in the middle and leaves no final file.
- **Real phone:** 50 KB, 2 MB, 20 MB and 100 MB files, and one recording. Check that `/adb` bytes do not grow for the large ones. Compare the time with today.

## 9. Risks

| Risk | Answer |
|---|---|
| Custom scripts do not change, so they save nothing | The hint. The two heaviest users may still need it more than once. Measure in step 1 before any limit. |
| The direct path can be slower for some networks. On 25 Dec, 7 MB uploads that skipped the relay took about 31 s, and relay uploads 7 to 9 s (one user, path not proven) | Measure in step 0. If direct is much slower, raise the inline limit so mid-size files keep the fast way. |
| More disk use in the codespace | 300 MB limit and 10-minute cleanup |
| A public port serves private files | One random id for each file, a signed ticket in a header, short life, revoke on sign-out |

## 10. Open question

A daily limit on relay downloads, like the 10 relay uploads? Recommendation: not now. Add the hint, measure for one week, then decide.
