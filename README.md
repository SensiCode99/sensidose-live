# sensidose-live — SensiDose Listening Party server

The party server for **SensiDose** (https://games.sensicode99.com/music/).
One person hosts a listening party: they get an invite link with a party
code, friends open it, and everyone's player stays in sync — the host's
play / pause / track changes are relayed to every guest, and the page can
show who is in the room (the little characters walking around the bottom
of the visuals).

Built like **sea-snake-live**: a Cloudflare Worker with one **Durable
Object per party code**. Room state (who's here, who hosts, the last
known playback state) lives in that object. Empty rooms just idle.

## Status

**Staged, NOT deployed.** Nothing to do until Rich deploys it (below).
Until then the music page's party button should treat the server as
offline and keep solo mode working.

## Deploy (Rich's PC — same drill as Sea Snake)

Open PowerShell, go to this folder, and deploy:

```powershell
cd sensidose-live
npx.cmd wrangler deploy
```

That's it. Same Cloudflare account as sea-snake-live, so no new login in
the usual case (if it asks, `npx.cmd wrangler login` first, same as
before). No secrets, no dashboard steps, no database to seed. The first
deploy puts it at:

- https://sensidose-live.sensimillhai.workers.dev

Check it worked:

- Open https://sensidose-live.sensimillhai.workers.dev/health — you
  should see `{"ok":true,"service":"sensidose-live"}`.
- Then open the SensiDose page, start a party, and open the invite link
  in a second tab: both tabs should show both people in the room and
  play/pause together.

Run it locally first if you ever want to poke at it:

```powershell
npx.cmd wrangler dev
```

## Routes

| route | what |
| --- | --- |
| `GET /` | tiny status text |
| `GET /health` | `{"ok":true,"service":"sensidose-live"}` |
| `GET /party/<CODE>` | WebSocket upgrade into party `<CODE>` |
| `GET /ws?party=<CODE>` | same room, query-string form |

Party codes are case-insensitive (`SMOKE1` and `smoke1` are the same
room) and are normalized to letters/digits/`-`/`_`, max 32 chars.

## Wire protocol (JSON messages)

Client → server:

| message | meaning |
| --- | --- |
| `{t:"join", name, host?:true}` | join with a display name. `host:true` claims the host seat **if it's free** — a second claim while a host is present just joins as a guest. A host who reconnects and re-sends it re-claims the seat. |
| `{t:"state", index, playing, time, trackId}` | **host only** — current playback state. Sent on play/pause/track/seek and on a `need-state` nudge. State from anyone else is ignored. |
| `{t:"request-state"}` | guest asks for the current state. |

Server → clients:

| message | meaning |
| --- | --- |
| `{t:"presence", users:[{name, host}]}` | the full roster, broadcast whenever it changes (join, leave, host claim). |
| `{t:"joined", name}` | someone walked in (sent to everyone else). |
| `{t:"left", name}` | someone walked out (sent to everyone remaining). |
| `{t:"state", index, playing, time, trackId, serverTs}` | the host's state, broadcast to guests on every host update. `serverTs` is the server's clock at relay time, for drift math. |
| `{t:"need-state"}` | **host only** — a guest sent `request-state`; the host should answer with a fresh `state`. |

How `request-state` flows: if a host is connected, the server forwards
`{t:"need-state"}` to the host, and the host's next `state` broadcast
answers everyone. If no host is connected, the server answers the
requester directly from the last known state. A guest who joins late
also gets the last known state immediately, so they land mid-song
instead of at zero.

Rules of the room:

- **One host.** The host is the only source of playback truth.
- **Host leaves → the seat opens.** No automatic host migration in V1;
  the next `join` with `host:true` (usually the host reconnecting)
  takes the seat. Guests keep the last known state meanwhile.
- Names are display-only, trimmed to 24 characters.
- Bad JSON and unknown message types are ignored, never fatal.

## Files

- `src/index.js` — worker router + `PartyRoom` Durable Object (the
  Cloudflare shell: sockets in, JSON strings out)
- `src/party.js` — the whole protocol as a plain class (roster, host
  seat, state relay), with no Cloudflare APIs so it can be tested in
  plain Node — same split as sea-snake's `arena.js` / `index.js`
- `wrangler.toml` — worker name `sensidose-live`, DO binding
  `PARTY_ROOM`, migration `v1`
- `package.json` — `deploy` / `dev` / `test` scripts
- `test/harness.mjs` — local protocol test (no Cloudflare needed)

## Local test

```powershell
node test/harness.mjs
```

Drives the party logic with fake peers and asserts the full flow:
join/presence/joined, host-only state, second host claim refused,
request-state → need-state → state relay with `serverTs`, late-joiner
catch-up, left/presence on disconnect, host seat re-claim, and junk
input not breaking anything. (This was also smoke-tested end-to-end
against `wrangler dev` with real WebSocket clients on both routes
before staging.)
