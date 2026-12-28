# stratus-ui

Web console for [Stratus](https://github.com/barnowlsnest/stratus) streams: browse records, find them by time, live tail, append, delete, reconcile and manage consumer groups, in the default stream or any topic. It talks gRPC to a Stratus server through [`ts-stratus`](https://github.com/barnowlsnest/ts-stratus), from the Next.js server only.

![The records page showing a stream of order events, with stream info and commands beside it](docs/screenshots/records.png)

It is a single-user console with no login of its own, made to run on your machine or behind your own access control. See [Security](#security).

## What it looks like

These are captures of the real console against a real Stratus server, with made-up order events as the data.

**Inspect a record.** Click any record to read its payload as formatted JSON, text or hex, then copy it or download it.

![A record opened in a dialog, showing an order.shipped event as formatted JSON](docs/screenshots/record-detail.png)

**Find records by time.** Enter a start time, and an end time if you want one, to list what was written then.

![The TIME tab listing the records written in the last hour, each with its write time](docs/screenshots/find-by-time.png)

**Watch records arrive.** Live mode follows the stream from any ID or time and shows the arrival rate.

![Live tail following the stream from record 20, receiving 3 records per second](docs/screenshots/live-tail.png)

**Append a record.** Type a payload or upload a file. The result shows the ID it was given and the stream's new range.

![The Operations page after an accepted append, which added record 37](docs/screenshots/operations.png)

**Trim the stream.** Delete removes the records before an ID and reports what went. The record with that ID stays.

![The Operations page after deleting records 1 to 9, leaving the stream at 10 to 37](docs/screenshots/delete.png)

**Read through a consumer group.** The GROUPS page lists the groups of the current topic and how far behind each one is. Join one to receive its records and ack or nack them.

![The Groups page with two consumer groups, and the four records the console holds as a consumer of one of them](docs/screenshots/groups.png)

**Manage servers.** Every saved server is checked when the page opens, and one that is down shows the reason. Tokens stay on the Next.js server.

![Saved servers, one online and one offline with a name resolution error, beside the form for a new link](docs/screenshots/connections.png)

**Test before saving.** A link that cannot be reached explains why, and you can retry or edit it.

![A connection failed dialog showing a refused connection, with dismiss, edit and retry buttons](docs/screenshots/connection-failed.png)

## Behavior and limits

Measured against `barnowlsnest/stratus`:

- **Topics** are separate streams on one server, each with its own records, IDs (from 1) and dedup keys. The TOPIC box in the header picks the one that every page reads and changes; empty is the default stream. The choice is kept per server for the browser tab. LIST shows the topics the server has, to pick from; a name can also be typed, and is used exactly as typed, spaces included. The list needs Stratus v1.15.0 or newer; on an older server, type the name.
- **A new topic** is created by the first append to it. Until then the console says it does not exist. A name is at most 127 bytes, a server allows 64 topics by default, and the console cannot remove one. Topics need Stratus v1.11.0 or newer; an older server refuses any topic but works as before without one.
- **Consumer groups** belong to one topic. The GROUPS page shows, for each group, the last ID it is done with, how many records after that are not acknowledged, and its connected consumers. It follows AUTO-REFRESH, and needs Stratus v1.15.0 or newer.
- **A new group** starts at the ID you give, or at the topic's first record. The server creates a group only when a consumer joins it, so the console joins and leaves again. When no record is waiting for the group, that takes 2 seconds. A name that is taken is refused, and a server allows 16 groups per topic by default.
- **Joining a group** (JOIN) makes the console one of its consumers. Records arrive as the server hands them out and stay listed until you ack or nack them, one at a time or, for an ack, all at once. MAX UNACKED is the most you hold, and ACK TIMEOUT how long you may hold one; the server has no default for either. Holding a record too long ends the read, and what you held goes back to the group. LEAVE, closing the tab, or changing page, topic or server leaves at once. The console never joins again by itself. A record may arrive more than once.
- **Moving a group** sets the next record it gets, from the topic's first ID to the one after its last. The server refuses to move or delete a group while it has consumers.
- **Delete** removes the records before the ID you enter. The record with that ID stays and becomes the first one, so a stream cannot be emptied. The Stratus server behaves this way, and the form says so.
- **Append** takes records just under 4 MiB on a default server. A dedup key seen within the server's dedup window (default 1m) is refused with `ALREADY_EXISTS` and nothing is written.
- **Find by time** (the TIME tab) lists the records written from a start time to an optional end time, both included, with the time the server wrote each one. LOAD MORE gets the next page. Times are typed as in `stratuscli find`: `1h` (that long ago), `09:00`, `2026-01-02`, `2026-01-02 09:00`, with seconds if you like, all in your browser's time zone, or RFC 3339 with its own. A time after the last record finds nothing. It needs Stratus v1.14.0 or newer, and records from before the server stored write times are never found.
- **Timestamps** are the server's write times in the TIME tab. In RANGE and LIVE they are when your browser received the record, because Stratus returns write times only for a search by time.
- **Range reads** show at most 500 records, read in parts when the server allows fewer at once (128 by default). A response over 32 MiB is refused with a message to narrow the range, so records averaging over about 65 KB need a narrower range than the default window.
- **Live tail** starts at an ID, or at the first record written since a time; if there is none yet, at the next record. It returns exactly MAX RECORDS (up to 100,000) with a timeout of up to 3600s. A batch over 32 MiB stops the tail with a message to lower MAX RECORDS or start later. Closing a tab ends the gRPC call on the next record or at the timeout.
- **Request bodies** are limited to 12 MiB for operations and 64 KiB for connection forms.
- IDs and counts above 2^53 are refused rather than rounded.

## Development

Requires Node 24.21.0 or newer (`nvm use` reads `.nvmrc`).

```bash
npm ci
npm run dev        # http://localhost:3000
npm run typecheck
npm run build
```

GitHub Actions (`.github/workflows/ci.yml`) runs the typecheck, the build, a Docker image build and the end-to-end tests on every pull request and every push to `main`. It publishes nothing.

### End-to-end tests

The tests drive the production build through its API and a real browser, against a real Stratus. They write and delete records, so they only ever talk to `127.0.0.1:8001`, a throwaway server you start first:

```bash
docker build -t stratus-e2e -f app.Dockerfile https://github.com/barnowlsnest/stratus.git#v1.15.0   # or any release tag
docker run -d --rm --name stratus-scratch -e WAL_DIR=/usr/wal -e HOST=0.0.0.0 \
  -p 127.0.0.1:8001:8000 stratus-e2e

npx playwright install chromium    # once
npm run test:e2e
docker stop stratus-scratch
```

If you have a local `barnowlsnest/stratus:latest` image, `npm run test:e2e:local` does the last three steps for you: it starts the throwaway server from that image, runs the tests, and stops the server whether they pass or fail. The image is not published, so build it yourself first.

CI uses the latest Stratus release, built from source, and the latest commit on the `ts-stratus` default branch, not the commit pinned in `package.json`. A new upstream release can therefore fail a pull request that changed nothing related.

### Screenshots

`scripts/readme-screenshots.mts` regenerates `docs/screenshots`. With the throwaway server from the end-to-end section running and empty:

```bash
npm run build
rm -rf .next/standalone/.data
cp -R .next/static .next/standalone/.next/static
PORT=3100 HOSTNAME=127.0.0.1 STRATUS_ADDR=127.0.0.1:8001 node .next/standalone/server.js &
node scripts/readme-screenshots.mts
kill %1
```

## Docker

```bash
docker build -t stratus-ui .

docker run --rm \
  -p 127.0.0.1:3000:3000 \
  -v stratus-ui-data:/app/.data \
  -e STRATUS_ADDR=host.docker.internal:8000 \
  stratus-ui
```

`-p 127.0.0.1:3000:3000` is what keeps the console reachable from this machine only. A bare `-p 3000:3000` publishes it on every interface.

| Variable | Purpose |
| --- | --- |
| `STRATUS_ADDR` | Address of the default connection (default `localhost:8000`). Inside a container, `localhost` is the container itself; use `host.docker.internal` for a server on the host. |
| `STRATUS_TOKEN` | Bearer token for the default connection. |
| `STRATUS_UI_ALLOWED_HOSTS` | Comma-separated hostnames allowed besides `localhost`, `127.0.0.1` and `[::1]`. |

The default connection is only created on first start. Connections you add in the UI persist in the `/app/.data` volume.

## Security

The console has no login, so whoever can reach its port can use it, including its saved connections and their tokens. Run it on localhost, as the command above does. For remote access, put it behind something that authenticates, such as an SSH tunnel, a VPN or an authenticating reverse proxy.

- **Other websites are blocked.** Only the console's own pages can call its API. Requests from other sites and for other hostnames get a 403. Behind a reverse proxy or a custom hostname, list the hostnames in `STRATUS_UI_ALLOWED_HOSTS`.
- **Tokens stay on the server.** The browser never receives them. They are stored in plain text in `.data/connections.json`, with mode 0600.
