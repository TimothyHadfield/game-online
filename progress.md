# progress — game-online

## START HERE
Read this, then README.md (API + Changelog) and CLAUDE.md (commands). Last updated 2026-12-30 (a host whose saves are refused is told, stamp **7fa634ee**; before: f6b7aa0c, a77165e1, c3c49b24, 9e5f984d).

## Goal right now
Shared online layer for ~25 game sites: "regular play online with a computer or other online players" (Tim). $0, Firebase Spark only.

## Status
| Part | State |
|---|---|
| Firebase project `th-board-games` | Created 2026-10-19 via CLI. Web app, Firestore (default), **anonymous auth on**. No billing. |
| Rules + sweep indexes | **Deployed 2026-10-27 (v2)**: room `frames`, hand `pub`/`toAct`, takeover also needs room `updatedAt` stale. 89/89 emulator tests. |
| online.js | **v2 (10-27): about one room write per turn** (batched frames; see README §4–5 + Changelog). local 7, v2 7, e2e 3+1+3+21. Games must re-copy online.js. |
| Cost | Measured per game with `test/cost.mjs` (26 games + Bank): about −38% writes/reads. Busy day ≈ 47K writes / 105K reads (was 75K / 169K): still far over the 10% guard (2K / 5K). Bank 552 → 440 writes per game. Lost Cities (not built): reasoned ≈ 400 writes per 2-person 3-round match (~170 moves × 2.4 writes/move, the measured rate of 2-person games like Connect Four / Stratego / Battleship). |
| Game copies | v2 online.js re-copied (byte-identical, `.gitattributes -text`) into 24 games on 10-27. **Not yet:** Ticket_to_Ride and Bank (other builders were working there); Secret_Hitler and Cribbage have their own online files. |
| Switch-ons | Catan, Cribbage, Wavelength, Bank stay **OFF** (don't fit the guard). Part B (open tables, quick match, rematch, chat, timer) **not built** (no budget). |
| 2026-10-27 release | Away player → computer plays FOR them after 60 s (`turnTimeoutSec`); seat handed back on return / tap / `reclaim()`; host takeover 43 s measured (was ≥75 s); "Online play couldn't load. Check your internet and try again."; new host's first move waits for the table. Games must re-copy online.js (README Changelog). |
| Earlier fixes | 10-20: seats belong to a login (uid); stale tap `{ok:false, stale:true}`; empty seats offline; sign-in retry; createRoom one write. |
| 2026-12-16 Find players | Tim: a "find user" button (few people online) and 2-digit codes. Built: `findPlayers()` drop-in button + live sheet, `watchOpen()`, open-room board `games/{g}/open/{code}` (rule block 9), codes 10–99 unique per game. **Rules + index deployed** after 158/158 emulator checks (12 new failed on old rules); e2e part 13 (6 checks, failed on old online.js); full suite green (local 7, v2 7, e2e 3+1+3+6+21). **In 26 games, live:** Bank, Battleship, Carcassonne, Checkers, Clocktower, Clue, Codenames, Connect_Four, Coup, Cover_Your_Assets, Dominion, Evolution, Exploding_Kittens, Hearts_Spades, King_of_Tokyo, Monopoly, Pandemic, Risk, Seven_Wonders, Splendor, Stratego, Texas_Holdem, Wavelength, Werewolf, Mystery_Face, Same_Word. Each: live online.js has findPlayers, 393 px shot with button + sheet, no console errors. Two-browser on LIVE (one tap from the list joins, then a move): Connect Four, Coup, Same Word (scratch script, not in repo). Catan, Ticket_to_Ride and Skull_King have both since then too (12-30: they run f6b7aa0c). **Still to do:** only Cribbage and Secret_Hitler (own online files). |
| 2026-12-18 Friends rules (block 11) | For the Hub's Friends tab (plan `Hub/docs/friends-elo-plan.md`, phase 3a): `codes`, `friendships`, `summaries`; `profiles` may now carry a one-time `code`. `test/friends.rules.test.js` 58 checks (17 failed on the old rules); rules 158 + backup 44 + friends 58 pass; the Hub's two-user page test (`Hub/tests/friends.emu.mjs`) runs from here. `online.test.mjs old` hit the known emulator Listen-stream flake (RESOURCE_EXHAUSTED) on old and new rules alike. |
| 2026-12-30 (night) Refused saves | Stamp **7fa634ee**: since 160b244 (11-19) a host whose saves were refused (daily limit used up) only got `snap.problem`, which almost no game shows. "error" is now also emitted once per outage. `test/v2.test.mjs` 18 (3 failed on f6b7aa0c), 22 with `OLD_JS`; `sdk.refuse(uid, ops)` in fakefs refuses writes. Pushed 12-30 to all 33 games that ran f6b7aa0c (Werewolf and 32 more); **not** Catan, Skull_King, Ticket_to_Ride (their own chat; they already toast `snap.problem` themselves, so drop that or the message may show twice). Werewolf's saved-room loader refused 2-digit codes (Resume online was lost on reload): fixed; no other game had it. |
| 2026-12-30 (evening) The host leaves | Stamp **f6b7aa0c**: a finished room is handed over instead of deleted (the friend's result was wiped), and the leaving host no longer reads "Cannot read properties of null (reading 'indexOf')". Copied into every game that had a77165e1; Catan, Skull_King and Ticket_to_Ride are updated from their own chat; Cribbage, Secret_Hitler and Venture Lab have their own online files. `test/v2.test.mjs` 14 (3 new ones failed on a77165e1), 18 with `OLD_JS=<older online.js>` (old + new copies mixed both ways). `test/hostleaves.browsers.mjs <game id> <folder>`: two Chrome guests on the emulators. |
| 2026-12-30 Leaving after the end | Stamp **a77165e1**: a guest who leaves a finished game keeps their name (was "X (computer) wins"). |
| 2026-12-30 Match id + invites | Stamp **c3c49b24**: `snap.matchId` (`<gameId>_<code>_<createdAt ms>`, one id per game although codes 10-99 repeat), `inviteUrl` / `readInvite` / `shareInvite`, `joinRoom(code, name, { made })` refuses an old invite, `noTakeover()` for rated games. In Connect_Four, Checkers, Splendor; other games keep 9e5f984d until they need it. `test/v2.test.mjs` 10 (3 failed on the old file); `test/invite.browsers.mjs <game id> <folder>` plays two games on code 42 in two WebKit browsers on the emulators (old Connect Four recorded only one of them). |
| 2026-12-30 Matches between friends (block 12) | **Rules + the `matches` index deployed.** `matches/{matchId}`: made by one player, joined within 60 s by their accepted friend, each adds their own `say` once; no edits, no deletes. Written by the profile kit (`Profile.match`), never by online.js: room seats stay anonymous. `test/matches.rules.test.js` 44 checks (8 failed on the old rules). `test/match.browsers.mjs <game id> <game folder> <hub folder> [shots]`: two signed-in friends play a real game on the emulators, then the Hub, then a second device; `PART=rating` plays the rating cases (leave, host leaves, one-sided, disagreeing), `PART=others` a guest and `OLD=<old build>`; `ENGINE=chromium` for Chrome. `test/rooms.browsers.mjs` plays several rooms in a row. Game ids: connect-four, checkers, stratego, battleship. |
| Demo | Live on Pages. Two-browser test passes on the LIVE site (WebKit iPhone size + Chromium). |

## Online-guard numbers (Tim 10-27: busy day must stay under 10% of the free quota for a new feature)
v2 per-game table: README §5. Raw runs: `cd test && node cost.mjs [game…]` (`ONLINE_JS=<old copy>` for before). Normal day = 30 players, 5 at once; busy = 10×. One 3-person Bank game ≈ 440 writes, so even a normal day of Bank (~10 games) ≈ 4.4K writes.
Old (pre-v2) heartbeat cost per room-hour (writes / reads): 2 players 300 / 600 (was 288 / 576), 3 players 360 / 1,080 (was 432 / 1,296), 4 players 420 / 1,680 (was 576 / 2,304). Normal day 30 players × 45 min; busy 10×. Worst case (all 2-player rooms, busy) = +12 writes/h × 112 room-hours ≈ +1,350 writes (6.7% of 20k) and +2,700 reads (5.4% of 50k). Rooms of 3+ cost less than before. AFK takeover/reclaim ≈ 1–3 writes each, rare. Reasoned from the beat intervals, not measured on the real project.

## Standing instructions
- Tim: "build regular play online with a computer or other online players for all the games … that match exactly the play of the in-person game." Money $0.
- Tim 2026-10-27: "For Online play, talk to me before you're going to set something up that requires anything more than the firebase system we already have set up or takes up a large portion of our free plan that we have."

## Traps
- **2-digit codes (12-16):** a game's own join check must accept them (several had `code.length !== 5`; Checkers' cleaner even stripped digits). New games: test joining with "42". Finished/abandoned rooms keep their code until swept (expireAt 2 days); createRoom looks first and falls back to 5 characters after 25 taken codes.
- `findPlayers` copies the Join button's class minus `primary`; in a few layouts it needed one line of game CSS (Coup sheet width, Werewolf `.join-row` wrap, Exploding Kittens grid column).
- **Games load `online.js?v=<stamp>`** (`node tools/stamp.mjs`, a content hash; v2 = `a3d0418b`). After any change to online.js, every game copy needs the new stamp; `node tools/stamp.mjs --check <game>...` lists stale ones. Stamped 2026-10-27: 25 games. NOT yet: Seven_Wonders, King_of_Tokyo, Coup (builders were in them); Secret_Hitler has its own online.js.
- **Firestore TTL policies need billing.** The deploy fails with "billing disabled" and leaves the old rules unreleased. Never add `ttl: true`. Cleanup = rules let anyone list/delete only expired docs + `sweep()` on createRoom.
- Sweep queries must use a cutoff about 10 min in the past: client clocks run ahead of `request.time`, and rules then deny the list.
- `withSecurityRulesDisabled` doesn't return the callback's value (use an outer variable).
- WebKit logs aborted Firestore channels as "access control checks" page errors on reload. That's noise; two-browsers.mjs separates it.
- Headless runs make stray anonymous users in th-board-games (harmless).
- Port 8765 may be used by another agent's server; the tests used 8931.
- **Emulator Listen-stream bug** (cloud-firestore-emulator v1.21.0): firestore-debug.log shows "Failed to frame message … knownLengthPendingAllocation reached 0" (a race in the emulator's ListenStream.notifyReset); the client sees RESOURCE_EXHAUSTED "Received message larger than max" or "Call cancelled", and e2e steps time out at random (often "gus playing" / joins). Same on the old code. Rerun; about 1 run in 3 was fully green on 10-27. `node online.test.mjs 10` / `11` / `12` / `old` runs one part; `ONLINE_JS=<path>` / `RULES_FILE=<path>` point the suites at another copy (fail-first checks).
- `test/seat-takeover-browsers.mjs` needs ~3 min: a player only counts as away after 130 s, and by then a computer may already be playing his seat (the test accepts either).
- **v2 batching:** `room.toAct`/`room.pub` can be up to 20 s behind the host's real state; use `snap`/`view()`, never the raw room doc. The rules check moves against `room.toAct`, so the host flushes whenever a non-host newly has to act.
- `getDocs` on a collection the client listens to can miss its own latest write: `close()` deletes its own presence doc by name.
- `test/fakefs.mjs` bills like Firestore on a virtual clock; it matched the emulator's writes for High Card (51 vs 48–51). Checkers' engine seeds from the clock, so its runs vary.
- Old clients (pre-10-27 online.js) as host beat every 25 s; with the 40 s rule a new-client guest may take over after one missed beat. Harmless (takeover is lossless) and gone once every game re-copies.

## Decisions
- Host-authoritative (the host's browser holds the full state); per-seat `hands/{uid}` readable only by that uid.
- Host takeover after 40 s without any host sign (beat, room write, answer) once the table waits on the host ≥10 s, enforced by the rules (presence + room `updatedAt`). Host beats 15 s only while the table waits on it, else 60 s. Players beat 60 s, away after 130 s.
- v2: moves batched into room `frames` (≤200); room written when a non-host must newly act, seats change, game over, 2+ friends need news, or 20 s; one waiting friend gets `pub`/`toAct` in their hand doc. Friends replay frames.
- Away-player computer: only for OFFLINE players, after `turnTimeoutSec` (default 60) of waiting on them; seat keeps the owner's uid (`auto`) so their own login takes it back. Online-but-slow players are never replaced.
- Host `setSeat(i, "computer")` mid-game keeps the owner (reclaimable); `leave()` and host Allow are the ways a seat changes owner.
- Join via notes that the host processes, so only the host ever writes the room doc (reclaim is a join note too).
- Mid-game rejoin = same uid walks straight back in. A different uid with a seated name (human or computer-for-owner): host Allow / Deny (default deny; joiner waits up to 2 min), or the host marks the seat open.
- Built-in Allow/Deny card only shows when the game has no `seatRequest` listener (plain #1a1e2b / #e8eaf0 / #6ea8fe, bottom of screen, text via textContent).

## NOT verified
- **Seat change in a refused save (12-30, by reading):** `flush(extra)` that fails is retried as `flush()` without `extra`, so that seat change may not reach the server. Older than the 12-30 change; not tested, not fixed.
- **Missed joins in WebKit (12-30):** Battleship on the emulators, several rooms in a row on the same two pages: from about the 3rd-6th room the host sometimes never sees the join ("The host didn't answer. Are they still there?"). The Battleship build before the ratings does it too; Chrome doesn't. Cause unknown (suspect: the emulator's stream in WebKit). Not checked on real iPhones.
- A real iPhone (Safari backgrounding → host takeover timing, tap-to-reclaim, sleep detection).
- Quota use at scale: per-game counts are measured on the billing fake with simulated players (2–10 s think time); real players, real phones and the busy-day mix are assumptions.
- v2: rollback of up to ~20 s of unsaved moves when the host vanishes; watchers see other players' moves up to 20 s late (Tim may dislike).
- Coup's "server said no once after a reload" was NOT reproduced (10-20).
- createRoom speed under load: not timed under real load.
- The silenced auth/network-request-failed rejection: not reproduced.
- 60 s default turn timeout and the "any tap takes the seat back" behaviour are builder choices (Tim's call if he wants different).
- Find players (12-16): two-browser join only on Connect Four, Coup, Same Word; the other 23 games only show the button and an empty list (headless, 393 px). Real iPhone numeric keypad not seen. Old 5-letter links/saved rooms: rules + joinRoom accept them (tested), not tried in a browser. Builder choices for Tim: label "Find players"; all lobby rooms are listed (no hide switch); a room drops off the list when its host's page hasn't checked in for 7 min (the brief's "30 min no activity" read as "host's page closed"); codes 10–99 (no leading zero).
