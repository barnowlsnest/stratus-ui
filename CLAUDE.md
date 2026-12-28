# CLAUDE.md

Guidance for working in this repo. Read `AGENTS.md` too: this Next.js version differs from older ones, and its docs are in `node_modules/next/dist/docs/`.

**Keep this file and `README.md` matching the code.** Update them in the same change as any behavior change. When docs and the server disagree, measure the server and document what it does.

## What this is

A Next.js console for Stratus streams. Browsers call the route handlers in `src/app/api`, which call Stratus over gRPC through `ts-stratus`. gRPC runs on the Next.js server only.

## Commands

```bash
nvm use                # Node >=24.21.0, from .nvmrc
npm ci
npm run dev
npm run typecheck
npm run build
npm run test:e2e       # Playwright; needs the throwaway Stratus below on 127.0.0.1:8001
npm run test:e2e:local # starts that Stratus from a local barnowlsnest/stratus:latest, runs the tests, always stops it
docker build -t stratus-ui .
```

If Tailwind reports a missing native binding, run `rm -rf node_modules .next && npm ci` under the right Node version.

CI is `.github/workflows/ci.yml`: `npm ci`, typecheck and build on the Node version in `.nvmrc`, a Docker image build that is not pushed, and an `e2e` job. It runs on pull requests and pushes to `main`. Actions are pinned to commit SHAs, so bump the SHA and its version comment together.

The `e2e` job swaps in `ts-stratus` from its default branch (not the pin) and builds the latest Stratus release from source, because the GHCR images cannot be pulled without a login. So an upstream change can fail a pull request that did not touch anything related.

## Layout

- `src/proxy.ts`: guards `/api`. Allows only loopback hostnames plus `STRATUS_UI_ALLOWED_HOSTS`, refuses cross-site requests, and requires JSON on POST. The console has no login, so this is what stops other websites using it.
- `src/app/api/*`: route handlers. `tail` streams server-sent events and pulls one record at a time, so a slow client does not grow a queue.
- `src/lib/server/stratus.ts`: the only module that talks to `ts-stratus`. Caches one client per connection, converts uint64 to numbers (refusing anything above 2^53), and maps gRPC errors to `StratusError`. The e2e tests also use `ts-stratus`, as a consumer.
- `src/lib/server/connections.ts`: saved connections in `.data/connections.json`. All writes go through one in-process queue, so this assumes a single server process.
- `src/lib/server/body.ts`: bounded JSON body reader. Use it for any new route that reads a body.
- `src/lib/server/sse.ts`: server-sent event helpers shared by `tail` and `groups/read`.
- `src/components/stratus-provider.tsx`: the active connection, the current topic and stream info. Only the latest reload may change state.
- `src/lib/types.ts`: types shared by server and browser.
- `src/lib/time.ts`: reads typed times (browser) and RFC 3339 times (route handlers).
- `src/lib/topic.ts`: topic and group name checks and the topic URL query, shared by server and browser.
- `e2e/`: Playwright tests of the API and the browser. They run serially, share one stream, and must not assume it starts empty. `e2e/env.ts` fixes the Stratus address with no override.
- `scripts/readme-screenshots.mts`: regenerates `docs/screenshots` for the README. Rerun it when a change alters a page they show.

## Things that are easy to get wrong

- **Connection lookup:** `getConnection` is exact. `resolveConnection` falls back to the first saved server and is only for a missing or stale cookie. A request with no cookie and no `?conn=` uses the first saved server, so a test that writes must pass `?conn=<id>`.
- **Topics:** a topic is a separate stream, not a field on a record, so there is nothing to filter: every call names one. Routes take it as `?topic=<name>`, untrimmed, and no `topic` means the default stream. `/api/ops` refuses a `topic` in the body, because ignoring it would run a delete on the default stream. An unknown topic is `NOT_FOUND` (404; an `error` event from `tail`), which the provider treats as online with `topicMissing`. `/api/topics` lists them (v1.15.0; an older server gives `UNIMPLEMENTED`, and the name can still be typed). They cannot be removed and a server caps them (64 by default), so tests reuse fixed names where they can.
- **Consumer groups:** the server has no call to create a group: it does so when a consumer joins. `createGroup` therefore joins, waits until the group is on the list, and leaves. A join answers nothing until a record comes, so do not wait for one, or for a deadline: which error a deadline ends with varies. It refuses an existing name, because joining a live group would take a record from its consumers. The membership ends shortly after the console leaves, and until then a move or delete is `FAILED_PRECONDITION`. The Groups page reloads when the provider's `syncedAt` changes, so it has no timer of its own. A server allows 16 groups per topic, so tests delete theirs.
- **Joining a group:** a membership is an open `/api/groups/read` request, so closing it must leave the group. Ending a `ts-stratus` generator only takes effect at the next record, so `joinGroup` gives each membership its own client and cancels the call through an interceptor. It refuses a group that does not exist, because joining would create it. `EventSource` reconnects by itself, which would join again, so `GroupReader` closes it on any error. It drops records from its list before sending an ack or nack and puts them back on failure: a record nacked without a delay can arrive again before the response does.
- **Stratus behavior:** `Delete` keeps the record at `end_id`. An `Add` whose records are all duplicates fails with `ALREADY_EXISTS` (502 from `/api/ops`), and the console sends one record per append, so `duplicates` in a successful append is always 0. `ReadOffset` stops one record short when it catches up with the tail and sends nothing for a max of 1, so `openTail` asks for one more and stops at the limit.
- **Read limits:** the server refuses a `ReadRange` over `StreamInfo.maxRangeRecords` (128 by default), so `readRange` splits a longer one. A `FindByTime` page is also cut at 32000 bytes, so it can hold a single record.
- **Times:** typed times are local and the browser sends them as RFC 3339. It fixes them once per search, because a page token is only valid with the same start and end, and `1h` moves. `findByTime` extends the end to its whole millisecond, since the server compares nanoseconds. Only `FindByTime` returns write times. When nothing was written since a time it returns an empty page, not an ID, so `firstIdSince` starts a tail after the last ID it read before the search.
- **Tail errors:** `EventSource` cannot read a failed response, so errors before the stream starts go out as an SSE `error` event when the client accepts `text/event-stream`, and as JSON otherwise.
- **Proxy body limit:** proxy buffers bodies and cuts them at `experimental.proxyClientMaxBodySize`. Keep it above the 12 MiB limit in `/api/ops`, or that route cannot answer 413.
- **Standalone builds:** `next build` recreates `.next/standalone` and file tracing copies the repo's `.data/connections.json`, tokens included, into its `.data`. The Docker image is not affected because `.dockerignore` excludes `.data`, and the e2e server deletes the copy before starting. To run it outside Docker, copy `.next/static` to `.next/standalone/.next/static` first. The process renames itself `next-server`, so find it by port to stop it.

## Testing against Stratus

Never write to a real server to test. Start a throwaway one and name it explicitly with `?conn=<id>`:

```bash
docker build -t stratus-e2e -f app.Dockerfile https://github.com/barnowlsnest/stratus.git#v1.15.0   # or any release tag
docker run -d --rm --name stratus-scratch -e WAL_DIR=/usr/wal -e HOST=0.0.0.0 \
  -p 127.0.0.1:8001:8000 stratus-e2e
```

`barnowlsnest/stratus:latest` is not published anywhere; it exists only where someone built it locally.

## Dependency

`ts-stratus` is pinned to a commit in `package.json`. Bump it deliberately, and refresh the lockfile with it.
