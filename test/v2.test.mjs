// online.js v2 (2026-10-27): about one room write per turn. Fast checks on the
// billing fake (fakefs.mjs) with a virtual clock — no emulator needed.
//   node v2.test.mjs                      this online.js
//   ONLINE_JS=<old copy> node v2.test.mjs (fail-first: the old version fails the cost checks)
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { makeClock, makeSdk } from "./fakefs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ONLINE = process.env.ONLINE_JS ? path.resolve(process.env.ONLINE_JS) : path.join(here, "../online.js");

// "Count": on your turn add 1 or 2 (up to 3 times), then end. First to 30 wins.
// Secret: how many adds each seat has made in total.
const count = {
  id: "count", minSeats: 2, maxSeats: 6,
  setup(n) { return { n, total: 0, turn: 0, adds: 0, secret: Array(n).fill(0) }; },
  toAct(s) { return s.total >= 30 ? [] : [s.turn]; },
  apply(s, seat, a) {
    if (a.end) { if (!s.adds) throw new Error("add first"); s.turn = (s.turn + 1) % s.n; s.adds = 0; return s; }
    if (s.adds >= 3 || ![1, 2].includes(a.add)) throw new Error("bad add");
    s.total += a.add; s.adds++; s.secret[seat]++;
    return s;
  },
  publicView(s) { return { total: s.total, turn: s.turn, adds: s.adds }; },
  privateView(s, seat) { return { mine: s.secret[seat] }; },
  bot(ctx) { return ctx.pub.adds >= 2 ? { end: true } : { add: 1 }; },
  isOver(s) { return s.total >= 30; },
};

let pass = 0;
const ok = (l) => { pass++; console.log("  PASS  " + l); };
const fails = [];
async function check(label, fn) {
  try { await fn(); ok(label); } catch (e) { fails.push(label); console.log("  FAIL  " + label + "\n          -> " + e.message.split("\n").slice(0, process.env.FULL ? 40 : 1).join("\n")); }
}

// host / guest: another copy of online.js for that player (friends' phones update at different times)
async function table({ seats = ["human", "empty", "computer", "computer"], host = ONLINE, guest = ONLINE, start = true, join = true, game = count } = {}) {
  const clock = makeClock(); clock.install();
  const sdk = makeSdk(clock); sdk.rulesCheckUpdatedAt = true;
  const load = async (f) => (await import(pathToFileURL(f).href + "?" + Math.random())).createOnline;
  const copy = { host: await load(host), guest: await load(guest) };
  // uid: the same player again, in a second object of the same page
  const mk = (name, uid) => {
    const createOnline = copy[name], app = { getApps: () => [], initializeApp: (c, n) => ({ name: n, auth: { currentUser: { uid } } }) };
    const o = createOnline({ game, gameId: "count", sdk: uid ? Object.assign({}, sdk, { app }) : sdk, appName: name, botDelayMs: 500 });
    const c = { o, snap: null, seen: [], errors: [], said: [] };
    o.on("change", (s) => { c.snap = s; c.said.push(s.status); if (s.pub) c.seen.push(s.pub.total + "@" + (s.toAct || []).join(",")); });
    o.on("error", (m) => c.errors.push(m));
    return c;
  };
  const H = mk("host"), G = mk("guest");
  const drive = async (p, ms = 60000) => { let d = false, v; p.then((x) => { d = true; v = x; }); await clock.run(() => d, ms); return v; };
  const made = await drive(H.o.createRoom({ name: "Hana", seats }));
  if (join) {
    await drive(G.o.joinRoom(made.code, "Gus"));
    await clock.run(() => H.snap && H.snap.seats[1].kind === "human", 30000);
  }
  if (join && start) {
    await drive(H.o.start());
    await clock.run(() => G.snap && G.snap.status === "playing" && G.snap.pub, 30000);
  }
  const roomWrites = () => sdk.tag.room ? sdk.tag.room.writes : 0;
  const presWrites = () => sdk.tag.presence ? sdk.tag.presence.writes : 0;
  const act = (c, a) => drive(c.o.act(a));
  const done = async () => { for (const c of [H, G]) await drive(c.o._detach()); clock.uninstall(); };
  return { clock, sdk, H, G, act, drive, roomWrites, presWrites, done, again: mk, code: made.code };
}

console.log("v2: about one room write per turn");

await check("a full round (host turn, friend's 3-move turn, 2 computers) writes the room at most twice", async () => {
  const T = await table();
  const { H, G, act, clock } = T;
  const w0 = T.roomWrites();
  await act(H, { add: 1 }); await clock.run(() => false, 3000);
  await act(H, { add: 2 }); await clock.run(() => false, 3000);
  await act(H, { end: true });
  await T.clock.run(() => G.snap.myTurn, 10000);
  await act(G, { add: 2 }); await clock.run(() => false, 4000);
  await act(G, { add: 1 }); await clock.run(() => false, 4000);
  await act(G, { end: true });
  await T.clock.run(() => H.snap.myTurn, 30000);
  const n = T.roomWrites() - w0;
  await T.done();
  assert.ok(n <= 2, `room written ${n} times for one round`);
});

await check("the friend sees each of their own moves at once (answered in their private doc)", async () => {
  const T = await table();
  const { H, G, act, clock } = T;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 10000);
  const t = G.snap.pub.total;
  await act(G, { add: 2 });
  await clock.run(() => G.snap.pub.total === t + 2, 1000);
  assert.equal(G.snap.pub.total, t + 2, "friend's add not shown within 1 s");
  assert.equal(G.snap.myTurn, true, "still the friend's turn");
  await T.done();
});

await check("the friend watches the computers' moves one by one (replayed frames), then gets the turn", async () => {
  const T = await table({ seats: ["human", "computer", "computer", "empty"] });
  const { H, G, act, clock } = T;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 30000);
  const seenBots = new Set(G.seen.filter((x) => /@[12]$/.test(x)));
  await T.done();
  assert.ok(seenBots.size >= 4, "friend saw only " + seenBots.size + " computer steps: " + [...seenBots].join(" "));
});

await check("while only the friend is thinking (3 min), the host beats at most 4 times", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, act, clock } = T;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 10000);
  const p0 = T.presWrites();
  await clock.run(() => false, 180000);
  const n = T.presWrites() - p0;   // host + friend beats
  await T.done();
  assert.ok(n <= 7, `${n} heartbeat writes in 3 min (host + friend)`);
});

await check("host vanishes during the friend's turn → no takeover while he thinks; his move then goes through after a takeover", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, act, clock } = T;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 10000);
  await T.drive(H.o._detach());          // host's phone dies
  await clock.run(() => G.snap.isHost, 90000);
  const t = G.snap.pub.total;
  await act(G, { add: 2 });
  await clock.run(() => G.snap.isHost && G.snap.pub.total === t + 2, 120000);
  const ok2 = G.snap.isHost && G.snap.pub.total === t + 2;
  await T.done();
  assert.ok(ok2, "friend's move after the host vanished never went through (isHost " + G.snap.isHost + ", total " + G.snap.pub.total + ")");
});

await check("a screen that edits snap.pub cannot change the host's real game", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, act } = T;
  await act(H, { add: 1 });
  H.snap.pub.total = 999;
  const v = H.o.view();
  await T.done();
  assert.equal(v.pub.total, 1);
});

// A friend's move costs 2 writes (the move + the answer); a host turn about 2 (room + full state).
await check("a 2-player game of 3-move turns costs under 6.5 writes per turn (was ~10.6)", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, act, clock, sdk } = T;
  const w0 = sdk.totals().writes;
  let turns = 0;
  for (let i = 0; i < 200 && !(H.snap.status === "finished" && G.snap.status === "finished"); i++) {
    for (const c of [H, G]) {
      if (c.snap.myTurn) { await act(c, c.snap.pub.adds >= 2 ? { end: true } : { add: 2 }); if (c.snap.pub.adds === 0) turns++; await clock.run(() => false, 3000); }
    }
    await clock.run(() => false, 1000);
  }
  const w = sdk.totals().writes - w0;
  await T.done();
  assert.ok(turns > 3, "game didn't run");
  assert.ok(w / turns < 6.5, `${w} writes for ${turns} turns`);
});

// ---- 2026-12-30: one name per game (codes repeat), invite links, no computer in a rated game
const always42 = async (fn) => {
  const real = crypto.getRandomValues; crypto.getRandomValues = (a) => { a.fill(32); return a; };
  try { return await fn(); } finally { crypto.getRandomValues = real; }
};
await check("two rooms in a row on code 42: both players see the same matchId, and the second room has a new one", () => always42(async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, drive, clock } = T;
  const a = [H.snap.matchId, G.snap.matchId, H.snap.code];
  await drive(H.o.close()); await clock.run(() => false, 5000);
  const two = await drive(H.o.createRoom({ name: "Hana", seats: ["human", "empty"] }));
  await clock.run(() => H.snap.matchId && H.snap.status === "lobby", 5000);
  const b = [H.snap.matchId, two.code];
  await T.done();
  assert.equal(a[2], "42"); assert.equal(b[1], "42");
  assert.match(String(a[0]), /^count_42_\d{13}$/); assert.equal(a[0], a[1]);
  assert.match(String(b[0]), /^count_42_\d{13}$/); assert.notEqual(a[0], b[0]);
}));
await check("an invite link to a code that now belongs to another room is refused; the right one gets in", () => always42(async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, drive, clock } = T;
  const old = H.snap.createdAt;
  await drive(H.o.close()); await clock.run(() => false, 5000);
  await drive(H.o.createRoom({ name: "Hana", seats: ["human", "empty"] }));
  await clock.run(() => H.snap.status === "lobby", 5000);
  const now2 = H.snap.createdAt;
  const no = await drive(G.o.joinRoom("42", "Gus", { made: old }));
  const seats1 = H.snap.seats[1].kind;
  const yes = await drive(G.o.joinRoom("42", "Gus", { made: now2 }));
  await T.done();
  assert.ok(old && now2 && old !== now2);
  assert.deepEqual([no.ok, no.message, seats1], [false, "That invite is for an old room.", "empty"]);
  assert.equal(yes.ok, true);
}));
await check("noTakeover(): an away player's seat never goes to a computer in this room; the next room is normal again", async () => {
  for (const rated of [true, false]) {
    const T = await table({ seats: ["human", "empty"] });
    const { H, G, act, clock, drive } = T;
    if (rated) H.o.noTakeover();
    await act(H, { add: 1 }); await act(H, { end: true });
    await clock.run(() => G.snap.myTurn, 10000);
    await drive(G.o._detach());
    await clock.run(() => H.snap.seats[1].kind === "computer", 400000);
    const kind = H.snap.seats[1].kind;
    await T.done();
    assert.equal(kind, rated ? "human" : "computer");
  }
});

await check("a guest who leaves after the end keeps their name and stays a person; in the middle a computer takes the seat", async () => {
  for (const over of [true, false]) {
    const T = await table({ seats: ["human", "empty"] });
    const { H, G, act, clock, drive } = T;
    for (let i = 0; over && i < 200 && H.snap.status !== "finished"; i++) {
      for (const c of [H, G]) if (c.snap.myTurn) await act(c, c.snap.pub.adds >= 2 ? { end: true } : { add: 2 });
      await clock.run(() => false, 1000);
    }
    assert.equal(H.snap.status, over ? "finished" : "playing");
    await drive(G.o.leave());
    await clock.run(() => false, 10000);
    const s = H.snap.seats[1];
    await T.done();
    assert.deepEqual([s.name, s.kind, s.online], over ? ["Gus", "human", false] : ["Gus (computer)", "computer", true]);
  }
});

// ---- 2026-12-30: the host leaves (after the end: the result stays; in the middle: no error, nothing left behind).
// OLD_JS=<older online.js> also plays old and new copies together.
const playOut = async ({ H, G, act, clock }) => {
  for (let i = 0; i < 200 && !(H.snap.status === "finished" && G.snap.status === "finished"); i++) {
    for (const c of [H, G]) if (c.snap.myTurn) await act(c, c.snap.pub.adds >= 2 ? { end: true } : { add: 2 });
    await clock.run(() => false, 1000);
  }
  assert.deepEqual([H.snap.status, G.snap.status], ["finished", "finished"]);
};
const mixes = [["", {}]];
if (process.env.OLD_JS) { const o = path.resolve(process.env.OLD_JS); mixes.push([" (old host, new guest)", { host: o }], [" (new host, old guest)", { guest: o }]); }
for (const [tag, who] of mixes) {
  await check("the host leaves after the end: the other player's result stays as it was" + tag, async () => {
    const T = await table({ seats: ["human", "empty"], ...who });
    const { H, G, drive, clock, sdk } = T;
    await playOut(T);
    const was = { pub: G.snap.pub, mine: G.snap.mine, id: G.snap.matchId }, n = G.said.length;
    assert.ok(was.mine && was.pub.total >= 30);
    await drive(H.o.leave());
    await clock.run(() => false, 150000);          // long enough for "the host is away"
    const s = G.snap, said = [...new Set(G.said.slice(n))], errs = H.errors.concat(G.errors);
    const bye = await drive(G.o.leave());
    const left = [...sdk.store.keys()].filter((p) => p.includes("/rooms/"));
    await T.done();
    assert.deepEqual([s.status, s.seats && s.seats.map((x) => x.name + "/" + x.kind + "/" + x.online), s.mySeat, s.hostAway], ["finished", ["Hana/human/false", "Gus/human/true"], 1, false]);
    assert.deepEqual({ pub: s.pub, mine: s.mine, id: s.matchId }, was);
    assert.deepEqual(said.filter((x) => x !== "finished"), []);
    assert.deepEqual([errs, bye.ok, G.errors], [[], true, []]);
    assert.deepEqual(left, [], "documents left behind");
  });
  await check("the host leaves in the middle: no error, no 'present' note left, the friend plays on" + tag, async () => {
    const T = await table({ seats: ["human", "empty"], ...who });
    const { H, G, act, drive, clock, sdk } = T;
    await act(H, { add: 1 });
    const uid = H.o.uid, note = () => [...sdk.store.keys()].some((p) => p.endsWith("/presence/" + uid));
    assert.ok(note());
    const n = H.said.length, bye = await drive(H.o.leave());
    await clock.run(() => G.snap.isHost, 20000);
    await clock.run(() => G.snap.myTurn, 20000);   // the computer in Hana's seat ends her turn
    const t = G.snap.pub.total; await act(G, { add: 2 });
    const g = [G.snap.seats[0].name, G.snap.isHost, G.snap.pub.total === t + 2], h = [bye.ok, H.errors, note(), H.said.slice(n).includes("left")];
    await T.done();
    assert.deepEqual(g, ["Hana (computer)", true, true]);
    if (who.host) return;                          // the old host's own faults
    assert.deepEqual(h, [true, [], false, false]);
  });
}
await check("a room closed in the lobby still says so; two taps on Leave are one", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, drive, clock } = T;
  await drive(H.o.close()); await clock.run(() => false, 5000);
  assert.equal(G.snap.status, "closed");          // closed in the middle of a game: the friend is told
  const T2 = (await T.done(), await table({ seats: ["human", "empty"] }));
  const both = await T2.drive(Promise.all([T2.H.o.leave(), T2.H.o.leave()]));
  const e = T2.H.errors.slice(); await T2.done();
  assert.deepEqual([both.map((x) => x.ok), e], [[true, true], []]);
});

// ---- 2026-12-30: the host's saves are refused (the free daily limit is used up): said once per outage
const QUOTA = /free online quota is used up/;
const refuseHost = (T, code = "resource-exhausted", kinds = ["room", "hands", "host"]) => {
  const uid = T.H.o.uid; let n = 0;
  T.sdk.refuse = (u, ops) => (u === uid && ops.some((o) => kinds.includes(o.kind)) ? (n++, code) : null);
  return () => n;
};
await check("saves refused: one error for the whole outage, cleared by the first save that works; the next outage is said again", async () => {
  const T = await table({ seats: ["human", "empty", "computer", "computer"] });
  const { H, G, act, clock, sdk } = T;
  const out = [];
  for (let k = 0; k < 2; k++) {
    await clock.run(() => H.snap.myTurn, 60000);
    const tries = refuseHost(T), e0 = H.errors.length;
    await act(H, { add: 1 }); await act(H, { end: true });
    await clock.run(() => false, 22000);
    const down = [H.errors.slice(e0), tries(), H.snap.problem];
    sdk.refuse = null;
    await clock.run(() => !H.snap.problem, 10000);
    await clock.run(() => G.snap.myTurn, 10000);
    out.push([...down, H.snap.problem, H.errors.length - e0, G.snap.myTurn]);
    await act(G, { add: 1 }); await act(G, { end: true });
  }
  const g = G.errors.slice();
  await T.done();
  for (const [errs, tries, during, after, total, friend] of out) {
    assert.ok(tries >= 4, "only " + tries + " tries");
    assert.match(String(during), QUOTA); assert.equal(after, null);
    assert.equal(errs.length, 1, `${errs.length} errors in ${tries} tries`); assert.match(errs[0], QUOTA);
    assert.deepEqual([total, friend], [1, true]);
  }
  assert.deepEqual(g, [], "the friend's phone has nothing to say");
});
await check("the answer to a friend's move refused (one private doc): said once too", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, act, clock, sdk } = T;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 10000);
  const tries = refuseHost(T);
  await act(G, { add: 2 });
  await clock.run(() => false, 17000);
  const errs = H.errors.slice(), n = tries();
  sdk.refuse = null;
  await clock.run(() => !H.snap.problem, 10000);
  const end = [H.snap.problem, H.errors.length];
  await T.done();
  assert.ok(n >= 3); assert.equal(errs.length, 1, errs.length + " errors"); assert.match(errs[0], QUOTA);
  assert.deepEqual(end, [null, 1]);
});
await check("a Start that is refused says so each time it's pressed, and never retries by itself", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, drive, clock } = T;
  await drive(H.o.close()); await clock.run(() => false, 2000);
  await drive(H.o.createRoom({ name: "Hana", seats: ["human", "computer"] }));
  await clock.run(() => H.snap.status === "lobby", 5000);
  const e0 = H.errors.length, tries = refuseHost(T, "resource-exhausted", ["host"]), said = [];
  for (let k = 0; k < 2; k++) {
    const r = await drive(H.o.start()); await clock.run(() => false, 12000);
    said.push([r.ok, /^The game didn't start: The free online quota/.test(r.message), H.errors.length - e0, tries(), H.snap.status]);
  }
  await T.done();
  assert.deepEqual(said, [[false, true, 1, 1, "lobby"], [false, true, 2, 2, "lobby"]]);
});
await check("a phone that lost the hosting while it slept: its refused save is not an outage, so no message", async () => {
  const T = await table({ seats: ["human", "empty"] });
  const { H, G, clock, sdk } = T;
  await T.act(H, { add: 1 });
  const p = [...sdk.store.keys()].find((k) => /\/rooms\/[^/]+$/.test(k)), room = sdk.store.get(p);
  sdk.store.set(p, Object.assign({}, room, { hostUid: G.o.uid }));   // the takeover it hasn't heard of yet
  await T.act(H, { end: true });
  await clock.run(() => false, 1000);
  const errs = H.errors.slice(), refused = !!H.snap.problem;
  await T.done();
  assert.equal(refused, true, "the save wasn't refused: the check proves nothing");
  assert.deepEqual(errs, []);
});

// ---- 2026-12-30: a seat change inside a refused save goes with the next save that works
// rollback: after a refused write the real library puts the server's copy back on the host's screen.
const serverRoom = (T) => T.sdk.store.get([...T.sdk.store.keys()].find((k) => /\/rooms\/[^/]+$/.test(k)));
const roomPath = (T) => [...T.sdk.store.keys()].find((k) => /\/rooms\/[^/]+$/.test(k));
const seatOf = (T, i = 1) => { const s = serverRoom(T).seats[i]; return s.kind + "/" + s.name; };
// It's Gus's turn and his phone is gone; the host's saves are refused from before his seat goes to a computer
async function awayInOutage({ seats, rollback, kinds } = {}) {
  const T = await table({ seats: seats || ["human", "empty"] }), { H, G, act, clock, drive, sdk } = T;
  sdk.rollback = !!rollback;
  await act(H, { add: 1 }); await act(H, { end: true });
  await clock.run(() => G.snap.myTurn, 10000);
  await clock.run(() => false, 3000);
  await drive(G.o._detach());
  T.tries = refuseHost(T, "permission-denied", kinds);
  await clock.run(() => T.tries() > 0, 400000);
  await clock.run(() => false, 12000);
  assert.ok(T.tries() >= 2, "no outage"); assert.equal(seatOf(T), "human/Gus");
  return T;
}
for (const rollback of [false, true]) {
  await check("a computer takes an away player's seat during an outage: saved as soon as saves work again" + (rollback ? " (server copy put back meanwhile)" : ""), async () => {
    const T = await awayInOutage({ rollback }), { H, clock, sdk } = T;
    const n = T.tries(); await clock.run(() => T.tries() > n, 10000);   // just after a retry: the longest wait for the next one
    sdk.refuse = null; const t0 = clock.now;
    await clock.run(() => seatOf(T) === "computer/Gus (computer)", 400000);
    const took = Math.round((clock.now - t0) / 1000), first = seatOf(T);
    await clock.run(() => H.snap.myTurn, 20000);
    const end = [seatOf(T), H.snap.myTurn, H.snap.problem, H.errors.length];
    await T.done();
    console.log("        the seat reached the server " + took + " s after saves worked again");
    assert.equal(first, "computer/Gus (computer)"); assert.ok(took <= 6, took + " s");
    assert.deepEqual(end, ["computer/Gus (computer)", true, null, 1]);
  });
}
await check("a player who leaves for good during an outage is out of the room once saves work", async () => {
  for (const rollback of [false, true]) {
    const T = await table({ seats: ["human", "empty"] }), { H, G, act, clock, drive, sdk } = T;
    sdk.rollback = rollback;
    await act(H, { add: 1 });
    const uid = G.o.uid, tries = refuseHost(T, "permission-denied");
    await drive(G.o.leave());
    await clock.run(() => tries() > 1, 60000);
    sdk.refuse = null; await clock.run(() => false, 7000);
    const r = serverRoom(T), got = [seatOf(T), r.seatUids[1], r.uids.includes(uid)];
    await T.done();
    assert.deepEqual(got, ["computer/Gus (computer)", "", false]);
  }
});
await check("the player comes back during the outage: the seat stays theirs, and no computer shows up in it", async () => {
  for (const rollback of [false, true]) {
    const T = await awayInOutage({ rollback }), { H, G, clock, drive, sdk } = T;
    const back = await drive(G.o.joinRoom(T.code, "Gus"));
    assert.equal(back.ok, true);
    await clock.run(() => false, 30000);                    // longer than "just came back"
    sdk.refuse = null;
    const seen = new Set(), stop = G.o.on("change", (s) => { if (s.seats) seen.add(s.seats[1].kind); });
    await clock.run(() => !H.snap.problem, 10000); await clock.run(() => false, 5000);
    const got = [seatOf(T), H.snap.seats[1].kind, serverRoom(T).seatUids[1] === G.o.uid];
    if (H.snap.myTurn) { await T.act(H, { add: 1 }); await T.act(H, { end: true }); }   // the computer had played his turn
    await clock.run(() => G.snap.myTurn, 20000);
    const turn = G.snap.myTurn; stop(); await T.done();
    assert.deepEqual([got, [...seen], turn], [["human/Gus", "human", true], ["human"], true]);
  }
});
await check("another device hosts after the outage began: the old host's kept seat change is dropped for good", async () => {
  for (const rollback of [false, true]) {
    const T = await awayInOutage({ rollback }), { H, G, clock, sdk } = T;
    const p = roomPath(T), put = (hostUid) => { sdk.store.set(p, Object.assign({}, sdk.store.get(p), { hostUid })); sdk.notify([p]); };
    put(G.o.uid); await clock.run(() => false, 1000);
    const lost = H.snap.isHost, t = H.snap.seats[1].kind;
    sdk.refuse = null; await clock.run(() => false, 12000);
    const kept1 = seatOf(T);
    put(H.o.uid);                                           // and later the hosting comes back
    await clock.run(() => false, 15000);
    const got = [lost, t, kept1, H.snap.isHost, seatOf(T)];
    await T.done();
    assert.deepEqual(got, [false, "human", "human/Gus", true, "human/Gus"]);
  }
});
await check("the host's own later seat change gets through first: the kept one doesn't undo it", async () => {
  for (const rollback of [false, true]) {
    const T = await awayInOutage({ seats: ["human", "empty", "computer", "computer"], rollback, kinds: ["host"] }), { H, clock, drive, sdk } = T;
    const r = await drive(H.o.setSeat(2, "open"));          // one write to the room only: this one works
    assert.equal(r.ok, true);
    const mid = [seatOf(T), serverRoom(T).seats[2].open];
    await clock.run(() => false, 7000);
    sdk.refuse = null; await clock.run(() => !H.snap.problem, 10000); await clock.run(() => false, 3000);
    const end = [seatOf(T), serverRoom(T).seats[2].open];
    await T.done();
    assert.deepEqual([mid, end], [["computer/Gus (computer)", true], ["computer/Gus (computer)", true]]);
  }
});
await check("the room is closed during the outage: the next room on the same code starts clean", () => always42(async () => {
  const T = await awayInOutage({ rollback: true }), { H, G, clock, drive, sdk } = T;
  sdk.refuse = null;
  await drive(H.o.close());
  await drive(H.o.createRoom({ name: "Hana", seats: ["human", "empty"] }));
  await drive(G.o.joinRoom("42", "Gus")); await clock.run(() => H.snap.seats[1].kind === "human", 10000);
  await drive(H.o.start()); await clock.run(() => false, 12000);
  const got = [seatOf(T), H.snap.seats[1].kind, H.snap.status];
  await T.done();
  assert.deepEqual(got, ["human/Gus", "human", "playing"]);
}));

// ---- 2026-12-30: a save that gets NO answer (the real library keeps a write to itself when the daily limit is used up
// or the connection is dead: see quota-pending.mjs). Nothing is refused here: commit() just stays pending.
const NOANSWER = /^Connection problem . check your internet\.$/;
const SAVES = ["room", "hands", "host"];
// Everybody's writes wait (as with a used-up limit; with only the host cut off, the friend would take over), or just
// the host's of some kinds. Returns the host's own saves.
const hangHost = (T, kinds = null) => {
  const uid = T.H.o.uid, sent = [];
  T.sdk.hang = (u, ops) => { if (u !== uid) return !kinds; if (kinds && !ops.some((o) => kinds.includes(o.kind))) return false; if (ops.some((o) => SAVES.includes(o.kind))) sent.push(ops.map((o) => o.kind).join()); return true; };
  return sent;
};
// the host ends the turn while nothing is answered (the move itself is not awaited: it waits for the save)
const stuck = async (T) => { const { H, act, clock } = T; await clock.run(() => H.snap.myTurn, 60000); await act(H, { add: 1 }); const sent = hangHost(T); H.o.act({ end: true }); await clock.wait(100); return sent; };
await check("a save without an answer: said once, after 15 to 20 s, never sent again by us; cleared when it gets through; the next time is said again", async () => {
  const T = await table({ seats: ["human", "empty"] }), { H, G, act, clock, sdk } = T, out = [];
  for (let k = 0; k < 2; k++) {
    await clock.run(() => H.snap.myTurn, 60000); await clock.wait(25000);   // the friend's last moves are saved first
    const e0 = H.errors.length, t0 = clock.now, sent = await stuck(T);
    await clock.wait(13000); const early = [H.errors.length - e0, H.snap.problem];
    await clock.run(() => H.errors.length > e0, 60000); const at = clock.now - t0;
    await clock.wait(60000);   // under 2 min: then a computer takes the "away" friend's seat, which is a new save
    const during = [H.errors.slice(e0), H.snap.problem, sent.length];
    const w0 = T.roomWrites(); sdk.answer();
    await clock.run(() => !H.snap.problem, 5000); await clock.run(() => G.snap.myTurn, 5000);
    out.push({ early, at, during, after: H.snap.problem, turn: G.snap.myTurn, writes: T.roomWrites() - w0, total: H.errors.length - e0 });
    await clock.wait(8000); await act(G, { add: 1 }); await act(G, { end: true });
  }
  const g = G.errors.slice(); await T.done();
  for (const o of out) {
    assert.deepEqual(o.early, [0, null]); assert.ok(o.at >= 15000 && o.at <= 21000, "said after " + o.at + " ms");
    assert.equal(o.during[0].length, 1); assert.match(o.during[0][0], NOANSWER); assert.match(String(o.during[1]), NOANSWER);
    assert.equal(o.during[2], 1, "sent " + o.during[2] + " times: " + "the library has it already");
    assert.deepEqual([o.after, o.turn, o.writes, o.total], [null, true, 1, 1]);
  }
  assert.deepEqual(g, []);
});
await check("a slow connection (each save answered after 12 s) is not a problem", async () => {
  const T = await table({ seats: ["human", "empty"] }), { H, G, clock, sdk } = T, said = [];
  const stop = H.o.on("change", (s) => { if (s.problem) said.push(s.problem); });
  for (let k = 0; k < 3; k++) {
    await stuck(T); await clock.wait(12000); sdk.answer();
    await clock.run(() => G.snap.myTurn, 20000); await T.act(G, { add: 1 }); await T.act(G, { end: true });
  }
  stop(); const e = H.errors.slice(); await T.done();
  assert.deepEqual([said, e], [[], []]);
});
await check("the answer to a friend's move and a seat change also count; an unanswered save that is refused after all is one outage", async () => {
  const T = await table({ seats: ["human", "empty", "computer"] }), { H, G, act, clock, sdk } = T;
  await act(H, { add: 1 }); await act(H, { end: true }); await clock.run(() => G.snap.myTurn, 10000);
  hangHost(T, ["hands"]); await act(G, { add: 2 }); await clock.wait(22000);
  const one = [H.errors.length, NOANSWER.test(H.snap.problem)]; sdk.answer(); await clock.wait(1000); one.push(H.snap.problem);
  hangHost(T, ["room"]); H.o.setSeat(2, "open"); await clock.wait(22000);
  const two = [H.errors.length, NOANSWER.test(H.snap.problem)]; sdk.answer(); await clock.wait(1000); two.push(H.snap.problem);
  hangHost(T, ["host"]); G.o.act({ end: true }); await clock.wait(45000);   // this save may first be held 20 s
  const three = [H.errors.length, NOANSWER.test(H.snap.problem)];
  const tries = refuseHost(T, "permission-denied"); sdk.answer(); await clock.wait(12000);
  three.push(H.errors.length, /server said no/.test(H.snap.problem), tries() >= 2);   // refused: now our own retries do run
  sdk.refuse = null; await clock.wait(6000); three.push(H.snap.problem);
  await T.done();
  assert.deepEqual([one, two, three], [[1, true, null], [2, true, null], [3, true, 3, true, true, null]]);
});
await check("a hidden tab or a phone that slept: nothing said on waking, the save gets a fresh chance first", async () => {
  const doc = globalThis.document, fns = {};
  try {
    for (const how of ["hidden", "slept"]) {
      const T = await table({ seats: ["human", "empty"] }), { H, clock, sdk } = T;
      if (how === "hidden") {   // table() ran without a page: this one appears before the save
        globalThis.document = { visibilityState: "visible", addEventListener: (k, f) => (fns[k] = f), removeEventListener() {} };
      }
      await stuck(T);
      await clock.wait(5000);
      if (how === "hidden") { document.visibilityState = "hidden"; await clock.wait(90000); document.visibilityState = "visible"; }
      else clock.sleep(90000);
      const wake = H.errors.length;
      await clock.wait(9000);
      const soon = [wake, H.errors.length, H.snap.problem];
      await clock.wait(13000);
      const later = H.errors.length;
      sdk.answer(); await clock.wait(1000);
      if (how === "hidden") globalThis.document = doc;
      await T.done();
      assert.deepEqual([how, soon, later], [how, [0, 0, null], 1]);
    }
  } finally { globalThis.document = doc; }
});
await check("leaving, closing the room or another host: nothing is said later about the old save", async () => {
  for (const how of ["leave", "close", "host", "vanish"]) {
    const T = await table({ seats: ["human", "empty"] }), { H, G, clock, sdk } = T;
    await stuck(T); await clock.wait(5000);
    const e0 = H.errors.length;
    if (how === "leave") H.o.leave(); if (how === "close") H.o.close(); if (how === "vanish") H.o._detach();
    if (how === "host") { const p = roomPath(T); sdk.store.set(p, Object.assign({}, sdk.store.get(p), { hostUid: G.o.uid })); sdk.notify([p]); }
    await clock.wait(60000);
    // (a close that hangs can show the older "didn't load" message: not about the save, and there before this change)
    const got = [H.errors.length - e0, NOANSWER.test((H.snap && H.snap.problem) || "")];
    sdk.answer(); await clock.wait(3000); await T.done();
    assert.deepEqual([how, got], [how, [0, false]]);
  }
});
await check("the message is up when another device becomes the host: it goes away", async () => {
  const T = await table({ seats: ["human", "empty"] }), { H, G, clock, sdk } = T;
  await stuck(T); await clock.run(() => H.snap.problem, 30000); const up = !!H.snap.problem;
  const p = roomPath(T); sdk.store.set(p, Object.assign({}, sdk.store.get(p), { hostUid: G.o.uid })); sdk.notify([p]);
  await clock.wait(2000); const after = [H.snap.isHost, H.snap.problem];
  sdk.answer(); await clock.wait(1000); await T.done();
  assert.deepEqual([up, after], [true, [false, null]]);
});

// ---- 2026-12-31 (code review): leaving with no answer, a goodbye after coming back, resume offline, a join whose save
// is refused, a closed room's code used again
const LEFT = /computer/;
const others = (T) => [...T.sdk.store.keys()].filter((p) => p.includes("/rooms/"));
const byeCases = [["guest", "playing"], ["guest", "lobby"], ["guest", "finished"], ["host", "playing"], ["host", "lobby"], ["host", "finished"]];
for (const how of ["no answer at all", "the limit is used up"]) {
  await check("Leave is done in about 3 s with " + how + " (guest and host; lobby, game, result)", async () => {
    const got = [];
    for (const [who, stage] of byeCases) {
      const T = await table({ seats: ["human", "empty"], start: stage !== "lobby" }), { H, G, clock, sdk } = T, c = who === "host" ? H : G;
      if (stage === "finished") await playOut(T);
      if (stage === "playing") await T.act(H, { add: 1 });
      sdk.hang = () => (how === "no answer at all" ? "dead" : true);
      const e0 = c.errors.length, t0 = clock.now, r = await T.drive(c.o.leave(), 60000), ms = clock.now - t0;
      got.push([who, stage, r ? r.ok : "never", r ? ms <= 3500 : ms, c.errors.length - e0, c.o.code]);
      sdk.answer(); await T.done();
    }
    assert.deepEqual(got, byeCases.map(([w, s]) => [w, s, true, true, 0, null]));
  });
}
for (const [tag, mix] of mixes) await check("a goodbye that got no answer is said later by itself, once the server answers again" + tag, async () => {
  for (const who of ["guest", "host"]) {
    if (mix[who]) continue;                       // the one who leaves has this copy, the one who stays the older
    const T = await table({ seats: ["human", "empty"], ...mix }), { H, G, clock, sdk } = T;
    await T.act(H, { add: 1 });
    sdk.hang = () => true;
    const r = await T.drive((who === "host" ? H : G).o.leave(), 60000);
    await clock.wait(25000); sdk.answer(); await clock.wait(20000);
    const s = (who === "host" ? G : H).snap, seat = s.seats[who === "host" ? 0 : 1];
    const errs = H.errors.length + G.errors.length; await T.done();
    assert.deepEqual([who, r && r.ok, seat.kind, s.isHost, errs], [who, true, "computer", true, 0]);
  }
});
await check("leaving with no answer, then back in the same room: the goodbye never puts them out again", async () => {
  for (const who of ["guest", "host"]) for (const stage of ["lobby", "playing"]) for (const back of [0, 12000]) {
    const T = await table({ seats: ["human", "empty"], start: stage === "playing" }), { H, G, clock, sdk } = T, c = who === "host" ? H : G;
    if (stage === "playing") await T.act(H, { add: 1 });
    sdk.hang = () => true;
    const bye = await T.drive(c.o.leave(), 60000);
    await clock.wait(back);
    const r = await T.drive(c.o.joinRoom(T.code, who === "host" ? "Hana" : "Gus"), 30000), n = c.said.length;
    await clock.wait(4000); sdk.answer(); await clock.wait(60000);
    const s = c.snap, name = [who, stage, back].join(), seat = s.mySeat;
    const got = [bye && bye.ok, r && r.ok, seat, s.seats && s.seats[seat] && s.seats[seat].kind, c.said.slice(n).includes("left"), H.snap.isHost, H.snap.seats.length];
    if (stage === "playing" && H.snap.myTurn) { await T.act(H, H.snap.pub.adds ? { end: true } : { add: 1 }); }
    await T.done();
    assert.deepEqual([name, ...got], [name, true, true, who === "host" ? 0 : 1, "human", false, true, 2]);
  }
});
await check("leaving with no answer, then a new room at once: the old goodbye doesn't touch the new room", async () => {
  for (const who of ["guest", "host"]) for (const stage of ["lobby", "playing"]) {
    const T = await table({ seats: ["human", "empty"], start: stage === "playing" }), { H, G, clock, sdk } = T, c = who === "host" ? H : G;
    if (stage === "playing") await T.act(H, { add: 1 });
    sdk.hang = () => true;
    const bye = await T.drive(c.o.leave(), 60000);
    let two = null; c.o.createRoom({ name: "Zed", seats: ["human", "computer"] }).then((r) => { two = r; });
    await clock.wait(8000); sdk.answer(); await clock.wait(5000);
    const n = c.said.length, e = c.errors.length, r = await T.drive(c.o.start()); await clock.wait(60000);
    const beat = sdk.store.get("games/count/rooms/" + two.code + "/presence/" + c.o.uid), oldRoom = sdk.store.get("games/count/rooms/" + T.code);
    const got = [bye && bye.ok, r.ok, c.o.code === two.code, c.snap.isHost, c.snap.status, c.said.slice(n).some((x) => x !== "playing" && x !== "lobby"), c.errors.length - e, clock.now - beat.at.ms <= 20000,
      oldRoom ? oldRoom.uids.includes(c.o.uid) : false];
    await T.done();
    assert.deepEqual([who, stage, ...got], [who, stage, true, true, true, true, "playing", false, 0, true, false]);
  }
});
await check("the goodbye arrived while the host was away; the player came back first: still in the seat", async () => {
  const T = await table({ seats: ["human", "empty"] }), { H, G, clock, drive } = T;
  await T.act(H, { add: 1 });
  await drive(H.o._detach());
  const bye = await drive(G.o.leave());
  const note = others(T).some((p) => p.includes("/joins/"));
  const r = await drive(G.o.joinRoom(T.code, "Gus")), n = G.said.length;
  await drive(H.o.joinRoom(T.code, "Hana")); await clock.wait(15000);
  const got = [note, bye.ok, r.ok, seatOf(T), G.said.slice(n).includes("left"), G.snap.mySeat]; await T.done();
  assert.deepEqual(got, [true, true, true, "human/Gus", false, 1]);
});
await check("the same, with a reload in between (the page no longer knows it said goodbye)", async () => {
  const T = await table({ seats: ["human", "empty"] }), { H, G, clock, drive, sdk } = T, uid = G.o.uid;
  await T.act(H, { add: 1 });
  await drive(H.o._detach()); await drive(G.o.leave());
  const again = Object.assign({}, sdk, { app: { getApps: () => [], initializeApp: (c, name) => ({ name, auth: { currentUser: { uid } } }) } });
  const R = (await import(pathToFileURL(ONLINE).href + "?" + Math.random())).createOnline({ game: count, gameId: "count", sdk: again, appName: "reloaded", botDelayMs: 500 });
  const said = []; R.on("change", (s) => said.push(s.status));
  const r = await drive(R.joinRoom(T.code, "Gus"));
  await drive(H.o.joinRoom(T.code, "Hana")); await clock.wait(15000);
  const got = [r.ok, seatOf(T), said.includes("left")]; await drive(R._detach()); await T.done();
  assert.deepEqual(got, [true, "human/Gus", false]);
});
await check("saves of a room the host left are refused, or answered, much later: nothing of it in the next room", async () => {
  for (const end of ["refused", "saved"]) for (const stage of ["playing", "a join being saved"]) {
    const T = await table({ seats: ["human", "empty"], start: stage === "playing", join: stage === "playing" }), { H, G, clock, sdk } = T;
    if (stage === "playing") await T.act(H, { add: 1 });
    const old = (ops) => ops.some((o) => o.path.includes("/" + T.code + "/") || o.path.endsWith("/" + T.code));
    sdk.hang = (u, ops) => u === H.o.uid && old(ops);
    if (stage !== "playing") { G.o.joinRoom(T.code, "Gus"); await clock.wait(1000); }
    const bye = await T.drive(H.o.leave(), 60000), away = [H.o.view().status, H.o.code];
    const r = await T.drive(H.o.createRoom({ name: "Zed", seats: ["human", "computer"] })); await clock.wait(1000); await T.drive(H.o.start());
    await T.act(H, { add: 1 }); const e = H.errors.length, t = H.snap.pub.total;
    if (end === "refused") sdk.refuse = (u, ops) => (u === H.o.uid && old(ops) ? "resource-exhausted" : null);
    const n = H.said.length; sdk.answer(); await clock.wait(12000);
    const doc = sdk.store.get("games/count/rooms/" + r.code);
    const got = [bye && bye.ok, away, H.errors.length - e, H.snap.problem, H.snap.status, H.o.code === r.code, H.snap.pub.total, H.snap.seats[1].kind, doc.seats.length];
    await T.done();
    assert.deepEqual([end, stage, ...got], [end, stage, true, ["none", null], 0, null, "playing", true, t, "computer", 2]);
  }
});
await check("the host leaves with a join being saved and stays out: nothing comes back when it is answered", async () => {
  const T = await table({ seats: ["human", "empty"], start: false, join: false }), { H, G, clock, sdk } = T;
  sdk.hang = (u) => u === H.o.uid;
  G.o.joinRoom(T.code, "Gus"); await clock.wait(1000);
  const bye = await T.drive(H.o.leave(), 60000), n = H.said.length;
  sdk.answer(); await clock.wait(30000);
  const got = [bye && bye.ok, H.o.view().status, H.o.code, H.said.slice(n), H.errors]; await T.done();
  assert.deepEqual(got, [true, "none", null, [], []]);
});
await check("the host leaves while Start is being saved: the refused Start doesn't bring the room back", async () => {
  const T = await table({ seats: ["human", "empty"], start: false }), { H, clock, sdk } = T;
  sdk.hang = (u) => u === H.o.uid; let started = null;
  H.o.start().then((r) => { started = r; }); await clock.wait(500);
  const bye = await T.drive(H.o.leave(), 60000), n = H.said.length;
  sdk.refuse = (u) => (u === H.o.uid ? "resource-exhausted" : null); sdk.answer(); await clock.wait(30000);
  const got = [bye && bye.ok, started && started.ok, H.o.view().status, H.said.slice(n), H.errors]; await T.done();
  assert.deepEqual(got, [true, false, "none", [], []]);
});
await check("leave, then straight back in while the host is there: whatever the host did, both screens agree", async () => {
  for (const ms of [0, 60, 120, 180, 240, 400]) {
    const T = await table({ seats: ["human", "empty"], start: false }), { H, G, clock, drive } = T;
    await drive(G.o.leave()); await clock.wait(ms);
    const r = await drive(G.o.joinRoom(T.code, "Gus")); await clock.wait(10000);
    const got = [ms, r.ok, seatOf(T), G.snap.mySeat, H.snap.seats[1].name]; await T.done();
    assert.deepEqual(got, [ms, true, "human/Gus", 1, "Gus"]);
  }
});
const withStorage = async (fn) => {
  const ls = {}, had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k) => ls[k] ?? null, setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; } } });
  try { return await fn(ls); } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else delete globalThis.localStorage; }
};
await check("a reload with no internet keeps the room for the next try; a room that is gone, or no longer ours, is forgotten", () => withStorage(async (ls) => {
  const KEY = "online.count";
  const T = await table({ seats: ["human", "empty"] }), { H, G, drive, sdk } = T, real = sdk.firestore.getDoc;
  await drive(G.o._detach());
  G.o.on("change", () => {});
  const offline = async () => { throw Object.assign(new Error("Failed to get document because the client is offline."), { code: "unavailable" }); };
  // the library's functions are copied at sign-in, so the outage goes in one level lower
  const get = sdk.store.get.bind(sdk.store); let down = true;
  sdk.store.get = (p) => { if (down) throw Object.assign(new Error("offline"), { code: "unavailable" }); return get(p); };
  const e0 = G.errors.length, first = await drive(G.o.resume()), kept = !!ls[KEY]; down = false; delete sdk.store.get;
  const second = await drive(G.o.resume()); await T.clock.wait(1000); const seat = G.snap.mySeat;
  await drive(G.o._detach()); await drive(H.o.close()); ls[KEY] = JSON.stringify({ code: T.code });
  const third = await drive(G.o.resume()), gone = !ls[KEY]; await T.done();
  assert.ok(real && offline);
  assert.deepEqual([first, kept, G.errors.length - e0, second, seat, third, gone], [false, true, 0, true, 1, false, true]);
}));
for (const [tag, who] of mixes) {
  await check("a join whose save is refused: seated a few seconds later, one message, no matter how many tries" + tag, async () => {
    for (const tries of [1, 3]) {
      const T = await table({ seats: ["human", "empty"], start: false, join: false, ...(who.host ? {} : who) }), { H, G, clock, sdk } = T; let n = 0;
      const uid = H.o.uid;
      sdk.refuse = (u, ops) => (u === uid && ops.some((o) => o.kind === "room" && o.type === "update") && n < tries ? (n++, "unavailable") : null);
      const t0 = clock.now, r = await T.drive(G.o.joinRoom(T.code, "Gus"), 60000), ms = clock.now - t0;
      const got = [tries, r.ok, n, H.errors.length, seatOf(T)]; await clock.wait(8000); const notes = others(T).filter((p) => p.includes("/joins/")).length;
      await T.done();
      assert.deepEqual([...got, notes], [tries, true, tries, 1, "human/Gus", 0]); assert.ok(ms < 18000, ms + " ms");
    }
  });
}
await check("a closed room's code goes to strangers: the old guest's page hears nothing of them", () => always42(async () => {
  const T = await table({ seats: ["human", "empty"], start: false }), { H, G, clock, drive } = T;
  await drive(H.o.close()); await clock.wait(3000);
  const status = G.snap.status, n = G.said.length;
  const two = await drive(H.o.createRoom({ name: "Zed", seats: ["human", "empty"] })); await clock.wait(5000);
  const got = [status, two.code, G.said.slice(n), G.o.code];
  const again = await drive(G.o.joinRoom("42", "Gus")); await clock.wait(2000); got.push(again.ok, G.snap.mySeat);
  await T.done();
  assert.deepEqual(got, ["closed", "42", [], null, true, 1]);
}));
await check("the room closes, or the player leaves, while a join waits for the host: the join ends, nothing hangs", async () => {
  for (const how of ["closes", "leaves", "ends inside"]) {
    const T = await table({ seats: ["human", "empty"], start: false, join: false }), { H, G, clock, sdk, drive } = T, uid = H.o.uid;
    sdk.refuse = (u, ops) => (u === uid && ops.some((o) => o.kind === "room" && o.type === "update") ? "unavailable" : null);
    let end = null; G.o.joinRoom(T.code, "Gus").then((r) => { end = r; });
    await clock.wait(2000);
    if (how === "closes") await drive(H.o.close()); else if (how === "leaves") await drive(G.o.leave()); else await G.o._detach();
    await clock.wait(25000); const code = G.o.code; await T.done();
    assert.deepEqual([how, end && end.ok, code], [how, false, null]);
  }
});

// ---- skipBot: a step any person may tap on (counting the cards), which a computer must not rush (Cribbage)
const showing = (over = {}) => ({
  id: "count", minSeats: 2, maxSeats: 6,
  setup: (n) => ({ n, step: 0, by: [] }),
  toAct: (s) => (s.step >= 9 ? [] : Array.from({ length: s.n }, (_, i) => i)),
  apply(s, seat) { s.step++; s.by.push(seat); return s; },
  publicView: (s) => ({ step: s.step, by: s.by }), privateView: () => ({}),
  bot: () => ({ next: 1 }), isOver: (s) => s.step >= 9, skipBot: () => true, ...over,
});

await check("skipBot: a computer that took over a seat leaves the step to the person, who can still tap on", async () => {
  const T = await table({ seats: ["human", "empty"], game: showing() }), { H, G, act, clock, drive } = T;
  await act(H, { next: 1 }); await act(G, { next: 1 }); await clock.wait(5000);
  assert.equal(H.snap.pub.step, 2);
  await drive(G.o.leave());
  await clock.run(() => H.snap.seats[1].kind === "computer", 10000);
  await clock.wait(60000);
  const kind = H.snap.seats[1].kind, step = H.snap.pub.step;
  await act(H, { next: 1 }); await clock.wait(5000);
  const after = H.snap.pub.by; await T.done();
  assert.deepEqual([kind, step, after], ["computer", 2, [0, 1, 0]]);
});

await check("skipBot: with no person able to act the computer goes on, so a table never hangs", async () => {
  const T = await table({ seats: ["human", "empty", "computer"], game: showing({ toAct: (s) => (s.step >= 9 ? [] : s.step < 1 ? [0] : [2]) }) }), { H, act, clock } = T;
  await act(H, { next: 1 }); await clock.wait(20000);
  const by = H.snap.pub.by; await T.done();
  assert.deepEqual(by, [0, 2, 2, 2, 2, 2, 2, 2, 2]);
});

await check("skipBot: a game without it, one that answers false, and one that throws all play as before", async () => {
  for (const skipBot of [undefined, () => false, () => { throw new Error("oops"); }]) {
    const T = await table({ seats: ["human", "empty", "computer"], game: showing({ skipBot }) }), { H, clock } = T;
    await clock.wait(20000);
    const by = H.snap.pub.by, errors = H.errors; await T.done();
    assert.deepEqual([by, errors], [Array(9).fill(2), []]);
  }
});

await check("skipBot: asked per seat and per step; the same in a local game", async () => {
  const game = showing({ skipBot: (s, seat) => seat === 1 || s.step >= 2 });
  const T = await table({ seats: ["human", "empty", "computer", "computer"], game: showing({ skipBot: (s, seat) => seat === 2 || s.step >= 2 }) });
  await T.clock.wait(20000);
  const online = T.H.snap.pub.by;
  const L = (await import(pathToFileURL(ONLINE).href + "?" + Math.random())).createLocal({ game, seats: ["human", "computer", "computer"], botDelayMs: 500 });
  L.start(); await T.clock.wait(20000);
  const local = L.state.by; L.close(); await T.done();
  assert.deepEqual([online, local], [[3, 3], [2, 2]]);
});

// ---- the goodbye belongs to the page, not to one createOnline() (critic, 2026-12-31): Bank and Battleship make a new one
await check("leaving with no answer, then back in through a new createOnline(): the old goodbye never puts them out again", async () => {
  for (const wait of [500, 2500, 6000, 9500, 14000]) for (const start of [true, false]) {
    const T = await table({ seats: ["human", "empty"], start }), { H, G, sdk, clock, drive, code } = T, uid = G.o.uid;
    sdk.hang = (u) => u === uid;
    await drive(G.o.leave(), 20000); await clock.wait(wait); sdk.answer();
    const G2 = T.again("guest", uid), r = await drive(G2.o.joinRoom(code, "Gus"));
    const n = G2.said.length; await clock.wait(40000);
    const got = [r.ok, H.snap.seats[1].kind, H.snap.seats[1].name, G2.snap.mySeat, G2.said.slice(n).filter((s) => s === "left" || s === "closed").length];
    await drive(G2.o._detach()); await T.done();
    assert.deepEqual([wait, start, ...got], [wait, start, true, "human", "Gus", 1, 0]);
  }
});

await check("back in through a new createOnline() while the old one is still leaving, by code or by resume(): seated, and the room is remembered", async () => {
  const kept = globalThis.localStorage, mem = new Map();
  globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  try {
    for (const how of ["code", "resume"]) {
      const T = await table({ seats: ["human", "empty"], start: false }), { H, G, sdk, clock, drive, code } = T, uid = G.o.uid;
      sdk.hang = (u) => u === uid;
      G.o.leave(); await clock.wait(500); sdk.answer();
      const G2 = T.again("guest", uid);
      const r = await drive(how === "code" ? G2.o.joinRoom(code, "Gus") : G2.o.resume()); await clock.wait(30000);
      const got = [H.snap.seats[1].kind, G2.snap && G2.snap.mySeat, how === "code" ? JSON.parse(mem.get("online.count") || "null") : null];   // (the host's page shares this storage)
      const left = how === "resume" && r === false;   // the goodbye was first: then the player is out for good, nothing in between
      await drive(G2.o._detach()); await T.done();
      assert.deepEqual([how, ...got], [how, left ? "empty" : "human", left ? null : 1, how === "code" ? { code } : null]);
    }
  } finally { if (kept === undefined) delete globalThis.localStorage; else globalThis.localStorage = kept; }
});

await check("leaving room A with no answer, a visit to room B, back in A: A's goodbye is stopped too", async () => {
  for (const wait of [500, 2200, 4000, 9500]) {
    const T = await table({ seats: ["human", "empty"], start: false }), { H, G, sdk, clock, drive, code } = T, uid = G.o.uid;
    sdk.hang = (u) => u === uid;
    await drive(G.o.leave(), 20000); await clock.wait(wait); sdk.answer();
    await drive(G.o.createRoom({ name: "Gus", seats: ["human", "computer"] })); await clock.wait(300); await drive(G.o.leave());
    const r = await drive(G.o.joinRoom(code, "Gus")); await clock.wait(40000);
    const got = [r.ok, H.snap.seats[1].kind, G.snap.mySeat]; await T.done();
    assert.deepEqual([wait, ...got], [wait, true, "human", 1]);
  }
});

await check("asked to join, left, asked again: the first ask ends at once and without a message, the second gets the seat", async () => {
  for (const wait of [0, 300, 1000, 5000]) {
    const T = await table({ seats: ["human", "empty"], start: false, join: false }), { H, G, clock, drive, code } = T;
    await drive(H.o._detach());                                     // the host is away
    let one = null; G.o.joinRoom(code, "Gus").then((r) => { one = r; }); await clock.wait(4000);
    await drive(G.o.leave()); await clock.wait(wait); const early = one;
    let two = null; G.o.joinRoom(code, "Gus").then((r) => { two = r; }); await clock.wait(8000);
    await drive(H.o.joinRoom(code, "Hana")); await clock.wait(15000);
    const got = [early, two && two.ok, H.snap.seats[1].kind, G.errors]; await T.done();
    assert.deepEqual([wait, ...got], [wait, { ok: false, message: "", left: true }, true, "human", []]);
  }
});

await check("a second tap on Join: both asks get the seat, no message (many games drop the room when a join says no)", async () => {
  for (const wait of [0, 40, 120, 300, 2000]) {
    const T = await table({ seats: ["human", "empty"], start: false, join: false }), { H, G, clock, code } = T;
    const got = []; G.o.joinRoom(code, "Gus").then((r) => got.push(r.ok)); if (wait) await clock.wait(wait);
    G.o.joinRoom(code, "Gus").then((r) => got.push(r.ok)); await clock.wait(25000);
    const end = [got, H.snap.seats[1].kind, G.snap.mySeat, G.errors]; await T.done();
    assert.deepEqual([wait, ...end], [wait, [true, true], "human", 1, []]);
  }
});

await check("left while the ask to join was still on its way: not in the room, and no seat taken", async () => {
  for (const wait of [30, 90, 150, 200]) {
    const T = await table({ seats: ["human", "empty"], start: false, join: false }), { H, G, clock, drive, code } = T;
    let one = null; G.o.joinRoom(code, "Gus").then((r) => { one = r; }); await clock.wait(wait);
    await drive(G.o.leave()); await clock.wait(15000);
    const got = [one && one.ok, G.o.code, H.snap.seats[1].kind, G.errors]; await T.done();
    assert.deepEqual([wait, ...got], [wait, false, null, "empty", []]);
  }
});

console.log(`\nv2: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
