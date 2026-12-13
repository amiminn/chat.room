# Amiminn Room

Anonymous realtime chat room on Cloudflare Workers. Open a room by code, share its URL, then chat without account registration.

Production target: `https://room.amiminn.com`.

## Features

- Create or join rooms with codes `3–64` characters: `a-z`, `0-9`, `-`, `_`.
- Public rooms appear in activity-sorted directory. Private rooms stay unlisted, but anyone with exact URL/code can join.
- Anonymous guest session stored in signed, HttpOnly cookie.
- Realtime messages, online count, typing state, reconnect handling, and persisted chat history.
- Clickable URLs in messages open in new tab with `rel="noopener noreferrer"`.
- Room detail page: room URL copy, visibility, online count, message/participant counts, creator, created time, last activity.
- Optional file attachments (max 100 MiB) stored in your TeraBox account and served through the Worker. Images render inline; other files download.
- Owner-only permanent room deletion. Deletes every persisted message and closes active room WebSockets.
- SPA-style internal navigation: page markup swaps with `fetch` + History API; browser back/forward works without document reload.
- Responsive chat layout: message panel scrolls internally, body does not scroll, scrollbars are transparent/hidden, mobile removes card outline.
- Light/dark theme stored in `localStorage`.

## Architecture

One Cloudflare Worker serves all app parts:

| Part | Implementation | Responsibility |
| --- | --- | --- |
| Web UI | Server-rendered HTML | Routes `/`, `/r/:roomCode`, `/r/:roomCode/info` |
| API | Elysia | JSON endpoints under `/api/*` |
| Realtime | `ChatRoom` Durable Object | One WebSocket room per D1 room ID |
| Persistence | Cloudflare D1 | Guest, room, and message records |
| Static files | Workers Assets | Files from `public/` |

Key source files:

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Worker entrypoint, SSR routes, security headers |
| `src/routes/api.route.ts` | REST API, API rate limit, room deletion |
| `src/routes/ws.route.ts` | WebSocket upgrade and same-origin validation |
| `src/durable/chat-room.ts` | WebSocket hibernation, presence, typing, message persistence |
| `src/services/ui-html.service.ts` | Shared layout, SPA navigation, home/detail UI |
| `src/services/ui-room.service.ts` | Chat client, history loading, URL linkification |
| `src/services/terabox.service.ts` | TeraBox client: session/jsToken, chunked upload, download proxy, delete |
| `src/services/attachment.service.ts` | Attachment limits, MIME handling, upload limiter, storage error mapping |
| `migrations/0001_initial.sql`, `0002_attachments.sql` | D1 schema |
| `scripts/production.ts` | `.env` to production Wrangler config wrapper |

## Requirements

- [Bun](https://bun.sh/)
- Cloudflare account authenticated through Wrangler for remote commands
- Cloudflare D1 database for production
- Custom domain configured in Cloudflare when `WORKERS_DEV=false`

## Local Development

Install dependencies, configure local secrets, migrate local D1, then start Worker:

```bash
bun install
cp .dev.vars.sample .dev.vars
bun run db:migrate
bun run dev
```

Open `http://localhost:3040`.

`bun run dev` runs `wrangler dev --local --port 3040`, using local D1 state under `.wrangler/`.

### Local environment

`.dev.vars` is ignored by Git. Start from `.dev.vars.sample`:

```dotenv
SESSION_SECRET=change-me-local
SECRET_KEY=change-me

RATE_LIMIT_MAX_REQUESTS=50
RATE_LIMIT_WINDOW_SECONDS=1
RATE_LIMIT_BLOCK_SECONDS=300

APP_NAME=Amiminn Room
```

`SESSION_SECRET` is required for signed guest sessions. `SECRET_KEY` protects internal API endpoints.

### Remote development

Run against production-style Cloudflare bindings instead of local D1:

```bash
bun run dev:remote
```

This command loads `.env`, generates `wrangler.production.jsonc`, then runs Wrangler with `--remote`.

## File attachments (TeraBox)

Attachments are optional. Files live in your TeraBox account under `/amiminn-room/<roomCode>/`; D1 stores only metadata. Without `TERABOX_NDUS` the paperclip button is hidden and attachment routes return `503 ATTACHMENTS_DISABLED`.

1. Log in to TeraBox in a browser, open DevTools → Application → Cookies, copy the `ndus` cookie.
2. Put it in `.dev.vars` (local) or `.env` (production) as `TERABOX_NDUS`. Optional values: `TERABOX_JS_TOKEN` (auto-extracted when empty), `TERABOX_BASE_URL`, `TERABOX_UPLOAD_URL`, `TERABOX_APP_ID`, `TERABOX_BROWSER_ID`, `TERABOX_BDSTOKEN`, `ATTACHMENT_MAX_BYTES`.
3. Apply migration `0002_attachments.sql` (`bun run db:migrate` / `bun run db:migrate:prod`).
4. Production: `bun run secrets:prod` uploads the non-empty `TERABOX_*` credentials as Worker secrets.

Notes:

- `ndus` is a login cookie for your account: treat it as a password. It can expire; then uploads fail with `502 ATTACHMENT_STORAGE_ERROR` until you replace it.
- This talks to TeraBox's unofficial web endpoints, not a supported public API. They can change without notice.
- The upload server is looked up per upload (`locateupload`) because it depends on the account's region; `TERABOX_UPLOAD_URL` is only a fallback. A wrong fixed host fails with `user not exists`.
- The `jsToken` is cached per Worker isolate and re-extracted on demand; runtime credential updates from the original tera-api were not ported.
- Anyone who can open a room can read its attachments (same model as messages). Deleting a room also deletes its files from TeraBox (best effort, logged on failure).
- Hard limit is 100 MiB per file; `ATTACHMENT_MAX_BYTES` can only lower it. Uploads are buffered in Worker memory (128 MB isolate limit), and Cloudflare Free/Pro plans cap a request body at 100 MB including multipart overhead, so files close to the limit may be rejected at the edge. Lower `ATTACHMENT_MAX_BYTES` if you see this.

## Configuration

Production settings live in ignored `.env`. Use tracked `.env.sample` as starting point:

```bash
cp .env.sample .env
```

```dotenv
# Custom-domain hostname. No protocol, path, port, query, or credentials.
DOMAIN=room.amiminn.com

# Required secret for protected internal API routes.
SECRET_KEY=change-me

# Optional dedicated cookie-signing secret. SECRET_KEY is reused when empty.
SESSION_SECRET=

# Per-IP limiter for every /api/* route.
RATE_LIMIT_MAX_REQUESTS=50
RATE_LIMIT_WINDOW_SECONDS=1
RATE_LIMIT_BLOCK_SECONDS=300

APP_NAME=Amiminn Room

# Cloudflare Worker and D1 deployment target.
WORKER_NAME=amiminn-room
DB_NAME=amiminn-room-db

# Optional when DB_NAME already exists or matches wrangler.jsonc.
DB_ID=

# Disable workers.dev while custom domain is active.
WORKERS_DEV=false
```

Do not commit `.env`, `.dev.vars`, `wrangler.production.jsonc`, `SECRET_KEY`, or `SESSION_SECRET`.

### Production config generation

`scripts/production.ts` reads `.env`, validates `DOMAIN` and `WORKER_NAME`, resolves `DB_ID`, then writes ignored `wrangler.production.jsonc`.

Resolution order for D1 ID:

1. `DB_ID` in `.env`.
2. Non-placeholder matching D1 binding in `wrangler.jsonc`.
3. Existing Cloudflare D1 database matching `DB_NAME` via `wrangler d1 list --json`.

Generate and inspect target config:

```bash
bun run config:prod
```

## Database

Migrations `0001_initial.sql` and `0002_attachments.sql` create:

| Table | Purpose |
| --- | --- |
| `guest_users` | Guest IDs, generated display names, session activity |
| `rooms` | Room code, visibility, owner guest ID, status, activity, message count |
| `messages` | Persisted room messages, sender, body, timestamp |
| `attachments` | One attachment per message: file name, MIME type, size, TeraBox path and file ID (`0002_attachments.sql`) |

Room codes are unique case-insensitively. Deletion first marks room `closed`, disconnects active sockets, then deletes messages and room record. If cleanup fails, room status reopens.

### Migration commands

```bash
# Local D1
bun run db:migrate
bun run db:list
bun run db:tables

# Production D1
bun run db:migrate:prod
bun run db:list:prod
bun run db:tables:prod
```

## API

All JSON responses share envelope:

```ts
// Success
{ success: true, data: /* payload */ }

// Error
{ success: false, error: { code: string, message: string } }
```

Every `/api/*` request passes through in-memory per-IP rate limiting. Default policy accepts `50` requests per `1` second, then blocks IP for `300` seconds. Rate-limited responses return `429` and `Retry-After`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Public health check. |
| `GET` | `/api/internal/health` | Protected health check. Needs `x-secret-key`. |
| `GET` | `/api/session` | Ensures guest cookie and returns guest ID/display name. |
| `GET` | `/api/rooms/public` | Up to 50 public active rooms, newest activity first. |
| `POST` | `/api/rooms/resolve` | Creates room or joins existing matching room. |
| `GET` | `/api/rooms/:roomCode` | Room metadata, counts, creator, current guest ownership flag. |
| `DELETE` | `/api/rooms/:roomCode` | Owner-only permanent room and message deletion. |
| `GET` | `/api/rooms/:roomCode/messages` | Cursor-paginated persisted message history. |
| `POST` | `/api/rooms/:roomCode/attachments` | Multipart upload (`file`, optional `caption`). Creates a message with an attachment. 6 uploads/min per guest. |
| `GET` | `/api/attachments/:attachmentId` | Streams the file from TeraBox; supports `Range`. Only PNG/JPEG/GIF/WebP are inline. |

### Create or join room

```bash
curl -X POST http://localhost:3040/api/rooms/resolve \
  -H 'content-type: application/json' \
  --data '{"code":"general","private":false}'
```

Request body:

```ts
{ code: string; private?: boolean }
```

`private` applies only during first creation. Resolving existing room never changes visibility.

### Message history

```text
GET /api/rooms/:roomCode/messages?limit=50
GET /api/rooms/:roomCode/messages?limit=50&beforeCreatedAt=1735689600000&beforeId=<message-id>
```

`limit` defaults to `50` and maxes at `100`. Cursor requires both `beforeCreatedAt` and `beforeId`. Response data includes `messages`, `limit`, `hasMore`, and `nextCursor`.

### Protected health check

```bash
curl \
  -H "x-secret-key: $SECRET_KEY" \
  http://localhost:3040/api/internal/health
```

## WebSocket Protocol

Connect after room exists:

```text
ws://localhost:3040/ws/rooms/:roomCode
wss://room.amiminn.com/ws/rooms/:roomCode
```

WebSocket upgrade accepts only same-origin requests. Guest identity comes from signed session cookie; clients must not provide room identity headers themselves.

Client events:

```json
{ "type": "ping" }
{ "type": "typing.start" }
{ "type": "typing.stop" }
{ "type": "chat.send", "payload": { "clientMessageId": "optional-id", "message": "Hello" } }
```

Server events:

```ts
{ type: "room.ready", payload: { room: { code, private }, self: { id, displayName }, onlineCount, attachments: { enabled, maxBytes } } }
{ type: "chat.message", payload: { id, clientMessageId?, roomId, sender: { id, displayName }, message, createdAt, attachment?: { id, name, mimeType, size, url } } }
{ type: "presence.update", payload: { onlineCount } }
{ type: "typing.update", payload: { users: Array<{ id, displayName }> } }
{ type: "error", payload: { code, message } }
{ type: "pong" }
```

Message rules:

- Trimmed message must be non-empty and at most `2000` characters.
- Socket payload must be JSON string no longer than `10,000` characters.
- Each socket may send up to `15` messages per `10` seconds.
- Successful message persists in D1 before broadcast.

## Pages and Navigation

| Path | Page |
| --- | --- |
| `/` | Join/create form and public-room directory |
| `/r/:roomCode` | Realtime chat room |
| `/r/:roomCode/info` | Room metadata, copy URL, owner deletion controls |

Server-side rendering remains source of each page. Browser intercepts ordinary same-origin links, requests HTML with `x-room-navigation: 1`, swaps only `[data-app-root]`, runs page-specific script, and updates History API. External, modified, download, targeted, or non-HTML links keep default browser behavior.

## Production Deployment

Authenticate first:

```bash
bun run whoami
```

Create D1 once if `DB_NAME` does not exist:

```bash
wrangler d1 create <DB_NAME>
```

Copy returned database ID into `.env` as `DB_ID`, then deploy:

```bash
cp .env.sample .env
# Edit DOMAIN, SECRET_KEY, WORKER_NAME, DB_NAME, and DB_ID.

bun run config:prod
bun run secrets:prod
bun run db:migrate:prod
bun run deploy
```

`bun run secrets:prod` uploads `SECRET_KEY` and `SESSION_SECRET`; empty `SESSION_SECRET` uses `SECRET_KEY`. `bun run deploy` regenerates production config and executes `wrangler deploy --keep-vars`.

Useful production commands:

```bash
bun run deploy:dry
bun run logs
bun run db:list:prod
bun run db:tables:prod
```

## Validation

```bash
bun run typecheck
bun run test
```

Tests cover room-code parsing, secret-key matching, API rate-limiter behavior, and TeraBox path/signature/file-name helpers.

## Security Notes

- `SESSION_SECRET` signs guest cookie with HMAC; cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS.
- `SECRET_KEY` comparison uses timing-safe verification and protects `/api/internal/health`.
- Content Security Policy, `X-Content-Type-Options`, referrer policy, permissions policy, and cross-origin opener policy apply to normal HTTP responses.
- Private means unlisted, not access-controlled. Share private room URLs only with intended participants.
- Room ownership stays with browser guest cookie. Clearing browser cookies loses owner delete permission.
- API limiter is Worker-memory scoped. Use Cloudflare edge/WAF rate limiting too when global cross-isolate enforcement is required.
