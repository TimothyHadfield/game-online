# game-online — shared online play for the board/card game sites

One small ES module, `online.js`, gives every game site the same three ways to play:
**you vs computers on this device**, **pass-the-phone**, and **an online room with a short code**
where any seat can be a person or a computer. One free Firebase project (`th-board-games`, Spark
plan, no billing) serves all the games. Demo: <https://timothyhadfield.github.io/game-online/demo/>

## 1. Copy it in

1. Copy `online.js` into your site's `js/` folder **unchanged** (it already holds the project config;
   the config values are public by design, the security is in the rules).
2. Pick a `gameId`: lower-case letters, digits, dashes, unique across Tim's games. Use these:
   `ticket-to-ride`, `monopoly`, `coup`, `werewolf`, `clocktower`, `holdem`, `hearts`, `spades`,
   `skull-king`, `codenames`, `dominion`, `carcassonne`, `cover-your-assets`, `exploding-kittens`,
   `clue`, `battleship`, `connect-four`, `stratego`, `checkers`, `risk`, `pandemic`, `splendor`,
   `king-of-tokyo`, `seven-wonders`, `evolution`. (The demo uses `high-card`.)
3. **No rules file, no Firebase CLI, no deploy in your repo.** The rules here are game-agnostic and
   already deployed. Do not create your own Firebase project or `firebase.json`.
4. Load it with the kit's cache stamp, `online.js?v=<stamp>`, where the stamp is what
   `node tools/stamp.mjs` prints (from online.js's content, so it changes exactly when online.js
   does). Use the same stamped URL in every import of it in the game, and bump the `?v=` of the
   file holding the import (plus pwa.js `data-version`). `node tools/stamp.mjs --check <game folder>`
   lists any stale reference. A phone then can't keep an old copy and play a room with mixed code.
5. The Firebase SDK (~250 KB) loads only when the player first opens online play
   (`createOnline` does a lazy `import()` from gstatic). Local play never touches the network.

## 2. Your game supplies pure functions

```js
export const game = {
  id: "hearts",                 // default gameId
  minSeats: 4, maxSeats: 4,
  setup(nSeats, options, rng, seats) { return state },   // seats = [{kind, name}]; state must be JSON-safe
  toAct(state) { return [seat, ...] },                   // seats allowed to move NOW (several = simultaneous)
  apply(state, seat, action, rng) { return newState },   // THROW on an illegal move. May mutate (gets a copy).
  publicView(state) { return {...} },                    // what everyone may see
  privateView(state, seat) { return {...} },             // ONLY this seat's secrets (hand, role, …)
  bot(ctx, seat, rng) { return action },                 // ctx = { pub, mine, state } — use pub+mine to play fair
  isOver(state) { return bool },
  skipBot(state, seat) { return bool },                  // OPTIONAL. true = a computer leaves this step to the people
};
```

`skipBot` is for a step any person may tap on (counting the cards): `toAct` lists everyone, and a computer that took
over a seat would otherwise move it on after `botDelayMs`. It is only heard while a person is in `toAct` too, so a
table can't hang. It runs on the host's device, so it works as soon as the host has it.

Rules of thumb:
- **`state` must survive `JSON.stringify`** (no Maps, Sets, class instances, functions, `undefined` in arrays).
- **`rng` is the only randomness** — never `Math.random()` inside `apply`/`setup`.
- **`privateView` holds secrets only.** Anything everyone can see goes in `publicView`. Only changed
  private docs are written, so keeping them small and stable saves the free quota.
- `publicView` must never include another player's hidden cards/roles. Write a node test that
  checks `JSON.stringify(publicView(s))` and `privateView(s, 1)` don't contain seat 0's secrets.
- Turn order, legality and scoring all live in `apply`; online.js only checks "is this seat in `toAct`".

## 3. API

```js
import { createLocal, createOnline } from "./online.js";

// --- on this device (you + computers, or pass-the-phone with several 'human' seats)
const room = createLocal({ game, seats: ["human", "computer", "computer", "computer"],
                           options: {}, names: ["You"], botDelayMs: 600 });
room.on("change", (snap) => render(snap));
room.start();                 // first "change"
room.act({ card: 12 });       // moves for the human whose turn it is (or room.act(a, seat))
room.view(seat);              // snapshot from a given seat (pass-the-phone)

// --- online
const online = createOnline({ game, gameId: "hearts", botDelayMs: 700 });
online.on("change", (snap) => render(snap));
online.on("error", (msg) => toast(msg));           // plain-English message

await online.resume();                              // true if a reload put us back in our room
const { ok, code, message } = await online.createRoom({ name: "Tim",
      seats: ["human", "empty", "computer", "empty"], options: { jackOfDiamonds: true } });
await online.joinRoom("K7M2Q", "Sam");              // { ok, seat } or { ok:false, message } (left:true = you left first: say nothing)
await online.setSeat(2, "empty" | "computer");      // host, lobby. During play: "computer" (plays the seat; the owner's phone can take it back) or "open" (offer it up)
online.on("seatRequest", (rq) => ask(rq));          // OPTIONAL. host: rq = { uid, name, seat, seatName, allow(), deny() }
await online.allowSeat(uid); await online.denySeat(uid);   // host: same as rq.allow() / rq.deny()
await online.setOptions({ ... });                   // host, lobby
await online.start();                               // host; empty seats become computers
await online.act(action);                           // your move (checked again by the host's apply)
await online.reclaim();                             // take your seat back from the computer playing it for you (automatic on return / any tap)
await online.leave();                               // player: seat becomes a computer. Host: hands over (also after the end), or closes when nobody else is here
await online.close();                               // host: end the room for everyone, delete it now
const stop = online.watchOpen(({ rooms, error }) => …); // this game's waiting rooms, live: [{ code, name, seats, free, createdAt, at }]

// "Find players" button for the game's own online screen (one call at boot; survives re-renders)
import { findPlayers } from "./online.js";
findPlayers({ online: () => getOnline(), code: "#oCode", join: "#oJoin", create: "#oCreate" });
```

`findPlayers` puts a button (Join's class, minus `primary`) right after Create (or `after:`), and
sets the code box to `inputmode="numeric"`. Its sheet lists this game's waiting rooms, newest
first; a tap types the code into the game's box and clicks the game's own Join (or calls
`onJoin(code)`), so the game's lobby, start and reconnect are unchanged. With none waiting it
says "No one is waiting right now." and offers "Make a room and wait" (clicks Create, or `onCreate()`).
**Games that check the code length (`!== 5`) must accept 2-digit codes too.**

Every call returns `{ ok: true, ... }` or `{ ok: false, message }` — it never throws.
`act` may return `{ ok: false, stale: true, message }` when your screen was one update behind:
show the message gently (or nothing) and let the player look again; no `error` event fires.

### The snapshot your UI renders (same shape local and online)

```js
{
  mode: "local" | "online",
  status: "lobby" | "playing" | "finished" | "joining" | "closed" | "left" | "none",
  code: "K7M2Q",                 // online only; show it big so friends can type it
  seats: [{ kind: "human"|"computer"|"empty", name, online, isHost, open, auto }],  // online: computer, or a present human (never an empty seat); open: host offered it up; auto: a computer playing it for its away owner
  mySeat: 1,                     // -1 if not seated
  isHost: false,
  hostAway: false,               // host's heartbeat lost; another player takes over within ~45 s
  options: {...},
  pub:  publicView(state),       // null in the lobby
  mine: privateView(state, mySeat),
  toAct: [2], myTurn: false,     // myTurn is false while a computer plays your seat
  autoPlay: false,               // true = a computer is playing your seat (you were away); any tap takes it back
  seatRequests: [{ uid, name, seat, seatName }],  // host only: people asking for someone's seat
  askingHost: false,             // while status is "joining": true = waiting for the host to Allow
  error: null | "plain message",
}
```

### Seats belong to a login, not a name

Mid-game, **the same browser** (same anonymous login) gets its own seat back at once, after a reload
or a closed tab (`resume()` or `joinRoom` with the code). **A different device typing a seated
player's name does NOT get that seat** unless:
- the host says **Allow**: online.js fires `"seatRequest"` on the host. If your game has no
  `"seatRequest"` listener, online.js shows its own small Allow / Deny card at the bottom of the host's
  screen (no game code needed). Unanswered = no seat; the joiner gets
  "That seat belongs to someone else, ask the host." on Deny, or after 2 minutes.
- or the host marked the seat open with `setSeat(i, "open")` (a player's seat: whoever types that name
  next takes it; a computer seat: the next joiner takes it under their own name).

`change` is held back until your private doc matches the room version, so you never draw the new
table with the old hand.

## 4. What happens behind the scenes

| Thing | How |
|---|---|
| Room code | 2 digits, 10–99, unique per game while the room exists (createRoom looks before it writes; after 25 taken codes it falls back to the old 5 characters). Old 5-character codes still join and resume. Rooms can be fetched by code, never listed. |
| Find players | While a room is in the lobby its host posts a notice at `games/{gameId}/open/{code}` = `{ name, seats, free, createdAt, at, expireAt }` (no uids, no state): on create, when seats change, and every 3 min while the host's page is visible. Start and close take it down. Finders list ≤30 notices (rules: signed in, `limit ≤ 50`, one game only) and hide full rooms and notices not refreshed for 7 min (host gone). Cost: ~1 write per 3 min per waiting room, ~1 read per notice change per open Find sheet. |
| Join | Joiner leaves a note; the host's browser seats them in the first empty seat. Mid-game, the same login walks straight back into its seat; a **different** login typing an offline player's name needs the host's Allow (or an open seat). Only the host can write who sits where (rules-tested). |
| Moves | Host's own moves apply instantly. Others write a move doc; rules only accept it for **your seat, when your seat is in `toAct`**; the host applies it with your `apply` (illegal = dropped). |
| Batching (v2) | The host does **not** write the room after every move. Each move becomes a frame `{v, p, t}`; the room (with `frames`, up to 200) is written only when the game ends, seats change, a person other than the host newly has to act (the rules check `toAct` on the room), 2+ friends need news, or 20 s pass. If exactly one friend is waiting on news, the host writes only that friend's `hands/{uid}` doc, with `pub` + `toAct` added. Friends replay the frames one by one (computer moves still look step by step). Watchers may see other players' moves up to 20 s late. |
| Computers | Run in the host's browser, one step every `botDelayMs`. |
| Hidden info | `hands/{uid}` — only that uid can read it (rules-tested). The host's browser holds the full state (no free server can avoid that; accepted, same as Cribbage). |
| Presence | Heartbeat while the tab is visible: the host every 15 s **only while the table waits on the host** (lobby, its own turn, a computer's turn), otherwise every 60 s; players every 60 s. A room write counts as a host beat, a sent move as a player's beat. Friends listen only to the host's presence doc (not the whole collection). A player is "offline" after 130 s, the host after 40 s. |
| Away on your turn | If the table waits on a player who is **offline** for the turn timeout (default **60 s**, room option `turnTimeoutSec`, `0` = never), the host's browser lets a computer play that seat (`seats[i].auto`). The seat stays theirs: when their phone comes back (reload, rejoin, screen on, or any tap) it's handed back. Players who are online are never hurried. |
| Host leaves | `leave()` hands hosting to another online player, in the middle and after the end, so the others keep the result on screen. With nobody else online it deletes the room; a page still showing a finished game keeps it as it was. If the host just vanishes, the lowest online seat takes over once the table waits on the host (≥10 s) and the host has shown no sign for 40 s (beat, room write or answer); the rules check both the presence doc and the room's `updatedAt` are over 40 s old. Measured 43 s on the emulator. One missed beat does not trigger it. The new host reloads the full state (3 tries) and carries on; moves batched but not yet saved by the old host are lost (at most ~20 s of play), and the version jumps by 1000 so nobody waits for them. |
| Host's own copy | After every step the host writes `localStorage["online.host.<gameId>.<code>.<uid>"]` = `{ at, made, ver, keys, acts, s }`. Each save of `host/state` carries a random key `k`; the copy lists the last confirmed key and all sent since. It is used only if the server's `k` is in that list, `made` is the room's `createdAt`, and the game can read `s`. Version numbers can't decide that: two hosts can both write version 8. Dropped when the game ends, on leaving, when somebody else hosts, or after 2 days. Full or blocked storage: no copy. The version jumps by 1000 with a copy and without. |
| A move only once | `acts` (in `host/state` and in the copy) = per player the time of the newest played move and the last 20 move ids. A move note that is known, or more than 5 s older than the newest, is deleted and not played. |
| Leaving with no answer | `leave()` / `close()` never take more than about 3 s. The goodbye then goes on by itself while the page is open (every 10 s, 5 minutes); after that the "away" rules above take over. Going back into the room cancels it, also through a new `createOnline()` on the same page. |
| Reload | `resume()` reattaches (anonymous login persists in the browser). False with no internet, but the room is kept for the next try. A host goes on from its own copy (above). |
| Cleanup | `close()` deletes everything. Abandoned rooms: every doc has `expireAt` (2 days ahead, refreshed on each write; rules refuse more than 3). Firestore TTL needs billing, so instead **the rules let anyone list and delete only expired docs**, and `createRoom` sweeps up to 25 expired docs per collection (at most once per 6 h per browser). |

## 5. Free-tier budget (whole project, all 13 games share it)

Spark plan per day: **50,000 reads, 20,000 writes, 20,000 deletes**, 1 GiB stored. If it runs out,
online play stops until midnight Pacific (the error says so) — **it never costs money** (no billing account).

**Measured per game (v2, 2026-10-27)** with `test/cost.mjs`: every game's real engine, a host plus 1–2
friends thinking 2–10 s per move, the other seats computers, on a billing fake (`test/fakefs.mjs`) that
counts like Firestore (listener reads per changed doc, rule `get()`s, deletes). Checked against the real
emulator with `test/emu-cost.mjs` (High Card: fake 51 writes, emulator 48–51).

| Game (one full game) | Writes before → v2 | Reads before → v2 |
|---|---|---|
| Catan | 948 → 507 | 2,084 → 1,120 |
| Hearts | 2,775 → 1,704 | 6,038 → 3,544 |
| Risk | 2,014 → 982 | 4,861 → 2,356 |
| Monopoly | 1,293 → 790 | 3,274 → 1,915 |
| Hold'em | 1,206 → 532 | 2,698 → 1,220 |
| Coup | 385 → 184 | 788 → 409 |
| Ticket to Ride | 844 → 470 | 1,869 → 1,054 |
| Codenames | 124 → 70 | 320 → 189 |
| Bank (4 seats, 3 people) | 552 → 440 | 1,349 → 1,007 |

All 26 games: about **−38% writes and reads** (Bank only −20%: everyone may bank at any moment, so nearly every roll must reach every phone). What's left: a friend's move = 2 writes (the move + the
host's answer) + 1 delete; a room write ≈ 2–3 writes (room + full state + changed hands).
A busy day (300 players, 50 at once, spread over all games) ≈ **47K writes / 105K reads** (was 75K / 169K):
still over the free quota, so a busy day can stop online play until midnight Pacific (never costs money).

Keep games under it:
- Don't publish animation steps — publish **one state per move**; animate client-side from the diff.
- Keep `privateView` stable (sorted hands, no timestamps/counters that change every move).
- Prefer one action per decision (e.g. "pass these 3 cards" not 3 separate moves).
- Solo vs computers: always use `createLocal` (zero network).
- Don't poll; the snapshot listeners already push changes.

## 6. Testing your game

- **Engine tests (node):** `setup`→ random `bot` moves until `isOver`, thousands of times, asserting
  `apply` never throws for bot moves, `toAct` is never empty before the end, and the state round-trips
  through `JSON.parse(JSON.stringify(s))`.
- **Secrecy test:** for every seat `i ≠ j`, `JSON.stringify(publicView(s))` and `privateView(s, j)` contain no
  card/role that only seat `i` holds.
- **Local room test:** `createLocal` with all computer seats plays to `finished` (see `test/local.test.mjs`).
- **Two-browser check:** `test/two-browsers.mjs` here opens two headless pages against the real project;
  copy it and point it at your page.
- The security rules are tested once, here (`cd test && npm test`). Games don't redo it.

## Changelog

- **2027-01-01 (taps) — a tap is never lost because the room said something under the finger. Re-copy `online.js`.**
  Games redraw on every event; news between press and release took the button away, so no click came (Start, Join, any
  button). While something tappable is held down, events wait and are then told in the same order, none left out: right
  after the click, 400 ms after a release without one, or after 3 s. `act()` and `start()` let go first, so a player's own
  move shows at once. A picture that waited is dropped once the page is leaving that room. The open-rooms list waits too.
  Games change nothing. Tests: `press.browsers.mjs` (20 of 20 taps lost on e980ca45, 0 now), one in `v2.test.mjs`.

- **2026-12-31 (host reload) — the host's page can reload at any moment, and a room you left is silent. Stamp e980ca45. Re-copy `online.js`.**
  The host holds a friend's moves for up to 20 s before the room is written. If its page went away in that time, it came
  back to an older table: the moves were lost, and as the version numbers were lower than what the friend had seen, both
  waited for each other for about 45 s. Now:
  (1) the host keeps its table on its own device at every step and goes on from it after a reload, unless somebody else
  (another host, another tab) has saved since; (2) whenever a page starts hosting a running game, with its own copy or without, the version jumps by
  1000, so both screens go on with the that table at once (without a copy the moves since the last save are lost, as before);
  (3) every move that was played is remembered with the table, so a note that couldn't be deleted is never played twice;
  (4) after `leave()` no more pictures of that room reach `change` (only "closed" / "left"); a game's own "leaving" mark
  does no harm and isn't needed any more;
  (5) an answer that comes after `leave()` is silent too: `act()` then returns `{ ok: true, left: true }`, because many games
  show the message of any `ok: false`; (6) a tap the host makes on the older table, just after its reload, isn't played on the
  newer one. **`snap.v` can now jump: compare it with `===`, never expect +1.**
  No API, rules or wording change; no extra reads or writes (the same game costs exactly the same). Works with older copies
  in one room: the host's phone needs the new one for (1)-(3). `host/state` carries two more fields, `k` and `acts`.
  v2.test.mjs: 17 of the first 21 new checks fail on ff38d24e, and 8 later ones on the earlier stamp 8571b88c; online.test.mjs part 18 is the same on the real rules.

- **2026-12-31 (late) — a goodbye belongs to the page, and a join you left ends quietly. Stamp ff38d24e. Re-copy `online.js`.**
  Going back into a room now also stops the goodbye when the game made a **new** `createOnline()` in between (Bank and
  Battleship do), or was in another room meanwhile: before, the old goodbye landed later and the seat went to a computer.
  Leaving while the host hasn't answered your join ends that `joinRoom` at once with `{ ok: false, message: "", left: true }`
  and takes the ask back (before: up to 20 s later "No free seat in that room.", or you were seated in a room you had
  left). A second tap on Join gives both calls the same answer. **Game side:** after `joinRoom`, say nothing when
  `r.left` (a game with `r.message || "…"` would show its own words). No rules change; works with older copies.
  v2.test.mjs: 5 new checks fail on 0c088fd4.

- **2026-12-31 — leaving always finishes, and coming back always works; optional `skipBot`. Stamp 0c088fd4 (never in a game). Re-copy `online.js`.**
  `leave()` and `close()` answer within about 3 s, also with no connection or the daily limit used up (they used to wait
  for ever). The goodbye is now one transaction, which the library never keeps for later: this page tries it again every
  10 s for 5 minutes, and stops the moment the player goes back into that room; one already on its way is refused by the
  server once they are back. `joinRoom` by code also takes back a goodbye the host hadn't read. `resume()` answers false
  with no internet but **keeps the room** for the next try; it is forgotten only when the server says it's gone, closed or
  not yours. A join whose save is refused is tried again after 5 s (said once). After status "closed" the page stops
  listening (`online.code` is null), so strangers on the same code never show up. New optional `game.skipBot(state, seat)`
  (section 2; made for Cribbage's counting). No other API and no rules change; works with older copies in one room. v2.test.mjs: 13 checks fail on b68202f2, and old + new are run together; online.test.mjs parts 14-17 are
  the goodbye on the real rules. **Game side:** a game that throws away its own "I was online" mark when `resume()` is
  false should keep it, or the player still isn't put back.

- **2026-12-30 (last) — a host whose save gets no answer is told. Stamp b68202f2. Re-copy `online.js`.**
  With the daily limit used up, or a connection that died unnoticed, a save is never refused: the Firebase library keeps
  it and sends it again itself. After 15 s without an answer (looked at every 5 s, so 15–20 s) `snap.problem` is set and
  "error" is emitted once per outage; both clear and re-arm when a save gets through. Nothing extra is written. 15 s: a
  save is a few KB (at most about 600 KB, 12 s at a slow 50 KB/s), and the library itself calls a connection dead after
  10 s. Nothing is said for a hidden tab; on waking, the save first gets a fresh 15 s. Dropped on leaving, closing the
  room or another host. The reason isn't known, so the message is the existing "Connection problem — check your
  internet." No API change. Not covered: `createRoom`. v2.test.mjs: 6 new checks, 4 failed on 795f3311 (the other two
  guard against false alarms); `test/quota-pending.mjs` shows the real library doing this.

- **2026-12-30 (late) — a seat change inside a refused save is no longer lost. Stamp 795f3311. Re-copy `online.js`.**
  When a save with a seat change was refused (a computer for an away player, a player leaving), the retry went without
  it and the old seats came back. The change now goes with every save until one gets through (at most 5 s after saves
  work again); newer changes win. A player who comes back before it was ever saved keeps the seat. It is dropped when
  this page stops hosting (another device hosts, the room closes, a new room). No API change.
  v2.test.mjs: 7 new checks, 4 failed on 7fa634ee.
  **What "refused" means:** the Firebase library (12.16.0) hands us only lasting refusals, such as "permission denied".
  A used-up daily limit counts as temporary there, so it never reaches the message below: see the entry above.

- **2026-12-30 (night) — a host whose saves are refused is told. Stamp 7fa634ee. Re-copy `online.js`.**
  When the host's saves fail (for example the free daily limit is used up), "error" is emitted once per outage with the
  same plain message as `snap.problem`, and again only after a save got through and a new one failed. `snap.problem` and
  the 5 s retries are unchanged. A first "permission denied" waits for one retry: a phone that slept may not know yet
  that someone else hosts. A game that toasts `snap.problem` itself should stop, or it may say it twice.
  v2.test.mjs: 4 new checks, 3 failed on the old online.js.

- **2026-12-30 (evening) — the host can leave without spoiling anything. Stamp f6b7aa0c. Re-copy `online.js`.**
  After the end: the host's Leave or New game deleted the room, which wiped the result off the friend's screen. Now the
  finished room is handed to a friend who is still there, and a page whose finished room is deleted anyway (a host with an
  older online.js) keeps the result. In the middle: the leaving host read "Cannot read properties of null (reading
  'indexOf')", because their own page still listened to the room they had just left and dropped it halfway through
  `leave()`. Nothing changes for the API; one difference: a host who hands over in the middle no longer gets a `change`
  with status "left" from their own `leave()` (guests never did): clear the screen after `await online.leave()`. v2.test.mjs: 3 new checks that failed on the
  old file, and old + new copies mixed both ways. `test/hostleaves.browsers.mjs <game id> <game folder>`: the same in two
  real browsers (`OLD=<older online.js>` mixes, `ONLY=old` shows the bugs).

- **2026-12-30 (later) — a guest who leaves after the end keeps their name. Stamp a77165e1. Re-copy `online.js`.**
  Before, the host's page gave the seat of anyone who left a finished game to a computer, so the loser read "Ben
  (computer) wins". Now the seat keeps its name and kind and just shows as away. Leaving in the middle still hands the
  seat to a computer. v2.test.mjs: 1 new check, failed on the old online.js.

- **2026-12-30 — `matchId`, invite links, `noTakeover()`. Re-copy when a game needs them (nothing old changes).**
  Codes 10–99 repeat, so `snap.code` is not a name for a game: use **`snap.matchId`** (`<gameId>_<code>_<room's
  createdAt ms>`, "" until the server has dated the room; also `snap.createdAt`) as the stats kit's `begin({ key })`
  and in every "seen this game already" check. Invite: `shareInvite(snap, "Hearts", button)` in the lobby shares
  `?join=42&t=…`; at boot `readInvite()` gives `{ code, made }` or null; pass it on as `joinRoom(code, name, { made })`,
  which refuses a room that isn't that one ("That invite is for an old room."). `online.noTakeover()` = no computer in
  an away player's seat for this room (rated games; no write; each player's page calls it). v2.test.mjs: 3 new checks,
  failed on the old online.js.

- **2026-12-18 — Rules block 11: Friends on the Hub (no game change).** Tim: "something with making friends
  and whatnot would also be nice". `codes/{CODE}` (6 letters, no I/O; get only, never listed; made once, in the
  same batch as `profiles/{uid}.code`, which can't change afterwards), `friendships/{a_b}` (sorted uids; asked
  by one member as `pending`, answered `accepted`/`declined` only by the other; a decline can't be rewritten or
  cleared by the asker; listed only with `members array-contains` own uid), `summaries/{uid}` (owner writes,
  ≤ 20,000-character `data`; read by the owner or an accepted friend via `get()` of the pair doc).
  `test/friends.rules.test.js`: 58 checks, 17 failed on the old rules; full rules suites 158 + 44 + 58 pass.
  No new index (array-contains on one field is automatic).

- **2026-12-16 — Find players + 2-digit codes. Re-copy `online.js` and wire the button.**
  Tim: "find user" button because so few people are online; codes "only like 2 digit numbers".
  New: `findPlayers({...})` (drop-in button + live list), `online.watchOpen(cb)`, the open-room board
  (rule block 9), codes 10–99 unique per game, `joinRoom` drops spaces/dashes. Rules: room codes
  `^[1-9][0-9]$` or the old `^[A-Z0-9]{4,8}$`; `games/{g}/open/{code}` listable (limit ≤ 50) and
  written only by that room's host while it's in the lobby. 158/158 emulator checks (12 new ones
  failed on the old rules); online.test.mjs part 13 (6 checks, failed on the old online.js).
  Per game: copy online.js, stamp, one `findPlayers` call, and let the join box accept 2 digits.

- **2026-11-06 — saved sets on accounts (Mystery Face).** New rule block 7:
  `games/{gameId}/users/{uid}/sets/{setId}` = `{ title (≤40), people (≤40), updatedAt }`, read/write by that
  uid only, never by an anonymous login. 16 new emulator checks (5 failed on the old rules), 105/105 pass;
  deployed to th-board-games. Auth providers on the project now: anonymous, email/password and Google
  (Google was enabled from a scratch config so the support email stays out of this public repo;
  `timothyhadfield.github.io` was already an authorized domain). online.js is unchanged; no game needs to re-copy.

- **2026-10-27 — cache stamp.** Games load `online.js?v=<stamp>` (`node tools/stamp.mjs`; v2 is
  `a3d0418b`). After every re-copy, update the stamp in each game and run `--check` (see §1 step 4).

- **2026-10-27 (v2) — about one room write per turn. Re-copy `online.js`.** The host batches moves
  into frames and writes the room only when someone else must act, seats change, the game ends or
  20 s pass; a single waiting friend gets news in their own hand doc instead. Heartbeats: the host
  slows to 60 s while only friends are thinking; friends listen to the host's presence doc only.
  Takeover waits until the table waits on the host and the host has been silent 40 s. `close()`
  can no longer leave the host's own presence doc behind. Rules (deployed): room `frames` (≤200),
  hand `pub`/`toAct`, takeover also needs the room's `updatedAt` over 40 s old. The API and snapshot
  shape are unchanged; old and new copies can share the project (an old host simply writes more).
  **Every game: copy the new `online.js` over your `js/online.js` unchanged.**

- **2026-10-27 — away players, seat reclaim, faster host takeover, no-internet message. Re-copy `online.js`.**
  (1) A player who is offline when the table waits on them gets a computer in their seat after the
  turn timeout (default 60 s; room option `turnTimeoutSec`, 0 = never). (2) The seat stays theirs
  (`seats[i].auto`, `snap.autoPlay`): their phone takes it back on reload, rejoin, screen-on or any tap,
  or via `reclaim()`. The host's `setSeat(i, "computer")` during play now works the same way (it used
  to throw the player out for good); `leave()` still gives the seat up for good. A different login
  typing that player's name still needs the host's Allow. (3) Host takeover after 40 s of host
  silence instead of 75 s (rules changed to match; deployed): the host beats every 15 s, other
  players every 60 s, so a room costs about the same quota. A new host's first move waits for the
  table to load instead of failing. (4) No internet / blocked download → "Online play couldn't load.
  Check your internet and try again." instead of the browser's "Importing a module script failed."
  (5) The 5-second presence check only fires `change` when an online dot actually flips.
  No game code has to change. **Every game: copy the new `online.js` over your `js/online.js` unchanged.**

- **2026-10-20 — security fix, re-copy `online.js`.** Before this, anyone who joined a game in
  progress with an away player's NAME got that player's seat and hand. Now a seat belongs to the
  login (uid); a different login needs the host's Allow or an open seat (see "Seats belong to a
  login"). The API only grew (`"seatRequest"` event, `allowSeat`/`denySeat`, `setSeat(i, "open")`,
  `seats[].open`, `seatRequests`, `askingHost`); no game code has to change.
  Same release, also fixed: (1) a guest whose screen was one update behind (or still catching up
  after a reload) who tapped a move got "The server said no — you may not be in this room any
  more."; now `act` returns `{ ok:false, stale:true, message:"The table just changed. Check it and
  try again." }` with no `error` event (the rules still refuse the move); a refused room listener
  quietly re-listens if the server still lists you. (2) Empty seats showed `online: true`; now
  `online` is true only for computer seats and present humans. (3) Sign-in retries twice on
  auth/network-request-failed, and the SDK's background token-refresh rejection of that code no
  longer shows as an uncaught error. (4) `createRoom` writes the room in one plain write (no
  transaction) and sweeps old rooms 15 s later, so it's faster under load.
  **Every game: copy the new `online.js` over your `js/online.js` unchanged.**

## 7. This repo

| File | What |
|---|---|
| `online.js` | the module (copy this) |
| `tools/stamp.mjs` | prints the cache stamp for `online.js?v=`; `--check <game>...` finds stale references |
| `firestore.rules`, `firestore.indexes.json` (sweep indexes), `firebase.json` | deployed to `th-board-games` (anonymous auth on) |
| `test/real-smoke.mjs` | 2 clients play a full game on the REAL project (node) |
| `test/v2.test.mjs`, `test/fakefs.mjs` | cost/batching checks on a billing fake with a virtual clock (no emulator) |
| `test/quota-pending.mjs` | the real library against a small local server that refuses saves: "permission denied" rejects, a used-up limit stays pending, a transaction is given up after 5 tries and never sent later (`DEPS=<folder with node_modules>` from a worktree) |
| `test/cost.mjs`, `test/emu-cost.mjs` | per-game write/read counts for every game (`node cost.mjs`), and the fake-vs-emulator cross-check |
| `demo/` | High Card: hidden hands, simultaneous picks, computers, two-browser proof |
| `test/rules.test.js` | emulator tests of the rules |
| `test/online.test.mjs` | online.js end-to-end on the emulator (create, join, play, secrecy, host takeover) |
| `test/local.test.mjs` | local rooms in node |
