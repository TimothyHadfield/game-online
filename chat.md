# chat — game-online

## 2026-12-31 (late) — after an outside critic (builder `fix-kits`)
- **Asked (manager):** a goodbye still pending must also stop when the player comes back through a new `createOnline()`; an abandoned join must end quietly. Kit only.
- **Built:** online.js **ff38d24e**. Goodbyes at module level; joins numbered. Found on the way: leaving while the ask was still being sent put the player in the room anyway; fixed too.
- **Verified:** v2 64 pass (5 fail on 0c088fd4), local 7, all emulator suites on the laptop. No browser, no phone, no live project.
- **Open:** games should say nothing when `joinRoom` gives `left: true` (in the rollout list).

## 2026-12-31 — code review fixes: leaving, resume, joins, closed rooms (builder `fix-kits`)
- **Asked (manager):** fix findings 3-6 of `manager-data/code-review-2026-12-31/game-kits.md` in the kit only; old and new copies must play in one room; a leave done in about 3 s; a late goodbye must never remove someone who is back.
- **Asked later the same day:** a small optional hook so a computer that takes over a seat doesn't rush Cribbage's counting: `skipBot`.
- **Built:** online.js **0c088fd4**. The goodbye is one transaction (the library doesn't queue those), retried by the page and cancelled by a rejoin. Details: README changelog, progress.md Status.
- **Verified:** v2 58 pass (13 fail on b68202f2, 2 more without `skipBot`), local 7, quota-pending 4, all emulator suites green on the laptop. No browser, no phone, no live project.
- **Open:** not in any game; the rollout list is `manager-data/briefs/kit-rollout-2026-12-31.md`. `createRoom` with no answer needs Tim's words.

## 2026-12-16 — Find players + 2-digit room codes
- **Asked (manager, Tim's words):** "find user" button because so few people are online; codes "only like 2 digit numbers". Roll out to every game on the shared copy + Mystery Face (+ Same Word, added mid-task).
- **Decided:** separate open-room board `games/{g}/open/{code}` (lobby fields only) instead of listing rooms; host re-posts every 3 min while visible, finders hide after 7 min; codes 10–99 checked with a getDoc before the write; drop-in `findPlayers()` that drives the game's own code box + Join/Create so lobbies stay the same.
- **Built:** online.js 9e5f984d, rules block 9 + open index (deployed), rules tests +26, e2e part 13. 26 games re-copied and wired (3 helper agents did 24 games' code edits; lead did Connect Four, Same Word, CSS fits, all browser checks).
- **Verified:** fail-first (12 rules checks / part 13 on old code), full suite green, 26 live 393 px shots, two-browser live joins (Connect Four, Coup, Same Word).
- **Open:** Catan, Ticket_to_Ride, Skull_King, Cribbage, Secret_Hitler not done; see progress.md NOT verified.

## 2026-10-19 — first build
- **Asked:** a shared online layer for ~25 static game sites. Tim: "regular play online with a computer or other online players". $0.
- **Decided:** one Firebase project `th-board-games` (Spark). Host-authoritative like Cribbage. Private `hands/{uid}` per seat. Host takeover after 75 s of silence. No TTL (it needs billing), so clients sweep expired docs instead.
- **Built:** online.js (createLocal/createOnline), firestore.rules + sweep indexes (deployed), High Card demo, README for game builders, tests.
- **Verified:** `cd test && npm test`: local 5, rules 71, online.js end-to-end 13, all green. The rules suite fails on open rules (40) and on subtly broken rules (3). `node test/real-smoke.mjs` passes on the real project. `node test/two-browsers.mjs https://timothyhadfield.github.io/game-online/demo/ --engine webkit` passes on LIVE (join by code, hidden hands, reload resume, game over, no console errors). Chromium passes too. Live at 52277c0+.
- **Open:** real-iPhone host takeover timing; quota use at scale. See progress.md NOT verified.

## 2026-10-20 — seat takeover security fix
- **Asked (manager, from Skull King QA):** mid-game, anyone joining with an away player's NAME got that player's seat and hand. Bind rejoin to the uid; a different uid needs host approval or an open seat; default deny with "That seat belongs to someone else, ask the host."
- **Decided:** same uid walks straight back in (unchanged). Different uid + seated name → host gets a `seatRequest` (built-in Allow/Deny card if the game doesn't listen). `setSeat(i, "open")` mid-game offers a seat up. No rules change needed: only the host can write seats/uids (now rules-tested). Joiner waits up to 2 min for an answer.
- **Built:** online.js (seat requests, built-in card, open seats, `allowSeat`/`denySeat`, snapshot `seatRequests`/`askingHost`/`seats[].open`, joiner checks the server before reporting "no seat"), 6 new e2e steps, 7 new rules checks, `test/seat-takeover-browsers.mjs`, README Changelog (games must re-copy online.js).
- **Verified:** fail-first: the new e2e step failed on the old online.js ("carl took alice's seat by typing her name"), passes on the fix. Loosened rules make the rules suite fail (10). Browser takeover test passes WebKit 393 px and Chromium 1280 px; two-browsers.mjs passes.
- **Also (same day, from Coup / Exploding Kittens / Pandemic / Battleship builders):** stale tap now returns `{ok:false, stale:true}` without the "server said no" error (fail-first reproduced the exact message); empty seats `online:false` (fail-first local + e2e); sign-in retry and silenced background auth/network-request-failed; createRoom without a transaction, sweep delayed 15 s. Full suite local 6 / rules 78 / e2e 21; browser tests WebKit + Chromium; Coup's own ui.online.mjs on a scratch copy with the new online.js: full game, reload, no errors.
- **Open:** emulator Listen-stream corruption under memory pressure makes e2e runs flaky (also on the old code). See Traps. Coup's reload message not reproduced (see NOT verified).

## 2026-10-27 — AFK computer, seat reclaim, faster host takeover, no-internet message
- **Asked (manager, board-games-next step 3, from Clocktower / Clue / Stratego / Coup / Evolution QA):** idle seat → computer; a phone whose seat was given away can reclaim it; host-drop takeover ~75 s → much faster without false takeovers; friendly message when online can't load. Tim 10-27: only the existing Firebase; if the busy case costs >10% of the free quota, stop and report. (Resumed a builder that died in the 02:28 memory crash; its half-done online.js was kept and finished.)
- **Decided:** an OFFLINE player the table has waited on for 60 s (room option `turnTimeoutSec`, 0 = never) gets a computer that plays FOR them (seat keeps their uid, `auto`); reload / rejoin / screen-on / any tap / `reclaim()` hands it back. Online players are never hurried. Host `setSeat(i,"computer")` mid-game now keeps the owner (was: kicked). Host beats 15 s, stale 40 s (rules too); players beat 60 s, away after 130 s, so the quota cost is flat (2-player rooms +12 writes/h, 3+ players cheaper).
- **Built:** online.js (idleCheck, reclaim, tap watch, clock-skew from own beat, sleep detection, hostLoad wait, NO_NET_MSG, `ownsName` so a stranger typing an auto seat's owner name still needs Allow), rules 75→40 s (deployed), 4 new e2e sections (10 AFK+return, 11 host-given seat reclaimed, 12 blip/drop timing + new host's first move), 2 rules checks, 1 local check. npm test runs the e2e parts as separate node processes.
- **Verified:** fail-first: local no-internet (old: "Only URLs with a scheme…"), rules 45 s takeover (old rules FAIL), section 10 (old: no computer), 11 (old: "That game has already started."), 12 (old: no takeover in 70 s). Final `npm test`: local 7, rules 80, e2e 3+1+3+21, all green; takeover measured 43.2–43.5 s (old ≥75 s).
- **Open:** see progress.md NOT verified.

## 2026-10-27 — online v2: cost first (about one room write per turn)
- **Asked (manager, plan item 4):** measure writes/reads per game for every game; redesign so a game costs ~1 write per turn; target busy day (300 players, 50 at once) ≤10% of the free quota (≤2K writes, ≤5K reads); switch online ON for Catan / Cribbage / Wavelength only if it fits; Part B (open tables, quick match, rematch, chat, timer) only if the budget allows. Tim 10-27: talk to him before anything beyond the existing Firebase or a large share of the free plan.
- **Decided:** host batches moves into room `frames` and writes the room only when someone else must act / seats change / game over / 20 s; one waiting friend gets news in their hand doc (`pub`, `toAct`); host beats 15 s only while the table waits on it, else 60 s; friends listen to the host's presence doc only; takeover needs presence AND room `updatedAt` stale. Catan / Cribbage / Wavelength stay OFF (manager added Bank mid-task: measured 552 → 440 writes per 3-person game, also stays OFF) and Part B is not built: even v2 is ~47K writes on a busy day (target 2K).
- **Built:** online.js v2, rules (frames, hand pub/toAct, takeover updatedAt; deployed), `test/fakefs.mjs` (billing fake + virtual clock), `test/cost.mjs` (26 games), `test/emu-cost.mjs`, `test/v2.test.mjs` (7 checks), 9 rules checks. `close()` now deletes its own presence doc by name (getDocs could miss the latest beat → a leftover doc); new host's table load retries 3×.
- **Verified:** fail-first: v2.test.mjs fails 3 on the old online.js, rules suite fails 3 on the old rules. Fake vs emulator writes: 51 vs 48–51. `npm test` fully green twice (local 7, v2 7, rules 89, e2e 3+1+3+21) after several emulator Listen-stream flakes (known trap). `node test/real-smoke.mjs` passes on the real project; `two-browsers.mjs` WebKit passes on the local demo against the real project. Per-game numbers in README §5.
- **Open:** see progress.md NOT verified and Tim's calls.

## 2026-12-30 — match id, invites, matches between friends (builder, friend ratings)
- **Asked:** friend ratings, records against each other and invites for the online games (plan `_profile/docs/friends-elo-plan.md`, phase 4).
- **Built:** `matchId`, invite links, `noTakeover()` in online.js; rules block 12 + index for `matches`; browser tests `invite.browsers.mjs`, `match.browsers.mjs`, shared helper `pair.mjs`.
- **Verified:** full `npm test` exit 0; new checks seen failing on the old rules / old online.js. Deployed.
- **Later the same day (rating, slices 4 and 5):** no change to online.js or the rules. `match.browsers.mjs` got `PART=record|rating` and `OLD=<folder>`; drivers for Stratego and Battleship in `pair.mjs`. In WebKit both players' pages sometimes got no news from the Firestore emulator although the server had both results: the profile's Firebase now uses another host name in the tests than the room's (`EMU_HOST`), and the kit asks again by plain request. The cause is reasoned, not proven.
