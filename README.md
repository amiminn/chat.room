# Amiminn Room

Anonymous realtime public/private chat rooms for `https://room.amiminn.com`.

One Cloudflare Worker deployment serves everything:

- Server-rendered frontend (`/`, `/r/:roomCode`)
- Static assets through Workers Assets (`public/`)
- Elysia REST API (`/api/*`)
- Realtime WebSockets via a `ChatRoom` Durable Object (`/ws/rooms/:roomCode`)
- Persistence in Cloudflare D1 (`guest_users`, `rooms`, `messages`)

## Development

```bash
bun install
cp .dev.vars.sample .dev.vars
bun run db:migrate      # apply D1 migrations locally
bun run dev             # wrangler dev --local --port 3040
```

Open http://localhost:3040/.

## Deploy

1. Create env file from sample:
   ```bash
   cp .env.sample .env
   ```
2. Create production D1 database and set `DB_ID` in `.env` if needed:
   ```bash
   wrangler d1 create amiminn-room-db
   ```
3. Generate production config from `.env`:
   ```bash
   bun run config:prod
   ```
4. Upload secrets from `.env`:
   ```bash
   bun run secrets:prod
    ```
5. Migrate and deploy:
   ```bash
   bun run db:migrate:prod
   bun run deploy
   ```

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/internal/health` | Protected health check (`x-secret-key`) |
| GET | `/api/session` | Ensure/read guest session (cookie) |
| GET | `/api/rooms/public` | Public room directory (max 50, most active first) |
| POST | `/api/rooms/resolve` | Create-or-join by code (`{ code, private }`) |
| GET | `/api/rooms/:roomCode` | Room metadata |
| GET | `/api/rooms/:roomCode/messages` | Paginated history (`limit`, `beforeCreatedAt`, `beforeId`) |

WebSocket endpoint: `wss://room.amiminn.com/ws/rooms/:roomCode` with typed JSON events
(`chat.send`, `typing.start/stop`, `ping` → `room.ready`, `chat.message`,
`presence.update`, `typing.update`, `error`, `pong`).

## Notes

- Private rooms are unlisted only; anyone with the exact code can join.
- Room privacy is fixed at creation; resolving an existing room never changes it.
- Guest identity is an HttpOnly HMAC-signed cookie (`SESSION_SECRET`).
- Local development also needs `SESSION_SECRET`; use `.dev.vars.sample` as template.
- Production config now follows `~/Work/amiminn.mail`: `.env` drives `scripts/production.ts` and generates `wrangler.production.jsonc`.
- `RATE_LIMIT_MAX_REQUESTS`, `RATE_LIMIT_WINDOW_SECONDS`, and `RATE_LIMIT_BLOCK_SECONDS` apply to `/api/*` per IP.
- `SECRET_KEY` protects internal/admin routes such as `/api/internal/health`; public room APIs stay public by design.
- If `SESSION_SECRET` is empty during production secret sync, `SECRET_KEY` is reused for guest-cookie signing.

## Configuration

Production settings live in ignored `.env`; tracked template: `.env.sample`.

```dotenv
DOMAIN=room.amiminn.com
SECRET_KEY=change-me
SESSION_SECRET=
RATE_LIMIT_MAX_REQUESTS=50
RATE_LIMIT_WINDOW_SECONDS=1
RATE_LIMIT_BLOCK_SECONDS=300
APP_NAME=Amiminn Room
WORKER_NAME=amiminn-room
DB_NAME=amiminn-room-db
DB_ID=
WORKERS_DEV=false
```

Test protected route:

```bash
curl -H "x-secret-key: $SECRET_KEY" http://localhost:3040/api/internal/health
```
