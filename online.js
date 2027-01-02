/* ============================================================================
 * online.js — shared play layer for Tim's board and card game sites.
 * Copy this ONE file into a game's js/ folder. See README.md for the API.
 *
 * Two kinds of room, same shape:
 *   createLocal(...)   everything on this device: you + computers (+ pass-the-phone)
 *   createOnline(...)  a room on Firebase with a short code: people + computers
 *
 * The game supplies pure functions (setup / toAct / apply / publicView /
 * privateView / bot / isOver). This file never knows the rules of any game.
 *
 * SERVERLESS AND HOST-AUTHORITATIVE (same approach as Cribbage's online.js).
 * The free Firebase plan has no server code, so the room creator's browser is
 * the referee: it holds the full state, applies every move, runs the computer
 * seats, and publishes (a) the public view everyone reads and (b) one private
 * document per human seat that ONLY that player can read (firestore.rules).
 * Limitation, accepted: the host's own browser holds the whole state.
 *
 * FIRESTORE LAYOUT (all under games/{gameId}/rooms/{CODE}):
 *   room doc            public: seats, status, toAct, pubJson, version
 *   hands/{uid}         that player's secrets — only that uid can read
 *   host/state          the full state — only the current host
 *   actions/{id}        moves from non-host players — host reads + deletes
 *   presence/{uid}      heartbeat, so a closed tab / lost host is noticed
 *   joins/{uid}         "let me in" / "I'm leaving" notes for the host
 * Every doc carries expireAt; clients sweep expired docs (TTL needs billing).
 *
 * SEATS BELONG TO A LOGIN, NOT A NAME. Mid-game, the same browser (same
 * anonymous uid) gets its own seat back at once. A different login that types
 * a seated player's name only gets that seat if the host says Allow (event
 * "seatRequest", or a small built-in prompt if the game doesn't listen), or
 * if the host has marked the seat open (setSeat(i, "open")).
 * ==========================================================================*/

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBUqX7BtfcOQjp8VeFa0D8YKnjuh-cgn2A",
  authDomain: "th-board-games.firebaseapp.com",
  projectId: "th-board-games",
  storageBucket: "th-board-games.firebasestorage.app",
  messagingSenderId: "595827640712",
  appId: "1:595827640712:web:f992e21a46f453ee0ad23d",
};
// These values are public by design: they name the project, they grant
// nothing. The security boundary is firestore.rules.

const CDN = "https://www.gstatic.com/firebasejs/12.16.0/";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no O/0, I/1 (old long codes, now only a fallback)
const CODE_LEN = 5;
// 2026-12-16 (Tim): room codes are 2-digit numbers, 10-99 (no leading zero to mix up),
// unique per game while the room exists. Old 5-letter codes still join and resume.
const SHORT_TRIES = 25;                 // after this many taken 2-digit codes, fall back to a long code
// "Find players" board: the host's page re-posts its waiting room this often while it's
// open, and the finder hides a room whose host hasn't re-posted in OPEN_STALE_MS (host gone).
const OPEN_EVERY_MS = 3 * 60e3;
const OPEN_STALE_MS = 7 * 60e3;
const OPEN_TTL_MS = 3600e3;
// Heartbeats are the biggest steady cost on the free quota (1 write + 1 read
// per member each). The host beats often so a lost host is noticed fast; the
// other players beat slowly, so a 3-4 player room costs no more than before.
export const HEARTBEAT_MS = 60000;      // players
export const HOST_HEARTBEAT_MS = 15000; // the host
export const STALE_MS = 130000;         // a player counts as away after this (a missed beat + 10 s slack)
export const HOST_STALE_MS = 40000;     // must match hostStale() in firestore.rules (a missed host beat + 10 s slack)
export const TURN_TIMEOUT_MS = 60000;   // an AWAY player's turn waits this long, then a computer takes the seat
// v2 (2026-10-27) — about ONE room write per turn instead of one per move:
//  - the host batches moves: the room doc is written when a person (other than
//    the host) must act next, when the game ends, or HOLD_MS after the first
//    unsent move; everyone replays the batched moves as "frames".
//  - a friend's move inside their own turn is answered with ONE write to that
//    friend's private doc (it carries the new table for them only).
//  - the host's heartbeat slows to HEARTBEAT_MS while only friends are to act
//    (the host isn't needed then), and any room write counts as a heartbeat.
//  - friends only listen to the host's heartbeat, not to each other's.
export const HOLD_MS = 20000;           // watchers see a batched turn at most this late
const FRAME_BYTES = 600000;             // keep a batch well under Firestore's 1 MiB doc limit
const ANSWER_MS = 8000;                 // a move the host hasn't answered in this long = the host may be gone
const TICK_MS = 5000;
// A host's save with no answer for this long = say so (looked at every TICK_MS, so after 15-20 s). A save is a few KB
// (at most about 600 KB, 12 s at a slow 50 KB/s) and the library itself calls a connection dead after 10 s.
const NO_ANSWER_MS = 15000;
// Leaving never waits longer than this for the server; after that the goodbye is tried again while the page is open.
const BYE_MS = 3000, BYE_AGAIN_MS = 10000, BYE_TRIES = 30;
const JOIN_AGAIN_MS = 5000;             // a join the host couldn't save is tried again after this
const NO_NET_MSG = "Online play couldn't load. Check your internet and try again.";
const TTL_MS = 2 * 24 * 3600 * 1000;    // rules allow at most 3 days ahead
// The host's page keeps its table on its own device at every step (online.host.<game>.<code>.<uid>), because the server's
// can be HOLD_MS behind. Back without a usable copy: the version jumps by this much, past anything a friend has seen.
const COPY = "online.host.", JUMP = 1000;
const MAX_SEATS = 12;
const NAME_MAX = 20;
const STALE_MSG = "The table just changed. Check it and try again.";

// ------------------------------------------------------------ tiny helpers
// A browser makes a click only when press and release land on the same button. Games redraw on every event, so news that
// lands between the two would take the button away and the tap would do nothing (a dead Start button, 2027-01-01). While
// something that can be tapped is held down, events wait; they are told in the same order, none left out, right after the
// click, 400 ms after a release without one, or after 3 s. The player's own move (act) never waits. No page = no waiting.
const press = { down: false, timer: 0, told: new Set() };
function letGo() {
  if (!press.down) return;
  clearTimeout(press.timer); press.down = false;
  for (const f of [...press.told]) f();
}
const letGoIn = (ms) => { clearTimeout(press.timer); press.timer = setTimeout(letGo, ms); };
const tappable = (t) => {
  if (!t || !t.closest) return false;
  if (t.closest("input, textarea, [contenteditable]")) return !!t.closest('[type="button"], [type="submit"], [type="checkbox"], [type="radio"]');
  return !!t.closest('button, a, label, summary, [role="button"], [onclick]') || getComputedStyle(t).cursor === "pointer";
};
if (typeof window !== "undefined" && typeof document !== "undefined" && window.addEventListener) {
  window.addEventListener("pointerdown", (e) => { if (e.isPrimary && !e.button && tappable(e.target)) { press.down = true; letGoIn(3000); } }, true);
  window.addEventListener("pointerup", () => { if (press.down) letGoIn(400); }, true);
  for (const t of ["click", "pointercancel"]) window.addEventListener(t, () => { if (press.down) letGoIn(0); }, true);
}

/** gone(ev, x): an event that waited and is no longer wanted. */
function emitter(gone = () => false) {
  const fns = {}, waiting = [];
  const tell = (ev, x) => { for (const f of fns[ev] || []) { try { f(x); } catch (e) { console.error(e); } } };
  const catchUp = () => { press.told.delete(catchUp); while (waiting.length) { const [ev, x] = waiting.shift(); if (!gone(ev, x)) tell(ev, x); } };
  return {
    on(ev, fn) { (fns[ev] = fns[ev] || []).push(fn); return () => { fns[ev] = fns[ev].filter((f) => f !== fn); }; },
    emit(ev, x) {
      if (press.down || waiting.length) { waiting.push([ev, x]); press.told.add(catchUp); return; }
      tell(ev, x);
    },
    count(ev) { return (fns[ev] || []).length; },
  };
}
// The goodbyes this page has said, by game, room and player: { c, made, off, p, left }. off = no longer wanted,
// left = the leave() it belongs to.
const byes = new Map();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** true once p has settled, false if that takes longer than ms (p itself goes on). */
const within = (p, ms) => Promise.race([p.then(() => true, () => true), pause(ms).then(() => false)]);
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const cleanName = (n) => String(n || "Player").trim().slice(0, NAME_MAX) || "Player";
const store = {
  get(k) { try { return JSON.parse(globalThis.localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { globalThis.localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { globalThis.localStorage.removeItem(k); } catch (e) {} },
};

/** Normalise a seat list: 'human' | 'computer' | 'empty' strings or {kind,name}. */
function normSeats(seats) {
  return (seats || []).map((s, i) => {
    const o = typeof s === "string" ? { kind: s } : Object.assign({}, s);
    if (!["human", "computer", "empty"].includes(o.kind)) throw new Error("bad seat kind: " + o.kind);
    o.name = o.kind === "computer" ? (o.name || "Computer " + (i + 1)) : (o.name || "");
    o.uid = o.uid || "";
    return o;
  });
}

/** Apply one move with full checking. Throws on anything illegal. */
function step(game, state, seat, action, rng) {
  if (game.isOver(state)) throw new Error("game over");
  if (!game.toAct(state).includes(seat)) throw new Error("not your turn");
  const next = game.apply(clone(state), seat, clone(action), rng);
  if (next === undefined || next === null) throw new Error("apply() returned nothing");
  return next;
}
const botCtx = (game, state, seat) => ({
  pub: game.publicView(state), mine: game.privateView(state, seat), state,
});
/** Optional game.skipBot(state, seat): leave this step to the people. Only heard while a person can act too, so
 *  a table can't hang. kind(seat) = who sits there now. */
const skipped = (game, state, seat, kind) => {
  if (typeof game.skipBot !== "function" || !game.toAct(state).some((s) => kind(s) === "human")) return false;
  try { return !!game.skipBot(state, seat); } catch (e) { return false; }
};

// ======================================================================
// LOCAL ROOM — same events and shape as an online room, no network.
// ======================================================================
export function createLocal({ game, seats, options = {}, botDelayMs = 600, rng = Math.random, names = [] }) {
  const ev = emitter();
  const S = normSeats(seats).map((s, i) => Object.assign(s, { name: s.name || names[i] || (s.kind === "human" ? "Player " + (i + 1) : s.name) }));
  let state = game.setup(S.length, options, rng, S.map((s) => ({ kind: s.kind, name: s.name })));
  let timer = null, closed = false;

  const snapshot = (seat) => {
    const over = game.isOver(state);
    const toAct = over ? [] : game.toAct(state);
    return {
      mode: "local", status: over ? "finished" : "playing", code: null,
      seats: S.map((s) => ({ kind: s.kind, name: s.name, online: s.kind !== "empty" })),
      toAct, pub: game.publicView(state),
      mySeat: seat, mine: seat == null ? null : game.privateView(state, seat),
      myTurn: seat != null && toAct.includes(seat), isHost: true, hostAway: false,
    };
  };
  const humanToAct = () => game.toAct(state).filter((s) => S[s].kind === "human");
  const changed = () => { ev.emit("change", snapshot(humanToAct()[0] ?? S.findIndex((s) => s.kind === "human"))); scheduleBots(); };

  function scheduleBots() {
    if (timer || closed || game.isOver(state)) return;
    const kind = (s) => S[s].kind;
    const bots = game.toAct(state).filter((s) => kind(s) === "computer" && !skipped(game, state, s, kind));
    if (!bots.length) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        for (const b of bots) {
          if (game.isOver(state) || !game.toAct(state).includes(b) || skipped(game, state, b, kind)) continue;
          state = step(game, state, b, game.bot(botCtx(game, state, b), b, rng), rng);
        }
      } catch (e) { ev.emit("error", e); return; }
      changed();
    }, botDelayMs);
  }

  return {
    mode: "local",
    on: ev.on,
    /** Submit a move for a human seat (pass-the-phone: name which seat). */
    act(action, seat) {
      letGo();
      if (seat == null) seat = humanToAct()[0];
      try { state = step(game, state, seat, action, rng); }
      catch (e) { ev.emit("error", e); return { ok: false, message: e.message }; }
      changed();
      return { ok: true };
    },
    view: (seat) => snapshot(seat),
    get state() { return state; },
    start() { changed(); },
    close() { closed = true; clearTimeout(timer); },
  };
}

// ======================================================================
// ONLINE ROOM
// ======================================================================
/**
 * @param {object} o
 * @param {object} o.game     the game's pure functions (see README)
 * @param {string} [o.gameId] namespace, lower-case letters/digits/dashes (default game.id)
 * @param {number} [o.botDelayMs]  pause before each computer move
 * @param {object} [o.sdk]    tests only: {app, auth, firestore} modules (npm firebase)
 * @param {object} [o.emulator] tests only: {host, firestorePort, authPort}
 */
export function createOnline({ game, gameId = game && game.id, config = FIREBASE_CONFIG, botDelayMs = 700, turnTimeoutMs = TURN_TIMEOUT_MS, rng = Math.random, sdk = null, emulator = null, appName } = {}) {
  if (!/^[a-z0-9-]{1,32}$/.test(String(gameId))) throw new Error("gameId must be lower-case letters, digits or dashes");
  // a picture of a room this page has left since (or is leaving) isn't shown any more
  const ev = emitter((e, x) => e === "change" && !!x.code && x.status !== "closed" && x.status !== "left" && (x.code !== code || hushed()));
  const RESUME_KEY = "online." + gameId;

  let F = null;            // firestore functions
  let db = null, auth = null;
  let me = null;           // my uid
  let code = null, room = null, mine = null, myHandV = -1;
  let joinPending = false, askingHost = false;
  let requests = [];       // host: [{uid, name, seat, seatName}] waiting for Allow / Deny
  let subs = [];
  let hostSubs = [];
  let actingHost = false, hostState = null, lastHand = {};
  let processing = false, rerun = false, botTimer = null;
  let presence = {};       // uid -> millis
  let heartbeat = null, staleTimer = null, claimTimer = null;
  let lastError = null;
  // 2026-11-19: a sync problem the players must see (a host write that failed, a listener the server
  // refused, my cards not arriving). Cleared when the next write / update gets through.
  let syncErr = null, retryTimer = null, holdT = null;
  const problem = (e) => { syncErr = typeof e === "string" ? e : humanError(e); if (!hushed()) ev.emit("change", snapshot()); };
  let hush = null;         // the code of the room leave() is leaving: no more pictures of it ("closed" and "left" are still said)
  const hushed = () => !!code && code === hush;
  // Before a wait: const still = here(); after it still() says whether this page is in that same room, and not leaving it.
  let visit = 0;           // goes up each time the page lets go of a room
  const here = () => { const v = visit; return () => v === visit && !hushed(); };
  const AWAY = { ok: true, left: true };   // act()'s answer when the player left meanwhile: nothing to show (games show the message of any "no")
  let skew = 0;            // server clock minus ours (ms), learned from our own heartbeat
  let beatSentAt = 0, lastBeat = 0, lastTick = 0;
  let backAt = 0;          // when this page last came back (visible again, or woke from sleep)
  const waitSince = {};    // host: seat -> when we started waiting on it
  let hostLoad = Promise.resolve();   // a new host's read of the full state
  const now = () => Date.now() + skew;
  // v2 batching (host): moves not yet in the room doc, and who has seen what.
  let ver = 0;             // host: version of hostState (room.v = the last version written)
  let frames = [];         // host: [{v, p: pubJson, t: toAct}] since the last room write
  let flushedToAct = [];   // host: toAct as last written to the room (the rules check moves against it)
  let seenV = {};          // host: uid -> newest version that friend has been sent
  let holdTimer = null, lastFlushAt = 0, hostView = null;
  const actSeen = {};      // host: uid -> server time of their last move (counts as a heartbeat)
  // friend side
  let progress = null;     // {v, pub, toAct}: my own move answered in my private doc, newer than the room
  let replay = null, replayTimer = null, shownV = -1, roomSeen = false;
  let pendingActAt = 0, lastActAt = 0, lastHandAt = 0, busySince = 0;

  // ------------------------------------------------------------ setup
  async function ready() {
    if (me) return me;
    if (!F) {
      let mods = sdk;
      if (!mods) {
        // No internet (or a blocker) = the SDK can't load. The browser's own
        // words ("Importing a module script failed.") mean nothing to a player.
        try {
          mods = await Promise.all([
            import(CDN + "firebase-app.js"), import(CDN + "firebase-auth.js"), import(CDN + "firebase-firestore.js"),
          ]).then(([app, a, fs]) => ({ app, auth: a, firestore: fs }));
        } catch (e) { throw Object.assign(new Error(NO_NET_MSG), { code: "online/unavailable" }); }
      }
      const name = appName || "online-" + gameId;
      const existing = mods.app.getApps().find((a) => a.name === name);
      const app = existing || mods.app.initializeApp(config, name);
      auth = mods.auth.getAuth(app);
      db = mods.firestore.getFirestore(app);
      if (emulator && !existing) {
        mods.auth.connectAuthEmulator(auth, `http://${emulator.host}:${emulator.authPort}`, { disableWarnings: true });
        mods.firestore.connectFirestoreEmulator(db, emulator.host, emulator.firestorePort);
      }
      F = Object.assign({}, mods.firestore, { signInAnonymously: mods.auth.signInAnonymously });
    }
    // Sign-in can fail on a flaky connection (auth/network-request-failed): retry twice.
    for (let i = 0; !auth.currentUser; i++) {
      try { await F.signInAnonymously(auth); }
      catch (e) { if (i >= 2 || !/network|timeout|unavailable/.test(String(e && e.code))) throw e; await new Promise((r) => setTimeout(r, 1000 * (i + 1))); }
    }
    me = auth.currentUser.uid;
    return me;
  }

  // The auth SDK refreshes its token in the background; on a dropped
  // connection that promise rejects with auth/network-request-failed and
  // nobody can catch it. It is harmless (Firestore retries), so keep it out
  // of the page's error log.
  if (globalThis.addEventListener && !globalThis.__onlineAuthNetGuard) {
    globalThis.__onlineAuthNetGuard = true;
    globalThis.addEventListener("unhandledrejection", (e) => {
      if (e && e.reason && e.reason.code === "auth/network-request-failed") e.preventDefault();
    });
  }

  /** Is this login still a member of the room, per the server (not our maybe-stale copy)? */
  async function stillMember() {
    if (!code || !me) return false;
    try { const s = await F.getDoc(P.room(code)); return s.exists() && (s.data().uids || []).includes(me); }
    catch (e) { return false; }
  }
  const denied = (e) => String((e && e.code) || "").includes("permission-denied");

  const P = {
    room: (c) => F.doc(db, "games", gameId, "rooms", c),
    hand: (uid) => F.doc(db, "games", gameId, "rooms", code, "hands", uid),
    hostDoc: () => F.doc(db, "games", gameId, "rooms", code, "host", "state"),
    actions: () => F.collection(db, "games", gameId, "rooms", code, "actions"),
    presence: () => F.collection(db, "games", gameId, "rooms", code, "presence"),
    pres: (uid, c = code) => F.doc(db, "games", gameId, "rooms", c, "presence", uid),
    joins: () => F.collection(db, "games", gameId, "rooms", code, "joins"),
    join: (uid, c = code) => F.doc(db, "games", gameId, "rooms", c, "joins", uid),
    open: (c) => F.doc(db, "games", gameId, "open", c),
  };
  const expireAt = () => F.Timestamp.fromMillis(Date.now() + TTL_MS);
  const seenAt = (uid) => Math.max(presence[uid] || 0, actSeen[uid] || 0);
  const isOnline = (uid) => !!uid && seenAt(uid) > 0 && now() - seenAt(uid) < STALE_MS;
  // Last sign of the host: its heartbeat, any room write (updatedAt), or an answer to my move.
  const hostSeen = () => (room ? Math.max(presence[room.hostUid] || 0, tsMillis(room.updatedAt), lastHandAt) : 0);
  /** Is the table waiting on the host's browser (lobby, its own seat, a computer, an away seat)? */
  function hostBusy(toAct) {
    if (!room) return false;
    if (room.status === "lobby") return true;
    if (room.status !== "playing") return false;
    const hs = room.seatUids.indexOf(room.hostUid);
    return (toAct || []).some((i) => i === hs || !room.seats[i] || room.seats[i].kind !== "human");
  }
  const hostHere = () => !!room && now() - hostSeen() < (hostBusy(viewToAct()) ? HOST_STALE_MS : STALE_MS);
  const mySeat = () => (room ? room.seatUids.indexOf(me) : -1);
  // A seat a computer is playing for its owner (who can take it back: reclaim()).
  const isAuto = (s) => !!(s && s.kind === "computer" && s.uid);
  const myAuto = () => { const i = mySeat(); return i >= 0 && isAuto(room.seats[i]); };
  const ownName = (s) => (s && (s.was || s.name)) || "";
  // A player's seat with this name: theirs, or a computer playing it for them.
  const ownsName = (s, nm) => !!s && (s.kind === "human" || isAuto(s)) && ownName(s) === nm;
  // 2026-12-30: a rated game between friends never gets a computer in an away player's seat. Local to this
  // page (no write): both players' pages set it, so it also holds after a host takeover.
  let noTakeover = false;
  // Codes 10-99 are used again and again; code + the room's creation time names one game for good.
  const madeAt = () => (room ? tsMillis(room.createdAt) : 0);
  const matchId = () => (madeAt() ? gameId + "_" + code + "_" + madeAt() : "");
  const timeoutMs = () => {
    if (noTakeover) return 0;
    const o = room && room.options && room.options.turnTimeoutSec;
    return typeof o === "number" && o >= 0 ? o * 1000 : turnTimeoutMs;
  };

  // ------------------------------------------------------------ snapshot
  /**
   * The table as this player should see it now:
   *  host: its own full state (it is always up to date);
   *  friend: a batched move being replayed, or my own answered move, or the room.
   */
  const parse = (j) => { try { return JSON.parse(j || "null"); } catch (e) { return null; } };
  function view() {
    if (actingHost && hostState && room && room.status !== "lobby") {
      const seat = mySeat();
      if (!hostView || hostView.v !== ver || hostView.seat !== seat) {
        // copies, so a screen that edits what it's given can't touch the real state
        const over = !!game.isOver(hostState);
        hostView = { v: ver, seat, pj: JSON.stringify(game.publicView(hostState) ?? null), toAct: over ? [] : game.toAct(hostState).slice(), over,
          mj: seat >= 0 ? JSON.stringify(game.privateView(hostState, seat) ?? null) : "null" };
      }
      return hostView;
    }
    if (replay) return replay.cur;
    if (progress && progress.v > (room.v || 0)) return progress;
    return { v: room.v, pj: room.pubJson, toAct: room.toAct || [] };
  }
  const viewToAct = () => (room ? view().toAct || [] : []);
  function snapshot() {
    const seat = mySeat();
    if (!room || (joinPending && seat < 0)) return { mode: "online", status: joinPending ? "joining" : "none", code, askingHost, error: lastError };
    const isHost = room.hostUid === me;
    const vw = view();
    const toAct = (vw.toAct || []).slice();
    let status = room.status;
    if (vw.over) status = "finished";
    else if (replay || (vw === progress && status === "finished")) status = "playing";
    // Friends no longer hear each other's heartbeats (quota): only the host's and their own.
    const knows = (uid) => !uid || actingHost || uid === room.hostUid || uid === me;
    return {
      mode: "online", code, status, createdAt: madeAt(), matchId: matchId(),
      seats: room.seats.map((s) => ({ kind: s.kind, name: s.name, online: s.kind === "computer" || (s.kind === "human" && (uid0(s.uid) === me || (knows(s.uid) ? isOnline(s.uid) || (s.uid === room.hostUid && hostHere()) : true))), isHost: s.uid === room.hostUid && !!s.uid, open: !!s.open, auto: isAuto(s) })),
      mySeat: seat, isHost,
      hostAway: !gone && room.hostUid !== me && !hostHere(),
      options: room.options || {},
      // parsed fresh each time (a screen may edit what it's given)
      pub: parse(vw.pj), mine: seat >= 0 ? (vw === hostView ? parse(vw.mj) : mine) : null,
      toAct, myTurn: !replay && seat >= 0 && toAct.includes(seat) && !myAuto(),
      autoPlay: myAuto(),
      seatRequests: isHost ? requests.map(({ uid, name, seat: s, seatName }) => ({ uid, name, seat: s, seatName })) : [],
      v: vw.v != null ? vw.v : room.v, error: lastError,
      problem: syncErr || (globalThis.navigator && navigator.onLine === false ? "No internet connection." : null),
    };
  }
  const uid0 = (u) => u || "-";
  // My private doc hasn't caught up with the room for 6 s: read it directly; if that fails, say so.
  function holdCheck() {
    if (holdT) return;
    holdT = setTimeout(async () => {
      holdT = null;
      if (actingHost || !room || !code || !(room.hv && room.hv[me] > myHandV)) return;
      const still = here();
      try {
        const d = await F.getDoc(P.hand(me));
        if (!still()) return;
        if (d.exists()) { const h = d.data(); try { mine = JSON.parse(h.json); } catch (e) { mine = null; } myHandV = Math.max(myHandV, h.v); }
        if (room && room.hv && room.hv[me] > myHandV) { problem("Your game didn't load from your friend's device. Check both connections."); holdCheck(); }
        else { syncErr = null; changed(); }
      } catch (e) { if (still()) { problem(e); holdCheck(); } }
    }, 6000);
  }
  // Hold the event until my private doc has caught up with the room version,
  // so a UI never shows the new table with the old hand.
  const changed = () => {
    if (hushed()) return;
    if (!actingHost && room && room.hv && room.hv[me] > myHandV && room.uids.includes(me)) { holdCheck(); return; }
    ev.emit("change", snapshot());
  };

  // ------------------------------------------------------------ replay (friends)
  /** A room write that carries batched moves: show them one by one, then the table. */
  function roomArrived() {
    if (actingHost || !room) return;
    if (!roomSeen) { roomSeen = true; shownV = room.v || 0; return; }     // just joined: no old moves
    if ((room.v || 0) <= shownV) return;
    if (pendingActAt && (room.v || 0) > 0) pendingActAt = 0;
    const fr = (room.frames || []).filter((f) => f && f.v > shownV && f.v < room.v);
    shownV = room.v;
    if (!fr.length) { if (replay) { clearTimeout(replayTimer); replay = null; } return; }
    const queue = (replay ? replay.queue : []).concat(fr.map((f) => ({ v: f.v, pj: f.p, toAct: f.t || [] })));
    const pace = Math.max(120, Math.min(botDelayMs, Math.floor(4000 / queue.length)));
    if (!replay) { replay = { queue, cur: queue.shift(), pace }; nextFrame(); }
    else Object.assign(replay, { queue, pace });
  }
  function nextFrame() {
    replayTimer = setTimeout(() => {
      if (!replay) return;
      if (replay.queue.length) { replay.cur = replay.queue.shift(); nextFrame(); }
      else replay = null;
      changed();
    }, replay.pace);
  }
  function stopReplay() { clearTimeout(replayTimer); replay = null; replayTimer = null; }
  const fail = (e) => { lastError = humanError(e); ev.emit("error", lastError); changed(); return { ok: false, message: lastError }; };

  // ------------------------------------------------------------ cleanup
  /**
   * Delete up to `per` expired docs from each collection, across all games.
   * Firestore TTL needs billing, so the players' browsers do the sweeping.
   * Runs at most once per 6 h per browser (on createRoom), ~6 reads + deletes.
   */
  async function sweep({ per = 25, force = false } = {}) {
    const KEY = "online.sweptAt";
    if (!force && Date.now() - (store.get(KEY) || 0) < 6 * 3600e3) return 0;
    store.set(KEY, Date.now());
    let n = 0;
    for (const g of ["rooms", "hands", "host", "actions", "presence", "joins", "open"]) {
      try {
        const snap = await F.getDocs(F.query(F.collectionGroup(db, g), F.where("expireAt", "<", F.Timestamp.fromMillis(Date.now() - 600e3)), F.limit(per)));
        for (const d of snap.docs) { try { await F.deleteDoc(d.ref); n++; } catch (e) {} }
      } catch (e) { /* index still building, offline, … — try another day */ }
    }
    return n;
  }

  // ------------------------------------------------------------ rooms
  async function createRoom({ name, seats = ["human", "empty"], options = {} } = {}) {
    turn++; latest = null;
    try { await ready(); } catch (e) { return fail(e); }
    await detach();
    const S = normSeats(seats);
    if (S.length < 1 || S.length > MAX_SEATS) return fail(new Error("1–12 seats"));
    let hostSeat = S.findIndex((s) => s.kind === "human");
    if (hostSeat < 0) { hostSeat = 0; S[0].kind = "human"; }
    S[hostSeat] = { kind: "human", name: cleanName(name), uid: me };
    for (let i = 0; i < S.length; i++) if (i !== hostSeat && S[i].kind === "human") S[i] = { kind: "empty", name: "", uid: "" };
    const tried = new Set();
    for (let attempt = 0; attempt < SHORT_TRIES + 5; attempt++) {
      const c = attempt < SHORT_TRIES ? newCode(tried) : longCode();
      if (!c) continue;
      try {
        // A 2-digit code may still be held by a room of this game (open, playing,
        // or finished and not yet cleaned up, even one of our own): look first.
        if (c.length === 2 && (await F.getDoc(P.room(c))).exists()) continue;
        // One plain write (no transaction: that was a read + a commit, slow under
        // load). If someone took the code a moment ago the rules refuse it as an
        // update by a non-host, and we try another code.
        await F.setDoc(P.room(c), {
          gameId, hostUid: me, uids: [me], seats: S, seatUids: S.map((s) => s.uid),
          status: "lobby", options: clone(options), pubJson: "null", toAct: [], v: 0, hv: {},
          createdAt: F.serverTimestamp(), updatedAt: F.serverTimestamp(), expireAt: expireAt(),
        });
        await attach(c);
        // Sweep later, so it doesn't compete with the new room's first updates.
        setTimeout(() => sweep().catch(() => {}), 15000);
        return { ok: true, code: c };
      } catch (e) {
        if (String(e.message) !== "taken" && !String(e.code || "").includes("permission")) return fail(e);
      }
    }
    return fail(new Error("Couldn't make a room code. Try again."));
  }

  let turn = 0;                 // goes up with every join, new room and leave
  let asked = null;             // { name, p }: my ask to join that has no answer yet; p = the write of it
  let endAsk = null;            // ends the wait for the host, quietly
  let latest = null;            // the newest join's promise; none after a leave or a new room

  /** made (optional): the room's createdAt from an invite link, so an old link never enters a new room with the same code.
   *  Left before the host answered: { ok: false, message: "", left: true }, nothing to show. Asked again meanwhile (a second
   *  tap): the first ask gets the answer of the second. */
  function joinRoom(c, name, o) { return (latest = join(c, name, o)); }
  async function join(c, name, { made = 0 } = {}) {
    const my = ++turn, dropped = () => turn !== my;
    const quiet = () => (dropped() && latest) || { ok: false, message: "", left: true }, no = (e) => (dropped() ? quiet() : fail(e));
    try { await ready(); } catch (e) { return no(e); }
    if (dropped()) return quiet();
    c = String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!c) return fail(new Error("Type the room code first."));
    const said = await stopBye(c);
    if (dropped()) return quiet();
    await detach();
    let snap;
    try {
      if (said) await takeBackBye(c);
      snap = await F.getDoc(P.room(c));
      // Still listed, but a goodbye from before a reload may be waiting for a host who is away: take it back, look again.
      if (!said && snap.exists() && snap.data().uids.includes(me) && await takeBackBye(c)) snap = await F.getDoc(P.room(c));
    } catch (e) { return no(e); }
    if (dropped()) return quiet();
    if (!snap.exists()) return fail(new Error("No room with that code."));
    const r = snap.data();
    if (made && tsMillis(r.createdAt) !== made) return fail(new Error("That invite is for an old room."));
    code = c;
    // Our own login: straight back in (and back into our seat if a computer took it).
    if (r.uids.includes(me)) { backAt = Date.now(); await attach(c); return { ok: true, code: c, seat: r.seatUids.indexOf(me) }; }
    const nm = cleanName(name);
    // Mid-game a new login can only take a seat the host has marked open, or a
    // named seat the host approves. A returning login was let in above.
    const named = r.status === "lobby" ? null : r.seats.find((s) => ownsName(s, nm));
    const hasRoom = r.status === "lobby"
      ? r.seats.some((s) => s.kind === "empty")
      : !!named || r.seats.some((s) => s.kind === "computer" && s.open);
    if (!hasRoom) { code = null; return fail(new Error(r.status === "lobby" ? "That room is full." : "That game has already started.")); }
    const needsOk = !!(named && named.uid && !named.open);
    const TAKEN = "That seat belongs to someone else, ask the host.";
    const note = P.join(me);     // (this page may be out of the room, without a code, by the time it's used)
    try {
      asked = { name: nm, p: F.setDoc(note, { name: nm, leave: false, at: F.serverTimestamp(), expireAt: expireAt() }) };
      await asked.p;
    } catch (e) { if (dropped()) return quiet(); asked = null; code = null; return fail(e); }
    if (dropped()) return quiet();                               // (leave() takes the note back)
    joinPending = true;
    askingHost = needsOk;
    await attach(c);
    // Wait for the host to seat us (or turn us away by deleting the note).
    return await new Promise((resolve) => {
      let seenNote = false;
      let over = false;
      const stop = () => { over = true; clearTimeout(t); clearInterval(poll); off(); unsubNote(); joinPending = false; askingHost = false; asked = null; endAsk = null; };
      endAsk = () => { stop(); resolve(quiet()); };
      // Belt and braces while the host decides: if the note-deleted event is
      // ever missed, notice the answer anyway (1 read per 5 s, only while asking).
      const NO = needsOk ? TAKEN : "No free seat in that room.";
      const poll = needsOk ? setInterval(() => {
        F.getDoc(note).then((d) => { if (!d.exists() && seenNote) noteGone(); }).catch(() => {});
      }, 5000) : null;
      const refuse = async (msg) => {
        if (over) return;
        if (code !== c) { endAsk(); return; }   // in another room: nothing to say
        stop(); await detach(); resolve(fail(new Error(msg)));
      };
      // The host deletes the note once it has decided. Ask the server whether
      // we were seated (the room listener can lag on a slow device), then say no.
      let checking = false;
      const noteGone = () => {
        if (over || checking || mySeat() >= 0) return;
        checking = true;
        setTimeout(() => {
          F.getDoc(P.room(c)).then((r) => {
            checking = false;
            if (over || mySeat() >= 0) return;
            if (r.exists() && (r.data().seatUids || []).includes(me)) return;   // seated; the listener will catch up
            refuse(NO);
          }).catch(() => { checking = false; if (mySeat() < 0) refuse(NO); });
        }, 1000);
      };
      const t = setTimeout(() => {
        if (code === c) F.deleteDoc(note).catch(() => {});
        refuse(needsOk ? "The host didn't answer. " + TAKEN : "The host didn't answer. Are they still there?");
      }, needsOk ? 120000 : 20000);
      const off = ev.on("change", (s) => {
        if (!over && s.mySeat >= 0) { stop(); resolve({ ok: true, code: c, seat: s.mySeat }); }
      });
      const unsubNote = F.onSnapshot(note, (d) => {
        if (d.exists()) { seenNote = true; return; }
        if (seenNote) noteGone();
      }, () => {});
    });
  }

  /** Re-enter the last room after a reload. Resolves true if back in. The room is only forgotten when the server says
   *  it's gone, closed or no longer ours: with no internet the answer is false and the next try can still work. */
  async function resume() {
    let saved = store.get(RESUME_KEY);
    if (!saved || !saved.code) return false;
    try {
      await ready();
      const b = byes.get(byeKey(saved.code));
      if (b && b.left) { await b.left; saved = store.get(RESUME_KEY); if (!saved || !saved.code) return false; }   // leaving it right now
      const snap = await F.getDoc(P.room(saved.code));
      if (!snap.exists() || !snap.data().uids.includes(me) || snap.data().status === "closed") { store.del(RESUME_KEY); dropCopy(saved.code); return false; }
      backAt = Date.now();
      await attach(saved.code);
      return true;
    } catch (e) { return false; }
  }

  // ------------------------------------------------------------ listeners
  async function attach(c) {
    code = c;
    lastError = null;
    const unsubRoom = F.onSnapshot(P.room(c), (snap) => {
      relistens = 0;
      if (leavingCode === c) return;   // our own goodbye: leave() finishes the job
      if (!snap.exists() && !(snap.metadata && snap.metadata.fromCache)) dropCopy(c);   // (really gone, not just out of reach)
      if (!snap.exists() && room && room.status === "finished" && !closing && c === code) { roomGone(); return; }
      if (!snap.exists()) { room = null; mine = null; store.del(RESUME_KEY); stopTimers(); stopHost(); ev.emit("change", { mode: "online", status: "closed", code: c }); if (code === c && !room && !closing && !joinPending) detach(); return; }   // stop listening: strangers may get this code next
      const wasMember = room && room.uids.includes(me);
      room = snap.data();
      if (actingHost && room.hostUid === me) room = Object.assign({}, room, kept);   // seats the server hasn't got yet
      const member = room.uids.includes(me);
      if (member) {
        store.set(RESUME_KEY, { code: c });
        if (!wasMember) { listenMember(); startHeartbeat(); }
      } else if (wasMember) {
        // removed from the room
        dropCopy(c); store.del(RESUME_KEY); stopTimers(); room = null; mine = null;
        ev.emit("change", { mode: "online", status: "left", code });
        detach();
        return;
      }
      if (room.hostUid === me && !actingHost) { stopReplay(); becomeHost(); }
      else if (room.hostUid !== me) { dropCopy(c); if (actingHost) stopHost(); }
      if (member) listenPresence();
      roomArrived();
      if (actingHost) { scheduleBots(); boardCheck(); }
      autoChanged();
      changed();
    }, (e) => roomListenError(c, e));
    unsubRoom.__room = true;
    subs.push(unsubRoom);
  }

  // The host deleted a room whose game was over (an older online.js, or nobody seemed to be here): the result
  // stays on this screen as it is, only without anyone else in the room.
  let gone = false;
  function roomGone() {
    gone = true;
    store.del(RESUME_KEY); stopTimers(); stopPresence(); stopHost(); watchTaps(false);
    for (const u of subs) { try { u(); } catch (e) {} }
    subs = []; memberSubs = false;
    clearTimeout(holdT); holdT = null; clearTimeout(retryTimer); retryTimer = null; syncErr = null;
    const seats = room.seats.map((s) => (s.uid && s.uid !== me ? Object.assign({}, s, { uid: "" }) : s));
    room = Object.assign({}, room, { seats, seatUids: seats.map((s) => s.uid), uids: [me], hostUid: "-", hv: {} });
    changed();
  }

  // A listener can be refused for a moment around a reload (stale login token,
  // a dropped channel). If the server still lists us, quietly listen again.
  let relistens = 0;
  async function roomListenError(c, e) {
    const still = here(), member = denied(e) && code === c && relistens < 3 && await stillMember();
    if (!still()) return;
    if (member) {
      relistens++;
      setTimeout(() => {
        if (code !== c) return;
        subs = subs.filter((u) => { if (u.__room) { try { u(); } catch (x) {} return false; } return true; });
        attach(c);
      }, 1000 * relistens);
      return;
    }
    fail(e);
    problem("Lost the connection to the room. " + humanError(e));
  }

  let memberSubs = false;
  function listenMember() {
    if (memberSubs) return;
    memberSubs = true;
    subs.push(F.onSnapshot(P.hand(me), (d) => {
      if (!d.exists()) { if (room && room.status === "finished") return; mine = null; changed(); return; }   // over: the host is clearing up, my cards stay on the result
      const h = d.data();
      try { mine = JSON.parse(h.json); } catch (e) { mine = null; }
      myHandV = h.v;
      if (syncErr && !actingHost) syncErr = null;
      // v2: the host answered my move in my private doc (the room is written later).
      if (typeof h.pub === "string" && room && h.v > (room.v || 0)) {
        progress = { v: h.v, pj: h.pub, toAct: h.toAct || [] };
        shownV = Math.max(shownV, h.v);
        lastHandAt = now(); pendingActAt = 0;
        if (replay) stopReplay();
      }
      changed();
    }, (e) => problem(e)));
    listenPresence();
    lastTick = Date.now();
    staleTimer = setInterval(() => {
      // A long gap between ticks = this device slept (laptop lid, locked phone).
      if (Date.now() - lastTick > TICK_MS * 4) cameBack();
      lastTick = Date.now();
      checkHost();
      if (actingHost) { idleCheck(); checkAnswers(); }
      // Redraw only when someone's online dot (or the host-away flag) flipped.
      const s = snapshot();
      const sig = JSON.stringify([s.seats && s.seats.map((x) => x.online), s.hostAway]);
      if (sig !== tickSig) { tickSig = sig; changed(); }
    }, TICK_MS);
  }
  let tickSig = "";

  /**
   * Heartbeats in: the host hears everyone (away players, online dots); a
   * friend hears only the host (to notice a lost host), plus its own beat once
   * to learn how far its clock is off. Each beat costs a read per listener.
   */
  let presSub = null, presKey = "", skewSub = null;
  function onPres(d) {
    const at = d.exists() && d.data().at;
    if (!at || !at.toMillis) return false;
    presence[d.id] = at.toMillis();
    // Our own beat came back with the server's time: learn how far our clock is off.
    if (d.id === me && beatSentAt && !(d.metadata && d.metadata.hasPendingWrites)) { skew = at.toMillis() - beatSentAt; beatSentAt = 0; return true; }
    return false;
  }
  const presChanged = () => { checkHost(); if (actingHost) idleCheck(); changed(); };
  function listenPresence() {
    if (!memberSubs || !room) return;
    const key = actingHost ? "*" : room.hostUid;
    if (key === presKey) return;
    if (presSub) { try { presSub(); } catch (e) {} }
    presKey = key;
    if (key === "*") {
      presSub = F.onSnapshot(P.presence(), (snap) => { presence = {}; snap.forEach(onPres); presChanged(); }, () => {});
    } else {
      presence = {};
      presSub = F.onSnapshot(P.pres(key), (d) => { onPres(d); presChanged(); }, () => {});
      if (!skewSub && key !== me) {
        skewSub = F.onSnapshot(P.pres(me), (d) => { if (onPres(d) && skewSub) { const u = skewSub; skewSub = true; u(); } }, () => {});
      }
    }
  }
  function stopPresence() {
    for (const u of [presSub, skewSub]) if (typeof u === "function") { try { u(); } catch (e) {} }
    presSub = null; skewSub = null; presKey = "";
  }

  // ------------------------------------------------------------ presence
  let beatP = Promise.resolve();   // close() waits for a beat in flight, so it can't land after the clean-up
  let closing = false;             // close() is deleting the room: no more beats
  function beat() {
    if (closing || !code || !me || (globalThis.document && document.visibilityState === "hidden")) return;
    lastBeat = Date.now();
    beatSentAt = lastBeat;
    beatP = F.setDoc(P.pres(me), { at: F.serverTimestamp(), expireAt: expireAt() }).catch(() => {});
  }
  function startHeartbeat() {
    if (heartbeat) return;
    beat();
    // Free-quota writes: the host beats every 15 s while the table waits on it
    // (lobby, its turn, a computer's turn) and every 60 s while only friends
    // are to act; a room write counts as a beat. A friend beats every 60 s,
    // and a move it sent counts as a beat.
    heartbeat = setInterval(() => {
      const every = actingHost && hostBusy(viewToAct()) ? HOST_HEARTBEAT_MS : HEARTBEAT_MS;
      const last = Math.max(lastBeat, actingHost ? lastFlushAt : lastActAt);
      if (Date.now() - last >= every - 500) beat();
      boardCheck();
    }, TICK_MS);
    if (globalThis.document) document.addEventListener("visibilitychange", onVisible);
  }
  function onVisible() {
    if (document.visibilityState === "visible" && code && me && room) { beat(); cameBack(); boardCheck(true); }
    // Phone locked / tab hidden: send any batched moves now, the page may not come back.
    else if (document.visibilityState === "hidden" && actingHost && frames.length) flush();
  }

  // ------------------------------------------------------------ "Find players" board (2026-12-16)
  // While the room is in the lobby, its host posts a small notice at games/{gameId}/open/{code}
  // (host name, seats, free seats, times; nothing else), so others can find it without a code.
  // Re-posted when the seats change and every few minutes while the host's page is open;
  // taken down when the game starts or the room closes. A host who vanished simply stops
  // re-posting, and finders hide notices older than OPEN_STALE_MS.
  let boardSig = "", boardAt = 0, boardPosted = null, boardBusy = false;
  function boardCheck(force) {
    if (!actingHost || !room || !code || closing || boardBusy) return;
    if (room.status !== "lobby") { boardDrop(); return; }
    if (globalThis.document && document.visibilityState === "hidden") return;
    const hs = room.seats[mySeat()] || {};
    const free = room.seats.filter((s) => s.kind === "empty").length;
    const sig = [code, hs.name, room.seats.length, free].join("|");
    if (!force && sig === boardSig && Date.now() - boardAt < OPEN_EVERY_MS) return;
    boardBusy = true; boardSig = sig; boardAt = Date.now();
    const c = code;
    const made = room.createdAt && room.createdAt.toMillis ? room.createdAt : F.Timestamp.now();
    F.setDoc(P.open(c), { name: cleanName(hs.name), seats: room.seats.length, free, createdAt: made, at: F.serverTimestamp(), expireAt: F.Timestamp.fromMillis(Date.now() + OPEN_TTL_MS) })
      .then(() => { boardPosted = c; })
      .catch(() => { boardSig = ""; boardAt = Date.now(); })     // e.g. the game just started: try again later
      .finally(() => { boardBusy = false; if (room && code === c && room.status === "lobby" && boardSig) boardCheck(); else if (room && room.status !== "lobby") boardDrop(); });
  }
  function boardDrop() {
    if (!boardPosted) return Promise.resolve();
    const c = boardPosted;
    boardPosted = null; boardSig = "";
    return F.deleteDoc(P.open(c)).catch(() => {});
  }

  /**
   * Watch this game's waiting rooms (for a "Find players" list). cb gets
   * { rooms: [{ code, name, seats, free, createdAt, at }], error } — newest first, only rooms
   * with a free seat whose host is still there. Returns a stop function. ~1 read per notice change.
   */
  function watchOpen(cb) {
    let stopped = false, unsub = null, raw = null;
    const emit = () => {
      press.told.delete(emit);
      if (stopped || !raw) return;
      if (press.down) { press.told.add(emit); return; }   // a finger on a Join button: the list changes after it
      const t = Date.now();
      const rooms = raw.filter((r) => r.free > 0 && r.at && t - r.at < OPEN_STALE_MS && r.code !== code)
        .sort((a, b) => b.createdAt - a.createdAt);
      try { cb({ rooms, error: null }); } catch (e) { console.error(e); }
    };
    const tick = setInterval(emit, 20000);
    (async () => {
      try { await ready(); } catch (e) { if (!stopped) cb({ rooms: [], error: humanError(e) }); return; }
      if (stopped) return;
      const q = F.query(F.collection(db, "games", gameId, "open"), F.orderBy("at", "desc"), F.limit(30));
      unsub = F.onSnapshot(q, (snap) => {
        raw = snap.docs.map((d) => { const x = d.data(); return { code: d.id, name: String(x.name || "Player"), seats: x.seats | 0, free: x.free | 0, createdAt: tsMillis(x.createdAt), at: tsMillis(x.at) }; });
        emit();
      }, (e) => { if (!stopped) cb({ rooms: [], error: humanError(e) }); });
      if (stopped) unsub();
    })();
    return () => { stopped = true; clearInterval(tick); if (unsub) { try { unsub(); } catch (e) {} } };
  }

  /** This page is back (visible again, reloaded, or woke up): if a computer took our seat, take it back. */
  function cameBack() {
    backAt = Date.now();
    freshChance();
    if (room && myAuto()) reclaim();
  }

  /**
   * Take my seat back from the computer playing it for me. Automatic when this
   * page comes back (reload, rejoin, visible again, woke up) or on any tap
   * while a computer has the seat; games may also call it from a button.
   */
  let reclaimAt = 0;
  async function reclaim() {
    if (!room || !myAuto()) return { ok: true };
    if (Date.now() - reclaimAt < 4000) return { ok: true };   // one ask at a time
    reclaimAt = Date.now();
    const still = here();
    try {
      const i = mySeat();
      if (actingHost) {
        const seats = clone(room.seats);
        seats[i] = { kind: "human", name: ownName(seats[i]), uid: me };
        delete waitSince[i];
        await saveSeats(seats, room.uids);
        scheduleBots();
      } else {
        // Only the host writes who sits where: leave it a note.
        await F.setDoc(P.join(me), { name: cleanName(ownName(room.seats[i])), leave: false, at: F.serverTimestamp(), expireAt: expireAt() });
      }
      return { ok: true };
    } catch (e) { return still() ? fail(e) : AWAY; }
  }
  /** After each room update: just came back and a computer has my seat → ask for it; watch taps while it does. */
  function autoChanged() {
    const auto = !!room && myAuto();
    if (auto && Date.now() - backAt < 15000) reclaim();
    watchTaps(auto);
  }
  let tapWatch = false;
  const onTap = () => { if (room && myAuto()) reclaim(); };
  function watchTaps(on) {
    const doc = globalThis.document;
    if (!doc || on === tapWatch) return;
    tapWatch = on;
    for (const t of ["pointerdown", "keydown"]) (on ? doc.addEventListener : doc.removeEventListener).call(doc, t, onTap, true);
  }

  /** If the host has gone quiet, the lowest online human seat takes over. */
  function checkHost() {
    if (!room || room.hostUid === me || room.status === "closed" || !room.uids.includes(me)) return;
    // v2: only take over when the table actually waits on the host (its turn, a
    // computer's, the lobby, or a move of mine it hasn't answered) for 10 s and
    // the host's last sign of life is over 40 s old. While only friends are to
    // act the host beats slowly and that is fine.
    const busy = hostBusy(viewToAct()) || (pendingActAt && now() - pendingActAt > ANSWER_MS);
    if (busy && !busySince) busySince = Date.now();
    if (!busy) busySince = 0;
    if (!busy || Date.now() - busySince < 10000 || now() - hostSeen() < HOST_STALE_MS) { clearTimeout(claimTimer); claimTimer = null; return; }
    if (claimTimer) return;
    const order = room.seatUids.filter((u) => u && u !== room.hostUid && (u === me || !actSeen[u] || isOnline(u)));
    const rank = Math.max(0, order.indexOf(me));
    claimTimer = setTimeout(async () => {
      claimTimer = null;
      if (!room || room.hostUid === me || now() - hostSeen() < HOST_STALE_MS) return;
      const old = room.hostUid;
      try {
        await F.runTransaction(db, async (tx) => {
          const r = await tx.get(P.room(code));
          if (!r.exists() || r.data().hostUid !== old) throw new Error("already moved");
          tx.update(P.room(code), { hostUid: me });
        });
      } catch (e) { /* someone else got there, or the host came back */ }
    }, 1500 + rank * 3000);
  }

  // ------------------------------------------------------------ host side
  // 2026-12-31: a host whose page went away within HOLD_MS of a friend's move came back to the server's older table: the
  // moves were lost and both players waited for each other for 45 s. Now every step is also kept on the host's device.
  // Each save of the table carries a key of its own (host/state.k); the copy knows the keys that may be on the server (the
  // last save that was answered, and all since: one can land although its answer never came). A server table with any other
  // key was saved by somebody else, or by another tab: then the copy is older play and is thrown away. Version numbers
  // can't tell that: two hosts can both write version 8.
  let sentKeys = [];       // host: the last save that was answered, and all since
  // The moves already played, per player: { t: server time of the newest, ids: the last 20 }. It goes with the table, both in
  // host/state and in the copy, so a move whose note is still there (or turns up again) is never played twice.
  let acts = {};
  const copyKey = (c) => COPY + [gameId, c, me].join(".");
  const dropCopy = (c) => store.del(copyKey(c));
  function keepCopy() {
    if (!hostState || !room || !madeAt() || closing) return;
    try { globalThis.localStorage.setItem(copyKey(code), JSON.stringify({ at: Date.now(), made: madeAt(), ver, keys: sentKeys, acts, s: hostState })); }
    catch (e) { dropCopy(code); }        // full or blocked: no copy is better than an older one
  }
  /** My own copy, if it goes on from d (what the server has in host/state). */
  function ownCopy(d) {
    const c = store.get(copyKey(code));
    try {
      if (!c || !d.k || c.made !== madeAt() || !c.keys.includes(d.k) || !Number.isSafeInteger(c.ver) || c.ver < d.v || !c.s || typeof c.acts !== "object") return null;
      game.isOver(c.s); game.toAct(c.s); game.publicView(c.s);      // a broken one throws
      if (mySeat() >= 0) game.privateView(c.s, mySeat());
      return c;
    } catch (e) { return null; }
  }
  /** The table a new host starts from. */
  function takeTable(d) {
    const c = ownCopy(d);
    hostState = c ? c.s : JSON.parse(d.s);
    acts = (c ? c.acts : d.acts) || {};
    sentKeys = c ? c.keys : d.k ? [d.k] : [];
    ver = Math.max(ver, d.v || 0, c ? c.ver : 0);
    if (!c) dropCopy(code);
    // With a copy too: the browser writes it to the disk late, so after a crash it can be a few moves behind what a friend saw.
    if (room.status === "playing") ver += JUMP - 1;                 // (stepped() adds the one)
  }
  /** Copies of rooms nobody came back to. */
  function sweepCopies() {
    try {
      const ls = globalThis.localStorage;
      for (let i = ls.length - 1; i >= 0; i--) {
        const k = ls.key(i);
        if (k && k.startsWith(COPY)) { const c = store.get(k); if (!c || !(Date.now() - c.at < TTL_MS)) store.del(k); }
      }
    } catch (e) {}
  }
  const played = (by, id, at) => { const a = acts[by]; return !!a && (a.ids.includes(id) || (at > 0 && at < a.t - 5000)); };   // (5 s: two tabs of one player)
  const notePlayed = (by, id, at) => { const a = acts[by] || { t: 0, ids: [] }; acts = Object.assign({}, acts, { [by]: { t: Math.max(a.t, at), ids: a.ids.concat(id).slice(-20) } }); };

  async function becomeHost() {
    actingHost = true;
    lastHand = {};
    dropKept(); frames = []; seenV = {}; hv = {}; ver = room.v || 0; flushedToAct = (room.toAct || []).slice(); hostView = null;
    sentKeys = []; acts = {}; sweepCopies();
    progress = null;
    listenPresence();
    for (const k of Object.keys(waitSince)) delete waitSince[k];
    if (heartbeat && Date.now() - lastBeat > 5000) beat();   // a new host's last beat may be 60 s old: refresh it now
    if (room.status !== "playing") dropCopy(code);           // not begun, or over and saved: nothing to bring back
    if (room.status !== "lobby" && !hostState) {
      const run = hostRun;
      // A move tapped while the table loads waits for it (act awaits hostLoad).
      // (3 tries: a dropped read must not leave the new host without a table.)
      hostLoad = (async () => {
        for (let i = 0; i < 3 && run === hostRun && !hostState; i++) {
          try { const s = await F.getDoc(P.hostDoc()); if (s.exists() && run === hostRun) takeTable(s.data()); return; }
          catch (e) { if (run !== hostRun) return; if (i === 2) fail(e); else await new Promise((r) => setTimeout(r, 1000)); }
        }
      })();
      await hostLoad;
      if (run !== hostRun) return;
    }
    hostSubs.push(F.onSnapshot(P.joins(), (snap) => { joinsSnap = snap; processJoins(); }, () => {}));
    hostSubs.push(F.onSnapshot(P.actions(), (snap) => { processActions(snap); }, (e) => problem(e)));
    // A migrated host re-publishes so every hand doc is current again.
    if (hostState && room.status === "playing") { stepped(); flush().then(scheduleBots); }
    else scheduleBots();
    changed();
  }
  let hostRun = 0;          // goes up each time this page stops hosting: what an older write brings back is then ignored
  function stopHost() {
    const was = actingHost;
    hostRun++; clearTimeout(joinTimer); joinTimer = null; joinSaid = false;
    for (const u of hostSubs) { try { u(); } catch (e) {} }
    hostSubs = []; actingHost = false; hostState = null; joinsSnap = null; hostView = null;
    clearTimeout(botTimer); botTimer = null;
    clearTimeout(holdTimer); holdTimer = null; frames = []; saveFails = 0; saveSaid = false; dropKept();
    unanswered = new Set(); if (noAnswer) { noAnswer = false; syncErr = null; }
    if (was && room) { roomSeen = true; shownV = room.v || 0; listenPresence(); }
    handled.clear();          // a later spell as host re-reads any notes still waiting
    if (requests.length) { requests = []; renderPrompt(); }
  }

  let joinsSnap = null, joinsBusy = false, joinsRerun = false, joinTimer = null, joinSaid = false;
  const handled = new Set();
  async function processJoins() {
    if (!actingHost || !joinsSnap || !room) return;
    if (joinsBusy) { joinsRerun = true; return; }
    joinsBusy = true;
    const run = hostRun;
    try {
      // A joiner who gave up (deleted their note) is no longer asking.
      const live = new Set(joinsSnap.docs.map((d) => d.id));
      if (requests.some((q) => !live.has(q.uid))) { requests = requests.filter((q) => live.has(q.uid)); requestsChanged(); }
      for (const d of joinsSnap.docs) {
        const j = d.data(), uid = d.id;
        const key = uid + ":" + tsMillis(j.at) + ":" + !!j.leave;
        if (handled.has(key)) continue;
        handled.add(key);
        requests = requests.filter((q) => q.uid !== uid);
        const seats = clone(room.seats);
        let uids = room.uids.slice();
        if (j.leave) {
          const i = room.seatUids.indexOf(uid);
          // The game is over: nobody plays the seat any more, so the result keeps the name of whoever finished it.
          if (i >= 0) seats[i] = room.status === "lobby" ? { kind: "empty", name: "", uid: "" }
            : room.status === "finished" ? Object.assign({}, seats[i], { uid: "" })
            : { kind: "computer", name: ownName(seats[i]) + " (computer)", uid: "" };
          uids = uids.filter((u) => u !== uid);
        } else if (uids.includes(uid)) {
          // A member whose seat a computer is playing asks for it back.
          const i = room.seatUids.indexOf(uid);
          if (i >= 0 && isAuto(seats[i])) { seats[i] = { kind: "human", name: ownName(seats[i]), uid }; delete waitSince[i]; }
        } else {
          let i = -1;
          if (room.status === "lobby") i = seats.findIndex((s) => s.kind === "empty");
          else {
            // Seats belong to a login (uid), not a name. A new login gets a
            // named seat only if the host marked it open or says Allow.
            const n = seats.findIndex((s) => ownsName(s, j.name) && !isOnline(s.uid));
            if (n >= 0 && (seats[n].open || !seats[n].uid)) i = n;
            else if (n >= 0) {
              requests.push({ uid, name: cleanName(j.name), seat: n, seatName: seats[n].name, ref: d.ref });
              requestsChanged(requests[requests.length - 1]);
              continue;   // the note stays until the host answers
            } else i = seats.findIndex((s) => s.kind === "computer" && s.open);
          }
          if (i >= 0) uids = giveSeat(seats, uids, i, uid, j.name);
        }
        try { await saveSeats(seats, uids); }
        catch (e) {
          // Not saved: the note is still there, so do it again soon (said once, not at every try).
          if (run !== hostRun) return;
          handled.delete(key);
          clearTimeout(joinTimer); joinTimer = setTimeout(() => { joinTimer = null; processJoins(); }, JOIN_AGAIN_MS);
          if (!joinSaid) { joinSaid = true; fail(e); }
          return;
        }
        if (run !== hostRun) return;
        joinSaid = false;
        await F.deleteDoc(d.ref).catch(() => {});
        if (run !== hostRun) return;
      }
    } catch (e) { fail(e); }
    finally {
      joinsBusy = false;
      if (joinsRerun) { joinsRerun = false; processJoins(); }
      scheduleBots();
    }
  }

  /** Put login `uid` into seat i (mutates seats). Returns the new member list. */
  function giveSeat(seats, uids, i, uid, name) {
    let u = uids.slice();
    if (seats[i].uid) u = u.filter((x) => x !== seats[i].uid);
    seats[i] = { kind: "human", name: cleanName(seats[i].kind === "human" || seats[i].was ? ownName(seats[i]) : name), uid };
    u.push(uid);
    delete lastHand[uid];
    return u;
  }

  async function saveSeats(seats, uids) {
    if (JSON.stringify(seats) === JSON.stringify(room.seats) && JSON.stringify(uids) === JSON.stringify(room.uids)) return;
    const upd = { seats, seatUids: seats.map((s) => s.uid), uids };
    if (room.status === "playing" && hostState) {
      room = Object.assign({}, room, upd);
      await flush(upd);
    } else {
      const run = hostRun;
      await writeSeats(upd);
      if (run === hostRun) room = Object.assign({}, room, upd);
    }
  }
  /** Write the seats by themselves. They include whatever was kept (below), so once saved nothing older may follow. */
  async function writeSeats(upd) {
    const was = kept, mine = kept.seats ? (kept = Object.assign({}, kept, upd)) : kept;
    try { await saving(F.updateDoc(P.room(code), Object.assign({ updatedAt: F.serverTimestamp(), expireAt: expireAt() }, upd))); }
    catch (e) { if (kept === mine) kept = was; throw e; }
    if (kept === mine) dropKept();
  }

  // 2026-12-30: seat changes the server hasn't got yet. A refused flush() used to lose them: the retry sent the table
  // without them and the old seats came back. They now go with every flush until one gets through (newer ones win), and
  // are dropped as soon as this page stops hosting the room. A flush that is under way when a newer change comes
  // doesn't clear that one: `kept` is a new object for each change.
  let kept = {};           // {seats, seatUids, uids}, or empty
  const lent = {};         // seat -> uid: given to a computer because its player was away, not saved yet
  function dropKept() { kept = {}; for (const i of Object.keys(lent)) delete lent[i]; }
  /** Their player came back before that was ever saved: nobody else saw a computer there, so the seat stays theirs. */
  function takeBackLent() {
    let seats = null;
    for (const i of Object.keys(lent)) {
      const s = room.seats[i];
      if (!isAuto(s) || s.uid !== lent[i]) { delete lent[i]; continue; }
      if (!isOnline(s.uid)) continue;
      seats = seats || clone(room.seats);
      seats[i] = { kind: "human", name: ownName(s), uid: s.uid };
      delete lent[i]; delete waitSince[i];
    }
    if (seats) kept = Object.assign({}, kept, { seats, seatUids: seats.map((s) => s.uid) });
  }

  // ------------------------------------------------------------ seat requests (host)
  function requestsChanged(added) {
    if (added) ev.emit("seatRequest", {
      uid: added.uid, name: added.name, seat: added.seat, seatName: added.seatName,
      allow: () => answerSeat(added.uid, true), deny: () => answerSeat(added.uid, false),
    });
    renderPrompt();
    changed();
  }

  /** Host: Allow (true) or Deny (false) a request for someone else's seat. */
  async function answerSeat(uid, yes) {
    try {
      needHost();
      const q = requests.find((x) => x.uid === uid);
      if (!q) throw new Error("That request is gone.");
      requests = requests.filter((x) => x !== q);
      requestsChanged();
      if (yes) {
        const s = room.seats[q.seat];
        if (!ownsName(s, q.seatName)) throw new Error("That seat has changed.");
        if (isOnline(s.uid)) throw new Error(s.name + " is back online.");
        if (!room.uids.includes(uid)) {
          const seats = clone(room.seats);
          await saveSeats(seats, giveSeat(seats, room.uids, q.seat, uid, q.name));
        }
      }
      await F.deleteDoc(q.ref).catch(() => {});
      scheduleBots();
      return { ok: true };
    } catch (e) {
      const q = requests.find((x) => x.uid === uid);
      if (!q && code) F.deleteDoc(P.join(uid)).catch(() => {});
      return fail(e);
    }
  }

  /** Minimal built-in Allow / Deny card, shown only if the game has no "seatRequest" listener. */
  function renderPrompt() {
    const doc = globalThis.document;
    if (!doc || !doc.body) return;
    let box = doc.getElementById("online-seat-requests");
    if (!actingHost || !requests.length || ev.count("seatRequest")) { if (box) box.remove(); return; }
    if (!box) {
      box = doc.createElement("div");
      box.id = "online-seat-requests";
      box.style.cssText = "position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483647;display:flex;flex-direction:column;gap:8px;width:min(360px,calc(100vw - 32px));font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif";
      doc.body.appendChild(box);
    }
    box.textContent = "";
    for (const q of requests) {
      const card = doc.createElement("div");
      card.setAttribute("role", "alertdialog");
      card.style.cssText = "background:#1a1e2b;color:#e8eaf0;border:1px solid #2a3042;border-radius:14px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.45)";
      const msg = doc.createElement("div");
      msg.textContent = "Someone on another device typed “" + q.seatName + "” and wants " + q.seatName + "’s seat.";
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;gap:8px;margin-top:10px";
      const btn = (label, filled, yes) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.dataset.answer = yes ? "allow" : "deny";
        b.style.cssText = "flex:1;font:inherit;font-weight:600;border-radius:10px;padding:10px 14px;cursor:pointer;" +
          (filled ? "background:#6ea8fe;color:#0f1117;border:0" : "background:transparent;color:#e8eaf0;border:1px solid #6ea8fe");
        b.onclick = () => answerSeat(q.uid, yes);
        return b;
      };
      row.append(btn("Allow", true, true), btn("Deny", false, false));
      card.append(msg, row);
      box.appendChild(card);
    }
  }

  async function processActions(snap) {
    if (!actingHost) return;
    if (processing) { rerun = true; return; }
    processing = true;
    const run = hostRun;
    try {
      if (!hostState) return;
      const docs = snap.docs.slice().sort((a, b) => tsMillis(a.data().at) - tsMillis(b.data().at));
      let moved = false;
      let extra = null;
      const actors = new Set();
      for (const d of docs) {
        const x = d.data();
        const at = tsMillis(x.at), again = played(x.by, d.id, at);
        if (x.by && at) actSeen[x.by] = Math.max(actSeen[x.by] || 0, at);
        if (!again) notePlayed(x.by, d.id, at);
        if (!again && room.seatUids[x.seat] === x.by) {
          try {
            hostState = step(game, hostState, x.seat, x.a, rng); moved = true;
            stepped(); actors.add(x.by);
            delete waitSince[x.seat];
            // A move from the owner of a computer-played seat = they're back.
            if (isAuto(room.seats[x.seat])) {
              const seats = clone(room.seats);
              seats[x.seat] = { kind: "human", name: ownName(seats[x.seat]), uid: x.by };
              extra = { seats, seatUids: seats.map((s) => s.uid) };
              room = Object.assign({}, room, extra);
            }
          } catch (e) { if (room.status === "playing") keepCopy(); /* illegal move: dropped, the game carries on */ }
        }
        await F.deleteDoc(d.ref).catch(() => {});
        if (run !== hostRun) return;
      }
      if (moved) { changed(); await settle(extra, actors); }
    } catch (e) { fail(e); }
    finally {
      processing = false;
      if (rerun) { rerun = false; try { processActions(await F.getDocs(P.actions())); } catch (e) {} }
      scheduleBots();
    }
  }

  /** Host: the state just moved on — remember the new table as a frame for the replay. */
  function stepped() {
    ver = Math.max(ver, room.v || 0) + 1;
    hostView = null;
    const over = !!game.isOver(hostState);
    frames.push({ v: ver, p: JSON.stringify(game.publicView(hostState) ?? null), t: over ? [] : game.toAct(hostState) });
    let bytes = frames.reduce((n, f) => n + f.p.length, 0);
    while (frames.length > 1 && (bytes > FRAME_BYTES || frames.length > 150)) bytes -= frames.shift().p.length;   // drop the oldest frames, never the table (rules allow 200)
    keepCopy();
  }

  /**
   * Host: after moves, decide who must hear about them NOW.
   *  - the game ended, seats changed, or a person must act who the room
   *    doesn't list yet (the rules check moves against the room) → write the room;
   *  - else friends who must act (or who just moved) and haven't seen this
   *    version: two or more → write the room; exactly one → write only that
   *    friend's private doc, with the new table inside (1 write);
   *  - else hold the moves; the room is written within HOLD_MS for watchers.
   */
  async function settle(extra, actors) {
    if (!actingHost || !hostState || !room) return;
    if (extra || game.isOver(hostState)) return flush(extra || {});
    const toAct = game.toAct(hostState);
    const hs = mySeat();
    const person = (i) => room.seats[i] && room.seats[i].kind === "human" && room.seats[i].uid;
    if (toAct.some((i) => person(i) && i !== hs && !flushedToAct.includes(i))) return flush();
    const need = new Set();
    for (const i of toAct) if (person(i) && i !== hs && (seenV[room.seats[i].uid] || 0) < ver) need.add(room.seats[i].uid);
    for (const u of actors || []) if (u !== me && room.uids.includes(u) && (seenV[u] || 0) < ver) need.add(u);
    if (need.size > 1) return flush();
    if (need.size === 1) await sendProgress([...need][0]);
    hold();
  }
  function hold() {
    if (holdTimer || !frames.length) return;
    holdTimer = setTimeout(() => { holdTimer = null; if (frames.length) flush(); }, HOLD_MS);
  }

  /** Host: one write to one friend's private doc — their hand plus the table as it is now. */
  async function sendProgress(uid) {
    const i = room.seatUids.indexOf(uid);
    if (i < 0) return;
    const json = JSON.stringify(game.privateView(hostState, i) ?? null);
    const over = !!game.isOver(hostState);
    seenV[uid] = ver;
    lastHand[uid] = json;
    hv[uid] = ver;
    const run = hostRun;
    try {
      await saving(F.setDoc(P.hand(uid), { json, v: ver, pub: JSON.stringify(game.publicView(hostState) ?? null), toAct: over ? [] : game.toAct(hostState), expireAt: expireAt() }));
    } catch (e) { if (run === hostRun) { delete lastHand[uid]; saveFailed(e); } }
  }
  let hv = {};             // host: uid -> version of the hand doc last written

  /** Host: write the room (public view + batched frames), changed private hands and the full state in one batch. */
  async function flush(extra = {}) {
    if (!actingHost || !hostState || !room) return;
    clearTimeout(holdTimer); holdTimer = null;
    if (Object.keys(extra).length) kept = Object.assign({}, kept, extra);
    takeBackLent();
    const sending = kept;
    room = Object.assign({}, room, sending);
    if (ver <= (room.v || 0)) ver = (room.v || 0) + 1;
    const v = ver;
    const over = !!game.isOver(hostState);
    const toAct = over ? [] : game.toAct(hostState);
    hv = Object.assign({}, room.hv || {}, hv);
    const b = F.writeBatch(db);
    room.seats.forEach((s, i) => {
      if (!s.uid) return;     // a human, or a computer playing for its owner (who still sees the hand)
      const json = JSON.stringify(game.privateView(hostState, i) ?? null);
      seenV[s.uid] = v;
      if (lastHand[s.uid] === json) return;
      lastHand[s.uid] = json;
      hv[s.uid] = v;
      b.set(P.hand(s.uid), { json, v, expireAt: expireAt() });
    });
    const k = Math.random().toString(36).slice(2) + Date.now().toString(36);
    b.set(P.hostDoc(), { s: JSON.stringify(hostState), v, k, acts, expireAt: expireAt() });
    const sent = frames.filter((f) => f.v < v);
    const upd = Object.assign({}, sending, {
      pubJson: JSON.stringify(game.publicView(hostState) ?? null), toAct, v, hv: Object.assign({}, hv), frames: sent,
      status: over ? "finished" : "playing", updatedAt: F.serverTimestamp(), expireAt: expireAt(),
    });
    b.update(P.room(code), upd);
    room = Object.assign({}, room, upd);
    sentKeys = sentKeys.concat(k); keepCopy();         // before it goes out: it may land and the answer never come
    const unsent = frames, run = hostRun;
    frames = []; flushedToAct = toAct.slice(); lastFlushAt = Date.now();
    try { await saving(b.commit()); if (run !== hostRun) return true; sentKeys = sentKeys.slice(Math.max(0, sentKeys.indexOf(k))); if (over) dropCopy(code); if (kept === sending) dropKept(); saveFails = 0; saveSaid = false; if (syncErr) { syncErr = null; changed(); } return true; }
    catch (e) { if (run === hostRun) { sentKeys = sentKeys.filter((x) => x !== k); lastHand = {}; frames = unsent.concat(frames); saveFailed(e); } return false; }
  }
  /**
   * A host write was refused: snap.problem stands until a save gets through, and "error" says it ONCE per outage
   * (2026-12-30: most games only show "error", so a host whose saves failed saw nothing). A first "permission denied"
   * waits for the retry: a phone that slept may simply not know yet that someone else hosts now.
   */
  let saveFails = 0, saveSaid = false;
  function saveFailed(e) {
    saveFails++;
    problem(e);
    retryFlush();
    if (saveSaid || (denied(e) && saveFails < 2)) return;
    saveSaid = true;
    ev.emit("error", syncErr);
  }
  /**
   * 2026-12-30: a host write can also get NO answer: with the daily limit used up, or a dead connection, the library
   * keeps the write and sends it again by itself (test/quota-pending.mjs), so nothing ever fails here. After
   * NO_ANSWER_MS that is said like a refused save, once per outage, until a write gets through. We don't know the
   * reason, so none is given, and we never send the write again ourselves.
   */
  let unanswered = new Set(), noAnswer = false;   // host writes on their way; noAnswer: the message is up because of them
  async function saving(p) {
    const mine = unanswered, w = { at: Date.now(), p };   // stopHost() starts a new set: old writes then change nothing
    mine.add(w);
    try { await p; }
    catch (e) { mine.delete(w); if (mine === unanswered && noAnswer) { noAnswer = false; if (!saveFails) syncErr = null; } throw e; }
    mine.delete(w);
    if (mine !== unanswered) return;
    freshChance();                                     // the queue moves: the next ones get their own time
    if (noAnswer) { noAnswer = false; if (!saveFails) { saveSaid = false; syncErr = null; changed(); } }
  }
  function freshChance() { for (const w of unanswered) w.at = Date.now(); }
  function checkAnswers() {
    if (!unanswered.size || noAnswer) return;
    if (closing || leaveP || (globalThis.document && document.visibilityState === "hidden")) { freshChance(); return; }
    if (Date.now() - Math.min(...[...unanswered].map((w) => w.at)) < NO_ANSWER_MS) return;
    noAnswer = true;
    if (!syncErr) problem({ code: "unavailable" });
    if (!saveSaid) { saveSaid = true; ev.emit("error", syncErr); }
  }
  /** A host write failed: try the whole table again in 5 s until it gets through (the banner stays up). */
  function retryFlush() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; if (actingHost && hostState && room && syncErr) flush(); }, 5000);
  }

  /**
   * Host: a player who is AWAY (no heartbeat: tab closed, phone locked, no
   * signal) and whose move the table has waited on for the turn timeout gets a
   * computer in their seat, so the game doesn't stall. The seat stays theirs:
   * when they come back it's handed back (reclaim). Players who are here are
   * never hurried. Room setting: options.turnTimeoutSec (0 = never).
   */
  let idleBusy = false;
  function idleCheck() {
    if (!actingHost || !hostState || !room || room.status !== "playing" || idleBusy) return;
    const waiting = new Set(game.isOver(hostState) ? [] : game.toAct(hostState));
    for (const k of Object.keys(waitSince)) if (!waiting.has(+k) || !room.seats[k] || room.seats[k].kind !== "human") delete waitSince[k];
    const t = now(), limit = timeoutMs();
    const late = [];
    for (const i of waiting) {
      const s = room.seats[i];
      if (!s || s.kind !== "human" || !s.uid) continue;
      if (waitSince[i] == null) waitSince[i] = t;
      if (limit > 0 && s.uid !== me && t - waitSince[i] >= limit && !isOnline(s.uid)) late.push(i);
    }
    if (!late.length) return;
    const seats = clone(room.seats);
    for (const i of late) { seats[i] = { kind: "computer", name: seats[i].name + " (computer)", uid: seats[i].uid, was: seats[i].name }; lent[i] = seats[i].uid; delete waitSince[i]; }
    idleBusy = true;
    saveSeats(seats, room.uids).catch((e) => fail(e)).finally(() => { idleBusy = false; scheduleBots(); });
  }

  function scheduleBots() {
    if (actingHost) idleCheck();
    if (!actingHost || leavingCode || botTimer || !hostState || !room || room.status !== "playing" || game.isOver(hostState)) return;
    const kind = (s) => room && room.seats[s] && room.seats[s].kind;
    const bots = game.toAct(hostState).filter((s) => kind(s) === "computer" && !skipped(game, hostState, s, kind));
    if (!bots.length) return;
    botTimer = setTimeout(async () => {
      botTimer = null;
      if (!actingHost || !hostState) return;
      try {
        for (const s of bots) {
          if (game.isOver(hostState) || !game.toAct(hostState).includes(s) || skipped(game, hostState, s, kind)) continue;
          hostState = step(game, hostState, s, game.bot(botCtx(game, hostState, s), s, rng), rng);
          stepped();
        }
        changed();
        await settle(null, null);
      } catch (e) { fail(e); }
      scheduleBots();
    }, botDelayMs);
  }

  // ------------------------------------------------------------ host controls
  const needHost = () => { if (!actingHost || !room) throw new Error("Only the host can do that."); };

  async function setSeat(i, kind, name) {
    try {
      needHost();
      const seats = clone(room.seats);
      if (!seats[i]) throw new Error("No such seat.");
      if (seats[i].uid === me) throw new Error("That's your seat.");
      let uids = room.uids;
      if (kind === "open" && room.status !== "lobby") {
        // Offer the seat up: the next person who joins takes it without asking
        // (a computer seat: under any name; a player's seat: under that name).
        if (seats[i].kind === "empty") throw new Error("No such seat.");
        seats[i] = Object.assign({}, seats[i], { open: true });
      } else if (room.status === "lobby") {
        if (kind === "open") kind = "empty";
        if (!["computer", "empty"].includes(kind)) throw new Error("A seat can be a computer or empty.");
        if (seats[i].uid) uids = uids.filter((u) => u !== seats[i].uid);
        seats[i] = kind === "computer" ? { kind, name: name || "Computer " + (i + 1), uid: "" } : { kind, name: "", uid: "" };
      } else {
        if (kind !== "computer") throw new Error("During a game a seat can only be handed to a computer.");
        if (isAuto(seats[i])) return { ok: true };
        // A player's seat: the computer plays it, but it stays theirs, so their
        // phone gets it back when it returns (reclaim). setSeat(i, "open") lets someone else have it.
        const owner = seats[i].kind === "human" ? seats[i].uid : "";
        const was = seats[i].kind === "human" ? seats[i].name : "";
        seats[i] = { kind, name: name || (seats[i].name ? seats[i].name + " (computer)" : "Computer " + (i + 1)), uid: owner };
        if (owner) seats[i].was = was;
      }
      await writeSeats({ seats, seatUids: seats.map((s) => s.uid), uids });
      return { ok: true };
    } catch (e) { return fail(e); }
  }

  async function setOptions(options) {
    try { needHost(); await saving(F.updateDoc(P.room(code), { options: clone(options), updatedAt: F.serverTimestamp(), expireAt: expireAt() })); return { ok: true }; }
    catch (e) { return fail(e); }
  }

  async function start(options) {
    letGo();
    try {
      needHost();
      if (room.status !== "lobby") throw new Error("Already started.");
      const opts = options ? clone(options) : (room.options || {});
      const seats = room.seats.map((s, i) => (s.kind === "empty" ? { kind: "computer", name: "Computer " + (i + 1), uid: "" } : s));
      if (game.minSeats && seats.length < game.minSeats) throw new Error("Needs at least " + game.minSeats + " seats.");
      const before = room;
      hostState = game.setup(seats.length, opts, rng, seats.map((s) => ({ kind: s.kind, name: s.name })));
      room = Object.assign({}, room, { seats, seatUids: seats.map((s) => s.uid), options: opts, status: "playing" });
      frames = []; hostView = null; sentKeys = []; acts = {};
      const run = hostRun, saved = await flush({ seats, seatUids: room.seatUids, options: opts });
      if (run !== hostRun) return { ok: false, stale: true, message: STALE_MSG };   // left meanwhile
      if (saved === false) {
        // the game never reached the server: back to the lobby, and say why
        const why = syncErr;
        clearTimeout(retryTimer); retryTimer = null; syncErr = null; saveFails = 0; saveSaid = false;
        dropCopy(code); dropKept(); room = before; hostState = null; frames = []; hostView = null;
        changed();
        return { ok: false, message: "The game didn't start: " + why };
      }
      changed();
      scheduleBots();
      boardDrop();
      return { ok: true };
    } catch (e) { return fail(e); }
  }

  // ------------------------------------------------------------ moves
  async function act(action) {
    letGo();
    if (!room) return fail(new Error("Not in a game."));
    const seat = mySeat();
    if (seat < 0) return fail(new Error("You don't have a seat."));
    if (!viewToAct().includes(seat)) return replay ? { ok: false, stale: true, message: STALE_MSG } : fail(new Error("Not your turn."));
    const still = here();
    if (actingHost && !hostState) {                 // just took over, or just back: the table is still loading, and may be a newer one
      const shown = () => { const w = view(); return w.pj + (w.mj != null ? w.mj : JSON.stringify(mine ?? null)); }, was = shown();
      await hostLoad;
      if (!still()) return AWAY;
      // Another table than the one that was tapped on: this very move may already be in it.
      if (!room || shown() !== was || !viewToAct().includes(seat)) return { ok: false, stale: true, message: STALE_MSG };
    }
    if (actingHost) {
      if (!hostState) return { ok: false, stale: true, message: STALE_MSG };
      try { hostState = step(game, hostState, seat, action, rng); }
      catch (e) { return fail(e); }
      stepped();
      delete waitSince[seat];
      let extra = null;
      if (isAuto(room.seats[seat])) {
        const seats = clone(room.seats);
        seats[seat] = { kind: "human", name: ownName(seats[seat]), uid: me };
        extra = { seats, seatUids: seats.map((s) => s.uid) };
        room = Object.assign({}, room, extra);
      }
      changed();
      await settle(extra, null);
      scheduleBots();
      return { ok: true };
    }
    try {
      await F.addDoc(P.actions(), { by: me, seat, a: clone(action), at: F.serverTimestamp(), expireAt: expireAt() });
      if (!still()) return AWAY;
      pendingActAt = now(); lastActAt = Date.now();
      return { ok: true };
    } catch (e) {
      if (!still()) return AWAY;
      // Our copy of the table was one update behind (it was no longer this
      // seat's turn, or a reload was still catching up). The rules refused the
      // move, which is right, but we are still in the room: say so gently
      // and don't raise the scary "not in this room" error.
      const member = denied(e) && await stillMember();
      if (!still()) return AWAY;
      return member ? { ok: false, stale: true, message: STALE_MSG } : fail(e);
    }
  }

  // ------------------------------------------------------------ leaving
  // 2026-12-31: a goodbye used to be ordinary writes, which the library keeps for as long as nobody answers: Leave then
  // never finished, and the goodbye could land long after the player had come back. It is now a transaction (never
  // queued) that this page repeats itself, and drops when the player goes back into that room, also through another
  // createOnline() (so the goodbyes are kept for the whole page, in `byes`). Leave waits BYE_MS.
  let leaveP = null, leavingCode = null;   // leavingCode: we are handing this room over and no longer listen to it
  const byeKey = (c) => [gameId, c, me].join("/");
  const newBye = () => { const b = { c: code, made: madeAt(), off: false, p: Promise.resolve(), left: null }; byes.set(byeKey(code), b); return b; };
  const forget = (c) => { const s = store.get(RESUME_KEY); if (!s || s.code === c) store.del(RESUME_KEY); };   // (not a room entered meanwhile)
  const passing = (e) => /unavailable|resource-exhausted|deadline-exceeded|aborted|cancelled|internal|unknown|network/.test(String((e && e.code) || ""));

  /** Leave the room, within about 3 seconds. The host hands over to another online player, or closes it. */
  function leave() {
    if (leaveP) return leaveP;
    turn++; latest = null;
    const ask = asked, b = code && !gone && (room || ask) ? newBye() : null;
    if (endAsk) endAsk();
    hush = code;                                   // by code, not "while leaving": a new room may already be talking
    leaveP = goAway(b, ask).finally(() => { leaveP = null; leavingCode = null; hush = null; });
    if (b) b.left = leaveP;
    return leaveP;
  }
  async function goAway(b, ask) {
    if (!b) { await detach(); return { ok: true }; }
    const c = b.c;
    let err = null;
    b.p = farewell(b, ask).catch((e) => { err = e; });
    if (await within(b.p, BYE_MS) && err) fail(err);
    closing = false;                               // (nobody was here, so it was closing the room)
    if (code && code !== c) return { ok: true };   // already in another room
    forget(c);
    await detach();
    return { ok: true };
  }

  async function farewell(b, ask) {
    const name = cleanName(((room && room.seats[mySeat()]) || ask || {}).name);
    let hand = null;
    stopTimers();                                                // now, not after a wait: this page may be in another room by then
    if (actingHost) {
      if (frames.length && room.status === "playing") flush();   // batched moves first (it has set \`room\` when it returns)
      const r = room, saves = [...unanswered].map((w) => w.p);
      const others = r.seats.filter((s) => s.kind === "human" && s.uid && s.uid !== me && isOnline(s.uid));
      // Over: someone may still be reading the result, so the room is handed over too (deleting it would wipe their screen).
      if (!others.length || !["playing", "finished"].includes(r.status)) return tidy(b);
      const seats = clone(r.seats), i = mySeat();
      if (i >= 0) seats[i] = r.status === "finished" ? Object.assign({}, seats[i], { uid: "" })
        : { kind: "computer", name: ownName(seats[i]) + " (computer)", uid: "" };
      hand = { seats, seatUids: seats.map((s) => s.uid), uids: r.uids.filter((u) => u !== me), hostUid: others[0].uid };
      leavingCode = b.c;
      clearTimeout(botTimer); botTimer = null;
      for (const p of saves) await p.catch(() => {});            // a save still on its way must land before the new host reads
    }
    if (ask) await ask.p.catch(() => {});                      // the goodbye must come after the ask, not before it
    await within(beatP, 1000);                                 // a beat after the goodbye would leave a "present" note
    for (let i = 0; !b.off; i++) {
      try { await F.runTransaction(db, (tx) => sayBye(tx, b, hand, name)); dropCopy(b.c); return; }
      catch (e) { if (b.off) return; if (!passing(e) || i >= BYE_TRIES) throw e; }
      await pause(BYE_AGAIN_MS);
    }
  }
  /** One try. It holds only if the room and my "present" note are as read here, so not if I'm back in the room by then. */
  async function sayBye(tx, b, hand, name) {
    const r = await tx.get(P.room(b.c)), d = r.exists() ? r.data() : null;
    if (!d || (b.made && tsMillis(d.createdAt) !== b.made)) return;       // the room is gone, or it's a later one on this code
    const here = d.uids.includes(me) && (await tx.get(P.pres(me, b.c))).exists();
    if (b.off) throw new Error("back in the room");
    if (d.hostUid === me && !hand) return;                                // hosting came to me meanwhile: the others take over as usual
    if (d.hostUid === me) tx.update(P.room(b.c), Object.assign({ updatedAt: F.serverTimestamp(), expireAt: expireAt() }, hand));
    else tx.set(P.join(me, b.c), { name, leave: true, at: F.serverTimestamp(), expireAt: expireAt() });
    if (here) tx.delete(P.pres(me, b.c));
  }
  /** Going (back) into room c: a goodbye still being tried there stops. true = this page said goodbye to c before. */
  async function stopBye(c) {
    const k = byeKey(c), b = byes.get(k);
    if (!b) return false;
    if (b.left) await b.left;
    b.off = true; if (byes.get(k) === b) byes.delete(k);
    await within(b.p, BYE_MS);
    return true;
  }
  /** My goodbye lies in the room and its host hasn't read it: take it back. false = there was none. */
  async function takeBackBye(c) {
    let d;
    try { d = await F.getDoc(P.join(me, c)); } catch (e) { return false; }
    if (!d.exists() || !d.data().leave) return false;
    await within(F.deleteDoc(P.join(me, c)), BYE_MS);
    await pause(1000);                                           // the host may have been reading it just then
    return true;
  }

  /** Host: end the room for everyone and delete its documents now. With no answer in about 3 s: later, by itself. */
  async function close() {
    const c = code;
    let b, err = null, done;
    try {
      needHost();
      b = newBye();
      b.p = tidy(b).catch((e) => { err = e; });
      done = await within(b.p, BYE_MS);
      if (done && err) throw err;
    } catch (e) { closing = false; return fail(e); }
    closing = false;
    if (code && code !== c) return { ok: true };
    forget(c);
    await detach();
    return { ok: true };
  }
  async function tidy(b) {
    const c = b.c, r = room, board = boardPosted;
    // Everyone who ever got a hand (hv), not just who is seated now.
    const uids = [...new Set(r.seats.map((s) => s.uid).filter(Boolean).concat(Object.keys(r.hv || {})))];
    const at = (...p) => F.doc(db, "games", gameId, "rooms", c, ...p);
    const drop = async (ref) => { if (!b.off) await F.deleteDoc(ref).catch(() => {}); };
    closing = true;
    stopHost();
    stopTimers();
    await beatP;
    // take the room off the "Find players" board first (the rules check the room's host)
    if (r.status === "lobby" || board) { boardPosted = null; await drop(P.open(c)); }
    for (const u of uids) await drop(at("hands", u));
    for (const sub of ["actions", "presence", "joins"]) {
      if (b.off) return;
      try { const s = await F.getDocs(F.collection(db, "games", gameId, "rooms", c, sub)); for (const d of s.docs) await drop(d.ref); } catch (e) {}
    }
    // getDocs can miss our own latest beat (it may answer from our listener's view): delete it by name.
    await drop(at("presence", me));
    await drop(at("host", "state"));
    if (!b.off) { await F.deleteDoc(P.room(c)); dropCopy(c); }
  }

  function stopTimers() {
    clearInterval(heartbeat); heartbeat = null;
    clearInterval(staleTimer); staleTimer = null;
    clearTimeout(claimTimer); claimTimer = null;
    if (globalThis.document) document.removeEventListener("visibilitychange", onVisible);
  }
  async function detach() {
    if (endAsk) endAsk();
    asked = null;
    for (const u of subs) { try { u(); } catch (e) {} }
    subs = []; memberSubs = false;
    stopPresence(); stopReplay();
    stopHost(); stopTimers(); watchTaps(false);
    visit++; room = null; mine = null; code = null; presence = {}; joinPending = false; askingHost = false; myHandV = -1;
    progress = null; shownV = -1; roomSeen = false; pendingActAt = 0; lastHandAt = 0; busySince = 0;
    syncErr = null; clearTimeout(retryTimer); retryTimer = null; clearTimeout(holdT); holdT = null;
    noTakeover = false; gone = false;
    boardSig = ""; boardAt = 0;
  }

  return {
    mode: "online",
    on: ev.on,
    ready, createRoom, joinRoom, resume, setSeat, setOptions, start, act, leave, close, sweep, reclaim, watchOpen,
    /** Host: answer a seat request (see the "seatRequest" event / snap.seatRequests). */
    allowSeat: (uid) => answerSeat(uid, true),
    denySeat: (uid) => answerSeat(uid, false),
    /** true = no computer takes an away player's seat in this room (a rated game); off again in the next room. */
    noTakeover(on = true) { noTakeover = !!on; },
    view: snapshot,
    get uid() { return me; },
    get code() { return code; },
    /** tests only */
    _detach: detach,
  };
}

// ======================================================================
// "FIND PLAYERS" — a drop-in button + list for a game's online screen (2026-12-16)
// ======================================================================
/**
 * Adds a "Find players" button to the game's own online screen and keeps it there
 * across re-renders. Tapping it lists this game's waiting rooms, live; one tap on a
 * room types its code into the game's code box and presses the game's own Join, so
 * the game's normal join / lobby / start / reconnect all stay the same. With no
 * rooms waiting it offers "Make a room and wait" (presses the game's own Create).
 *
 *   findPlayers({ online: () => getOnline(), code: "#oCode", join: "#oJoin", create: "#oCreate" })
 *
 * online: the createOnline() object, or a function returning it (or a promise of it).
 * code / join / create: selectors (or functions returning the element) of the game's
 *   code box, Join button and Create button. after: where the button goes (default:
 *   right after the Create button). onJoin(code) / onCreate(): use instead of pressing
 *   the game's buttons. label: button text. Returns a stop function.
 * Also turns the code box into a number keypad (codes are 2-digit numbers now).
 */
export function findPlayers({ online, code, join, create, after, onJoin, onCreate, label = "Find players", root } = {}) {
  const doc = globalThis.document;
  if (!doc) return () => {};
  const pick = (s) => (typeof s === "function" ? s() : s && typeof s === "object" ? s : s ? doc.querySelector(s) : null);
  const getRoom = async () => (typeof online === "function" ? await online() : online);
  const MARK = "data-online-find";

  function ensure() {
    const box = pick(code);
    if (box && box.getAttribute("inputmode") !== "numeric") {
      box.setAttribute("inputmode", "numeric");
      box.setAttribute("autocomplete", "off");
    }
    const anchor = pick(after) || pick(create);
    if (!anchor || !anchor.parentNode) return;
    const nx = anchor.nextElementSibling;
    if (nx && nx.hasAttribute(MARK)) return;
    const b = doc.createElement("button");
    b.type = "button";
    b.setAttribute(MARK, "");
    const like = pick(join) || anchor;
    b.className = like.className;
    b.classList.remove("primary");
    b.textContent = label;
    b.onclick = (e) => { e.preventDefault(); openSheet(); };
    anchor.insertAdjacentElement("afterend", b);
  }

  let sheet = null, stopWatch = null;
  const closeSheet = () => {
    if (stopWatch) { stopWatch(); stopWatch = null; }
    if (sheet) { sheet.remove(); sheet = null; }
    doc.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e) => { if (e.key === "Escape") closeSheet(); };
  const ago = (ms) => {
    const m = Math.floor(Math.max(0, Date.now() - ms) / 60000);
    return m < 1 ? "just now" : m < 60 ? m + " min ago" : Math.floor(m / 60) + " h ago";
  };
  const css = {
    back: "position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));box-sizing:border-box;font:15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
    card: "background:#1a1e2b;color:#e8eaf0;border:1px solid #2a3042;border-radius:14px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.45);width:min(400px,100%);max-height:min(70vh,520px);display:flex;flex-direction:column;gap:10px;box-sizing:border-box",
    btn: (filled) => "font:inherit;font-weight:600;border-radius:10px;padding:10px 14px;cursor:pointer;" +
      (filled ? "background:#6ea8fe;color:#0f1117;border:0" : "background:transparent;color:#e8eaf0;border:1px solid #6ea8fe"),
  };
  function button(text, filled, fn) {
    const b = doc.createElement("button");
    b.type = "button"; b.textContent = text; b.style.cssText = css.btn(filled); b.onclick = fn;
    return b;
  }
  function joinCode(c) {
    closeSheet();
    if (onJoin) { onJoin(c); return; }
    const box = pick(code), jb = pick(join);
    if (box) {
      box.value = c;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (jb) jb.click();
  }
  function makeRoom() {
    closeSheet();
    if (onCreate) { onCreate(); return; }
    const cb = pick(create);
    if (cb) cb.click();
  }

  function openSheet() {
    closeSheet();
    sheet = doc.createElement("div");
    sheet.id = "online-find";
    sheet.style.cssText = css.back;
    sheet.onclick = (e) => { if (e.target === sheet) closeSheet(); };
    const card = doc.createElement("div");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", label);
    card.style.cssText = css.card;
    const head = doc.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px";
    const h = doc.createElement("strong");
    h.textContent = label;
    h.style.cssText = "font-size:17px";
    const x = doc.createElement("button");
    x.type = "button"; x.textContent = "✕"; x.setAttribute("aria-label", "Close");
    x.style.cssText = "font:inherit;font-size:18px;background:transparent;color:#e8eaf0;border:0;padding:4px 8px;cursor:pointer";
    x.onclick = closeSheet;
    head.append(h, x);
    const list = doc.createElement("div");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px;overflow-y:auto;min-height:0";
    const msg = doc.createElement("div");
    msg.textContent = "Looking…";
    msg.style.cssText = "color:#9aa3b5";
    list.append(msg);
    card.append(head, list);
    sheet.append(card);
    doc.body.appendChild(sheet);
    doc.addEventListener("keydown", onKey, true);

    const show = ({ rooms, error }) => {
      if (!sheet) return;
      list.textContent = "";
      if (error) {
        const m = doc.createElement("div"); m.textContent = error; m.style.cssText = "color:#f2a3a3";
        list.append(m);
        return;
      }
      if (!rooms.length) {
        const m = doc.createElement("div"); m.textContent = "No one is waiting right now.";
        const mk = button("Make a room and wait", true, makeRoom);
        list.append(m, mk);
        return;
      }
      for (const r of rooms) {
        const row = doc.createElement("button");
        row.type = "button";
        row.setAttribute("data-room", r.code);
        row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;font:inherit;color:#e8eaf0;background:#232838;border:1px solid #2a3042;border-radius:10px;padding:10px 12px;cursor:pointer";
        const who = doc.createElement("span");
        who.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        const nm = doc.createElement("strong"); nm.textContent = r.name;
        const sub = doc.createElement("span");
        sub.textContent = " · " + (r.seats - r.free) + "/" + r.seats + " seats · " + ago(r.createdAt || r.at);
        sub.style.cssText = "color:#9aa3b5";
        who.append(nm, sub);
        const go = doc.createElement("span");
        go.textContent = "Join";
        go.style.cssText = "flex:none;font-weight:600;color:#0f1117;background:#6ea8fe;border-radius:8px;padding:6px 12px";
        row.append(who, go);
        row.onclick = () => joinCode(r.code);
        list.append(row);
      }
    };
    Promise.resolve(getRoom()).then((o) => {
      if (!sheet) return;
      if (!o || !o.watchOpen) { show({ rooms: [], error: "Online play couldn't load. Check your internet and try again." }); return; }
      stopWatch = o.watchOpen(show);
    }).catch((e) => show({ rooms: [], error: humanError(e) }));
  }

  ensure();
  let queued = false;
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    (globalThis.requestAnimationFrame || setTimeout)(() => { queued = false; ensure(); });
  });
  mo.observe(pick(root) || doc.body, { childList: true, subtree: true });
  return () => { mo.disconnect(); closeSheet(); };
}

// ======================================================================
// "INVITE" — a link that opens the game in this very room (2026-12-30)
// ======================================================================
/** The link for a room: <this game's page>?join=42&t=<createdAt, base 36>. "" until the server has dated the room. */
export function inviteUrl(snap, page = globalThis.location && location.href) {
  if (!snap || !snap.code || !snap.createdAt) return "";
  const u = new URL(page);
  u.hash = ""; u.search = "?join=" + snap.code + "&t=" + snap.createdAt.toString(36);
  return u.href;
}
/** Was this page opened from an invite? { code, made } or null. Takes the two words out of the address, so a reload doesn't ask again. */
export function readInvite() {
  const u = new URL(location.href), code = (u.searchParams.get("join") || "").toUpperCase();
  if (!u.searchParams.has("join")) return null;
  const made = parseInt(u.searchParams.get("t") || "", 36) || 0;
  u.searchParams.delete("join"); u.searchParams.delete("t");
  history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  return /^([1-9][0-9]|[A-Z0-9]{4,8})$/.test(code) && made ? { code, made } : null;
}
/** Tap handler for an Invite button: the phone's share sheet, else copy (the button says "Copied" for a moment). */
export async function shareInvite(snap, title, btn) {
  const url = inviteUrl(snap);
  if (!url) return;
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }   // closed the share sheet
  }
  const was = btn ? btn.textContent : "";
  let ok = true;
  try { await navigator.clipboard.writeText(url); } catch (e) { ok = false; }
  if (!ok) { globalThis.prompt && prompt("Invite link", url); return; }
  if (btn) { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = was; }, 1800); }
}

function tsMillis(t) { return t && t.toMillis ? t.toMillis() : 0; }
/** A 2-digit room code, 10-99, not one already tried this time (null when all are tried). */
function newCode(tried = new Set()) {
  if (tried.size >= 90) return null;
  const r = new Uint32Array(1);
  let c;
  do { globalThis.crypto.getRandomValues(r); c = String(10 + (r[0] % 90)); } while (tried.has(c));
  tried.add(c);
  return c;
}
/** The old 5-character code: only used if 25 two-digit codes in a row are taken. */
function longCode() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(CODE_LEN));
  let s = "";
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return s;
}
function humanError(e) {
  const c = String((e && e.code) || "");
  if (c === "online/unavailable") return NO_NET_MSG;
  // The browser's own words for "couldn't download" (Safari, Chrome, Firefox).
  if (/importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module|^load failed$|^failed to fetch$|networkerror when attempting/i.test(String((e && e.message) || ""))) return NO_NET_MSG;
  if (c.includes("permission-denied")) return "The server said no — you may not be in this room any more.";
  if (c.includes("unavailable") || c.includes("network")) return "Connection problem — check your internet.";
  if (c.includes("resource-exhausted")) return "The free online quota is used up for today. Try again tomorrow, or play the computer.";
  if (c.includes("admin-restricted") || c.includes("operation-not-allowed")) return "Online sign-in isn't switched on for this site yet.";
  return (e && e.message) || "Something went wrong.";
}
