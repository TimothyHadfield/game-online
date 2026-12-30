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
async function table({ seats = ["human", "empty", "computer", "computer"], host = ONLINE, guest = ONLINE } = {}) {
  const clock = makeClock(); clock.install();
  const sdk = makeSdk(clock); sdk.rulesCheckUpdatedAt = true;
  const load = async (f) => (await import(pathToFileURL(f).href + "?" + Math.random())).createOnline;
  const copy = { host: await load(host), guest: await load(guest) };
  const mk = (name) => {
    const createOnline = copy[name];
    const o = createOnline({ game: count, gameId: "count", sdk, appName: name, botDelayMs: 500 });
    const c = { o, snap: null, seen: [], errors: [], said: [] };
    o.on("change", (s) => { c.snap = s; c.said.push(s.status); if (s.pub) c.seen.push(s.pub.total + "@" + (s.toAct || []).join(",")); });
    o.on("error", (m) => c.errors.push(m));
    return c;
  };
  const H = mk("host"), G = mk("guest");
  const drive = async (p, ms = 60000) => { let d = false, v; p.then((x) => { d = true; v = x; }); await clock.run(() => d, ms); return v; };
  const made = await drive(H.o.createRoom({ name: "Hana", seats }));
  await drive(G.o.joinRoom(made.code, "Gus"));
  await clock.run(() => H.snap && H.snap.seats[1].kind === "human", 30000);
  await drive(H.o.start());
  await clock.run(() => G.snap && G.snap.status === "playing" && G.snap.pub, 30000);
  const roomWrites = () => sdk.tag.room ? sdk.tag.room.writes : 0;
  const presWrites = () => sdk.tag.presence ? sdk.tag.presence.writes : 0;
  const act = (c, a) => drive(c.o.act(a));
  const done = async () => { for (const c of [H, G]) await drive(c.o._detach()); clock.uninstall(); };
  return { clock, sdk, H, G, act, drive, roomWrites, presWrites, done, code: made.code };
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

console.log(`\nv2: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
