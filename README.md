# RelayDrop

> **Designed & Engineered by Om Rane**

A resilient, zero-dependency full-stack web application for temporary, code-based file sharing across devices — inspired by the **Amazon S3 Multipart Upload** architecture.

RelayDrop lets authenticated senders upload files up to **500 MB** over unstable connections using chunked, SHA-256 verified, resumable transfers, generate unique expiring sharing codes, manage/revoke access at any time, and track every event in an audit history timeline. Recipients need **no account** to retrieve files and benefit from **HTTP `206 Range`** resumable downloads.

---

## Features

- **Kinetic Brand Intro**: Full-screen split-letter staggered **Om Rane** opening font animation (with shimmer sweep, glowing energy beam, spark particles, Esc/click skip, reduced-motion support, and a Replay Intro button).
- **Aesthetic Animated Background & Scroll Experience**: Layered drifting aurora gradients, perspective dot-grid, subtle film grain, interactive HTML5 `<canvas>` constellation mesh, scroll progress hairline, parallax depth layers, `IntersectionObserver` scroll reveals, and animated metric counters.
- **User Authentication**: Account registration, sign-in, sign-out, salted `scrypt` password hashing (`crypto.timingSafeEqual`), SHA-256 hashed server-side sessions delivered via `HttpOnly` `SameSite=Lax` cookies, CSRF protection, and sliding-window rate limiting.
- **Resumable Multipart Uploads (up to 500 MB)**:
  - Slices files into configurable chunks (`1 MB`, `4 MB`, or `8 MB`) with a `3×` concurrent upload pool.
  - Computes per-chunk SHA-256 digests in the browser (Web Crypto API) and verifies them server-side while streaming directly to disk.
  - Live progress bar, transfer speed (EMA), ETA, completed/skipped counts, Pause/Resume/Abort controls, and a real-time **Chunk Matrix Grid**.
  - Automatic exponential backoff + jitter retry on network errors, plus `navigator.onLine` offline/online awareness.
  - Built-in **"Simulate Drop"** toggle so reviewers can test mid-transfer interruption and automatic recovery on demand.
  - **Interrupted Upload Recovery Banner**: Incomplete sessions persist on the server; reloading the page or re-selecting the same file skips every already-verified chunk (`skipped: true`) with zero rework.
- **Temporary Sharing Codes**: Generates unique collision-resistant codes in `XXXX-XXXX` format using an unambiguous 32-character alphabet (excluding `0/O/1/I/L`), configurable expiration (`15m`, `1h`, `24h`, `7d`), optional download limits (including 1-download burn-after-read), and direct `#code=` deep links.
- **Recipient Code Retrieval**: Case-insensitive, whitespace/hyphen tolerant lookup, integrity checksum readout, distinct status errors (`404` not found, `410` revoked / expired / limit reached), and **HTTP `206 Partial Content`** resumable download streaming.
- **Access Management Dashboard**: Search & filter owned files, view KPI totals, copy code/link, extend expiry (`+24h`), regenerate code (invalidates previous code immediately), revoke/restore access, and permanently delete files from disk.
- **Transfer History Timeline**: Filterable chronological audit log recording upload starts, resumes, completions, aborts, downloads, revocations, restorations, code rotations, expiry extensions, and deletions.

---

## Quick Start

### Prerequisites
- **Node.js >= 22.5.0** (uses the built-in `node:sqlite`, `node:crypto`, `node:http`, and `node:test` modules — **zero npm packages to install**).

### Run Locally
```bash
git clone <your-repo-url>
cd relaydrop
npm start
```
Open `http://127.0.0.1:3000` in your browser.

### Development Mode (Auto-Reload)
```bash
npm run dev
```

### Run Automated Test Suite
```bash
npm test
```

### Optional Environment Variables
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP server port |
| `HOST` | `127.0.0.1` | Interface to bind |
| `DATA_DIR` | `./data` | Directory for SQLite DB, temp chunk parts, and assembled files |
| `MAX_FILE_SIZE` | `524288000` | Max upload size in bytes (500 MB) |
| `COOKIE_SECURE` | `false` | Set `true` behind HTTPS/TLS reverse proxy |
| `UPLOAD_SESSION_TTL_MS` | `86400000` | Abandoned multipart upload cleanup window (24 h) |
| `SWEEP_INTERVAL_MS` | `600000` | Background cleanup interval (10 min) |

---

## Architecture Overview

```text
relaydrop/
├── server/
│   ├── index.js      # Entry point, graceful shutdown, expired upload sweeper
│   ├── config.js     # Limits, timeouts, storage paths, rate-limit rules
│   ├── db.js         # SQLite (WAL mode) schema & BEGIN IMMEDIATE transactions
│   ├── security.js   # scrypt hashing, cookies, CSRF guard, rate limiter, sanitization
│   ├── codes.js      # Unambiguous unique sharing code generator (XXXX-XXXX)
│   ├── storage.js    # Streaming atomic chunk writes, SHA-256 assembly, sweeper
│   └── app.js        # REST API handlers, Range streaming, static file server
├── public/
│   ├── index.html    # Semantic layout, Om Rane intro, scroll sections, workspace
│   ├── styles.css    # Obsidian glassmorphism theme, kinetic font & scroll animations
│   └── js/
│       ├── bg.js       # Canvas constellation mesh, scroll parallax & progress bar
│       ├── intro.js    # Om Rane split-letter kinetic reveal & replay controller
│       ├── scroll.js   # IntersectionObserver reveals, counters, hero chunk preview
│       ├── uploader.js # Multipart chunk engine (SHA-256, retries, resume, pool)
│       └── app.js      # UI controller with safe DOM builders (zero raw HTML XSS)
└── tests/
    └── api.test.js   # Automated integration, recovery, security & concurrency tests
```

---

## API Reference

All mutating API routes (`POST`, `PUT`, `DELETE`) require `X-Requested-With: RelayDrop` (or matching same-origin `Origin` header) for CSRF protection.

### Authentication
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Create sender account & set session cookie |
| `POST` | `/api/auth/login` | Authenticate & set session cookie |
| `POST` | `/api/auth/logout` | Invalidate session & clear cookie |
| `GET` | `/api/auth/me` | Return current authenticated user |

### Multipart Uploads (Auth Required)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/uploads/init` | Start or resume upload session (`fileFingerprint` / `idempotencyKey`) |
| `GET` | `/api/uploads` | List active incomplete upload sessions for recovery |
| `PUT` | `/api/uploads/:id/chunks/:index` | Stream raw chunk bytes (`X-Chunk-SHA256` optional integrity header) |
| `GET` | `/api/uploads/:id/status` | Authoritative chunk completion state |
| `POST` | `/api/uploads/:id/complete` | Lock, verify, assemble file atomically & generate unique sharing code |
| `DELETE` | `/api/uploads/:id` | Abort session & delete temporary part files |

### Public Retrieval
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/share/:code` | Fetch file metadata without consuming a download credit |
| `GET` / `HEAD` | `/api/share/:code/download` | Stream file with full HTTP `206 Range` support |

### File Access Management & History (Auth Required)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/files` | List owned files with search, status filter & aggregate KPIs |
| `POST` | `/api/files/:id/revoke` | Immediately block future code lookups & downloads |
| `POST` | `/api/files/:id/restore` | Re-enable access (if not expired) |
| `POST` | `/api/files/:id/regenerate` | Issue a fresh unique code & invalidate the previous one |
| `POST` | `/api/files/:id/extend` | Extend expiration timestamp (`{ addSeconds }`) |
| `DELETE` | `/api/files/:id` | Permanently delete object file from disk & mark record deleted |
| `GET` | `/api/history` | Retrieve paginated/filterable transfer audit log |

---

## Key Technical Decisions & Trade-offs

1. **Zero-Dependency Node.js 22+ + Built-in SQLite (`node:sqlite`)**
   - *Why:* Eliminates `npm install` friction, native C++ addon build failures across OSes, and third-party supply-chain risk while providing ACID transactions (`WAL` mode + `busy_timeout = 5000ms` + `BEGIN IMMEDIATE`).
   - *Trade-off:* For multi-node horizontal scaling across separate servers, the SQLite database and local disk object store would be swapped for PostgreSQL + S3/R2 while keeping the exact same multipart HTTP protocol and frontend uploader.
2. **S3-Style Multipart Chunking over Single `multipart/form-data` POST**
   - *Why:* A single 500 MB upload resets to 0% if Wi-Fi drops at 95% and spikes RAM. Independent `PUT` chunks stream directly to disk (`O(chunkSize)` memory), allow `3×` parallelism, skip already-verified parts on retry, and enforce per-chunk SHA-256 checks.
3. **Atomic Write-and-Rename Storage**
   - *Why:* Every chunk streams to `part-XXXXXX.tmp-<uuid>`, verifies exact byte count and SHA-256, and then atomically renames over `part-XXXXXX`. Final assembly re-verifies every chunk hash, calls `fsync`, renames into `data/objects/<uuid>.bin`, and cleans up parts only after the DB transaction commits.
4. **In-Process Assembly Lock + Idempotent State Machine**
   - *Why:* Simultaneous `complete` requests for the same `uploadId` coalesce onto a single Promise (`assemblyLocks`) backed by an atomic SQL `WHERE status = 'active'` transition so a file is never assembled twice or assigned multiple codes.
5. **Non-Destructive `Range` Download Credit Counting**
   - *Why:* Download counters increment atomically inside a `BEGIN IMMEDIATE` transaction only on full requests or `Range` requests starting at byte `0`. If a recipient's connection drops mid-download on a 1-download link and their browser resumes from byte `N > 0`, it won't falsely block the in-flight transfer.
   - *Trade-off:* A sophisticated client could theoretically replay non-zero byte ranges while the link remains active and unexpired, though senders can revoke at any time.
6. **Zero-XSS Safe DOM Rendering**
   - *Why:* All user-controlled strings (filenames, names, emails, error messages) are inserted exclusively via `textContent` / safe DOM builders — never `innerHTML`.
7. **Web Crypto SHA-256 Graceful Fallback**
   - *Why:* `crypto.subtle.digest` works on `https://` and `http://localhost` / `127.0.0.1`. On plain `http://` LAN IPs where browsers disable SubtleCrypto, uploads continue seamlessly while the server still computes and enforces full SHA-256 integrity on disk.

---

## Identified Edge Cases & How They Are Handled

| Edge Case | Handling |
| :--- | :--- |
| Network drops mid-chunk | Client aborts cleanly, retries with exponential backoff + jitter, pauses offline, and resumes from the server's verified chunk list. |
| Duplicate / retried chunk `PUT` | Server checks existing DB row + on-disk file + SHA-256 and returns `200 { skipped: true }` without rewriting bytes. |
| Corrupted chunk in transit | Streamed SHA-256 and exact byte count mismatch return `400` (`CHECKSUM_MISMATCH` / `CHUNK_SIZE_MISMATCH`) and delete the `.tmp` file. |
| Page reload during 500 MB upload | Incomplete session stays in `active` state; recovery banner lets the user re-select the file and resume only missing chunks. |
| Stored chunk deleted on disk externally | `init` & chunk `PUT` verify physical file existence before trusting DB metadata, re-requesting any missing part. |
| Concurrent `complete()` calls | Coalesced via `assemblyLocks` map + atomic `active -> assembling` DB transition; returns the single created file & code. |
| Concurrent downloads hitting `maxDownloads` | Atomic `BEGIN IMMEDIATE` check-and-increment guarantees exactly `maxDownloads` initial requests succeed (`200`), others receive `410`. |
| Unauthorized user guessing IDs | Every upload/file mutation strictly checks `owner_id === authenticatedUser.id` (`403 Forbidden`). |
| Path traversal filenames (`../../etc/passwd`) | Display filenames are sanitized; internal disk paths use server-generated UUIDs checked with `path.resolve` prefix guards. |
| 0-byte or >500 MB files | Rejected immediately on both client and server (`400 EMPTY_FILE` / `413 FILE_TOO_LARGE`). |
| Abandoned multipart uploads leaking disk | Periodic background sweeper deletes expired part directories and expired session rows. |
| Code collisions or confusing characters | Unambiguous 32-char alphabet (`32^8 ≈ 1.1T` codes) with DB uniqueness constraint and retry loop escalating to 10 chars if needed. |
| Invalid `Range` header on download | Returns `416 Range Not Satisfiable` with `Content-Range: bytes */<size>`. |
| Slow client / long 500 MB transfer | `server.requestTimeout = 0` prevents premature socket drops during large transfers. |

---

## License

MIT &copy; **Om Rane**
