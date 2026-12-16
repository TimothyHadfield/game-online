/* rules.test.js — emulator tests for firestore.rules (run via `npm test`).
 * alice hosts room ABCDE of game "hearts"; bob is seated; carol is a stranger. */
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, addDoc, serverTimestamp, Timestamp, writeBatch, collectionGroup, query, where, limit } = require("firebase/firestore");

let pass = 0, fail = 0;
async function check(label, p) {
  try { await p; console.log("  PASS  " + label); pass++; }
  catch (e) { console.log("  FAIL  " + label + "\n          -> " + String(e.message || e).split("\n")[0]); fail++; }
}
const R = "games/hearts/rooms/ABCDE";
const soon = () => Timestamp.fromMillis(Date.now() + 24 * 3600e3);
const ROOM = () => ({
  gameId: "hearts", hostUid: "alice", uids: ["alice", "bob"],
  seats: [{ kind: "human", name: "Alice", uid: "alice" }, { kind: "human", name: "Bob", uid: "bob" }, { kind: "computer", name: "C", uid: "" }],
  seatUids: ["alice", "bob", ""], status: "playing", options: {}, pubJson: "{}", toAct: [1], v: 3, hv: {},
  createdAt: Timestamp.now(), updatedAt: Timestamp.now(), expireAt: soon(),
});
const move = (by, seat, extra = {}) => Object.assign({ by, seat, a: { card: 5 }, at: serverTimestamp(), expireAt: soon() }, extra);

(async () => {
  const env = await initializeTestEnvironment({
    projectId: "demo-boardgames",
    // RULES_FILE lets you point the suite at broken rules to prove it catches them.
    firestore: { rules: fs.readFileSync(process.env.RULES_FILE || path.join(__dirname, "..", "firestore.rules"), "utf8"), host: "127.0.0.1", port: 8090 },
  });
  // hostAt = the host's last heartbeat; its last room write is just as old unless roomPatch says otherwise.
  async function seed(roomPatch = {}, hostAt = Timestamp.now()) {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, R), Object.assign(ROOM(), { updatedAt: hostAt }, roomPatch));
      await setDoc(doc(db, R + "/hands/alice"), { json: "[1,2]", v: 1, expireAt: soon() });
      await setDoc(doc(db, R + "/hands/bob"), { json: "[40,41]", v: 1, expireAt: soon() });
      await setDoc(doc(db, R + "/host/state"), { s: "{secret}", v: 1, expireAt: soon() });
      await setDoc(doc(db, R + "/actions/a1"), { by: "bob", seat: 1, a: {}, at: Timestamp.now(), expireAt: soon() });
      await setDoc(doc(db, R + "/presence/alice"), { at: hostAt, expireAt: soon() });
      await setDoc(doc(db, R + "/joins/carol"), { name: "Carol", leave: false, at: Timestamp.now(), expireAt: soon() });
    });
  }
  const as = (u) => env.authenticatedContext(u).firestore();
  const anon = () => env.unauthenticatedContext().firestore();

  console.log("Hidden hands");
  await seed();
  await check("bob reads his own hand", assertSucceeds(getDoc(doc(as("bob"), R + "/hands/bob"))));
  await check("bob CANNOT read alice's hand", assertFails(getDoc(doc(as("bob"), R + "/hands/alice"))));
  await check("host alice CANNOT read bob's hand doc", assertFails(getDoc(doc(as("alice"), R + "/hands/bob"))));
  await check("stranger carol CANNOT read any hand", assertFails(getDoc(doc(as("carol"), R + "/hands/bob"))));
  await check("nobody can LIST hands (bob)", assertFails(getDocs(collection(as("bob"), R + "/hands"))));
  await check("nobody can LIST hands (host)", assertFails(getDocs(collection(as("alice"), R + "/hands"))));
  await check("bob CANNOT read the host's full state", assertFails(getDoc(doc(as("bob"), R + "/host/state"))));
  await check("host reads the full state", assertSucceeds(getDoc(doc(as("alice"), R + "/host/state"))));
  await check("bob CANNOT write his own hand", assertFails(setDoc(doc(as("bob"), R + "/hands/bob"), { json: "[51]", v: 9, expireAt: soon() })));
  await check("host writes bob's hand", assertSucceeds(setDoc(doc(as("alice"), R + "/hands/bob"), { json: "[3]", v: 4, expireAt: soon() })));
  await check("host CANNOT write a hand that never expires", assertFails(setDoc(doc(as("alice"), R + "/hands/bob"), { json: "[3]", v: 4, expireAt: Timestamp.fromMillis(Date.now() + 30 * 864e5) })));
  await check("signed-out user reads nothing", assertFails(getDoc(doc(anon(), R))));

  console.log("Moves: own seat, own turn");
  await seed();
  await check("bob moves for seat 1 on his turn", assertSucceeds(addDoc(collection(as("bob"), R + "/actions"), move("bob", 1))));
  await check("alice CANNOT move out of turn (seat 0 not in toAct)", assertFails(addDoc(collection(as("alice"), R + "/actions"), move("alice", 0))));
  await check("bob CANNOT move for alice's seat", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 0))));
  await check("bob CANNOT move for the computer seat", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 2))));
  await check("bob CANNOT sign a move as alice", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("alice", 1))));
  await check("bob CANNOT backdate a move", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 1, { at: Timestamp.fromMillis(0) }))));
  await check("bob CANNOT add extra fields", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 1, { x: 1 }))));
  await check("seat index out of range refused", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 7))));
  await check("stranger carol CANNOT move", assertFails(addDoc(collection(as("carol"), R + "/actions"), move("carol", 1))));
  await check("bob CANNOT read the move queue", assertFails(getDocs(collection(as("bob"), R + "/actions"))));
  await check("host reads the move queue", assertSucceeds(getDocs(collection(as("alice"), R + "/actions"))));
  await check("bob CANNOT delete a move", assertFails(deleteDoc(doc(as("bob"), R + "/actions/a1"))));
  await check("host deletes a processed move", assertSucceeds(deleteDoc(doc(as("alice"), R + "/actions/a1"))));
  await seed({ status: "lobby" });
  await check("no moves while the room is in the lobby", assertFails(addDoc(collection(as("bob"), R + "/actions"), move("bob", 1))));

  console.log("The room");
  await seed();
  await check("anyone signed in can fetch a room by code", assertSucceeds(getDoc(doc(as("carol"), R))));
  await check("rooms can NOT be listed", assertFails(getDocs(collection(as("carol"), "games/hearts/rooms"))));
  await check("bob CANNOT change the room", assertFails(updateDoc(doc(as("bob"), R), { toAct: [0, 1, 2] })));
  await check("bob CANNOT take the host while alice is alive", assertFails(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  await check("carol CANNOT seat herself", assertFails(updateDoc(doc(as("carol"), R), { uids: ["alice", "bob", "carol"] })));
  // Seat takeover: only the host may change who sits where.
  const steal = (who) => ({ seatUids: ["alice", who, ""], uids: ["alice", who], seats: [{ kind: "human", name: "Alice", uid: "alice" }, { kind: "human", name: "Bob", uid: who }, { kind: "computer", name: "C", uid: "" }] });
  await check("carol CANNOT write herself into bob's seat (seatUids/uids/seats)", assertFails(updateDoc(doc(as("carol"), R), steal("carol"))));
  await check("carol CANNOT write only seatUids", assertFails(updateDoc(doc(as("carol"), R), { seatUids: ["alice", "carol", ""] })));
  await check("bob (member) CANNOT hand his seat to carol", assertFails(updateDoc(doc(as("bob"), R), steal("carol"))));
  await check("carol CANNOT write herself a hand", assertFails(setDoc(doc(as("carol"), R + "/hands/carol"), { json: "[1]", v: 9, expireAt: soon() })));
  await check("carol CANNOT forge a join note as bob", assertFails(setDoc(doc(as("carol"), R + "/joins/bob"), { name: "Bob", leave: true, at: serverTimestamp(), expireAt: soon() })));
  await check("host CAN reseat bob's seat to carol (approved takeover)", assertSucceeds(updateDoc(doc(as("alice"), R), Object.assign(steal("carol"), { expireAt: soon() }))));
  await seed({}, Timestamp.fromMillis(Date.now() - 120e3));
  await check("stale host: carol CANNOT seat herself either", assertFails(updateDoc(doc(as("carol"), R), steal("carol"))));
  await seed();
  await check("host updates the room", assertSucceeds(updateDoc(doc(as("alice"), R), { toAct: [0], v: 4, expireAt: soon() })));
  await check("host CANNOT hand hosting to a non-member", assertFails(updateDoc(doc(as("alice"), R), { hostUid: "carol" })));
  await check("host CANNOT set a far-future expiry", assertFails(updateDoc(doc(as("alice"), R), { expireAt: Timestamp.fromMillis(Date.now() + 10 * 864e5) })));
  await check("host CANNOT add unknown fields", assertFails(updateDoc(doc(as("alice"), R), { junk: "x".repeat(10) })));
  await check("host hands hosting to member bob", assertSucceeds(updateDoc(doc(as("alice"), R), { hostUid: "bob" })));
  await seed({}, Timestamp.fromMillis(Date.now() - 120e3));
  await check("bob TAKES the host when alice's heartbeat is 2 min old", assertSucceeds(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  await check("…and then can read the full state", assertSucceeds(getDoc(doc(as("bob"), R + "/host/state"))));
  await check("…and old host alice can no longer publish", assertFails(updateDoc(doc(as("alice"), R), { v: 9 })));
  await seed({}, Timestamp.fromMillis(Date.now() - 120e3));
  await check("stale host: carol (not a member) still CANNOT take it", assertFails(updateDoc(doc(as("carol"), R), { hostUid: "carol" })));
  await check("stale host: bob CANNOT take it AND change other fields", assertFails(updateDoc(doc(as("bob"), R), { hostUid: "bob", toAct: [0] })));
  // 2026-10-27: the host beats every 15 s, so 40 s of silence = gone (was 75 s).
  await seed({}, Timestamp.fromMillis(Date.now() - 45e3));
  await check("bob TAKES the host when alice's heartbeat is 45 s old", assertSucceeds(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  await seed({}, Timestamp.fromMillis(Date.now() - 25e3));
  await check("bob CANNOT take the host after a 25 s blip (one missed beat)", assertFails(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  // 2026-10-27 v2: a room write counts as a host heartbeat (the host skips beats right after one).
  await seed({ updatedAt: Timestamp.fromMillis(Date.now() - 5e3) }, Timestamp.fromMillis(Date.now() - 120e3));
  await check("bob CANNOT take the host when the beat is 2 min old but the room was written 5 s ago", assertFails(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  await seed({ updatedAt: Timestamp.fromMillis(Date.now() - 50e3) }, Timestamp.fromMillis(Date.now() - 120e3));
  await check("bob TAKES the host when the beat AND the last room write are both old", assertSucceeds(updateDoc(doc(as("bob"), R), { hostUid: "bob" })));
  await seed();
  await check("bob CANNOT delete the room", assertFails(deleteDoc(doc(as("bob"), R))));

  console.log("Creating rooms");
  await env.clearFirestore();
  const newRoom = (host, patch = {}) => Object.assign(ROOM(), { hostUid: host, uids: [host], seatUids: [host, "", ""], status: "lobby", v: 0, toAct: [] }, patch);
  await check("dave creates a room he hosts", assertSucceeds(setDoc(doc(as("dave"), "games/coup/rooms/QWERT"), Object.assign(newRoom("dave"), { gameId: "coup" }))));
  await check("dave CANNOT overwrite it as a stranger (erin)", assertFails(setDoc(doc(as("erin"), "games/coup/rooms/QWERT"), Object.assign(newRoom("erin"), { gameId: "coup" }))));
  await check("CANNOT create a room for someone else", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/ZXCVB"), Object.assign(newRoom("erin"), { gameId: "coup" }))));
  await check("CANNOT create a room pre-filled with members", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/ZXCVB"), Object.assign(newRoom("dave"), { gameId: "coup", uids: ["dave", "erin"] }))));
  await check("gameId must match the path", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/ZXCVB"), newRoom("dave"))));
  await check("CANNOT create a room without expiry", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/ZXCVB"), Object.assign(newRoom("dave"), { gameId: "coup", expireAt: null }))));
  await check("bad game id refused", assertFails(setDoc(doc(as("dave"), "games/Bad_Id/rooms/ZXCVB"), Object.assign(newRoom("dave"), { gameId: "Bad_Id" }))));
  await check("nothing outside games/ is writable", assertFails(setDoc(doc(as("dave"), "junk/x"), { a: 1 })));

  console.log("Presence and join notes");
  await seed();
  await check("bob writes his heartbeat", assertSucceeds(setDoc(doc(as("bob"), R + "/presence/bob"), { at: serverTimestamp(), expireAt: soon() })));
  await check("bob CANNOT fake a heartbeat time", assertFails(setDoc(doc(as("bob"), R + "/presence/bob"), { at: Timestamp.fromMillis(Date.now() + 864e5), expireAt: soon() })));
  await check("bob CANNOT refresh alice's heartbeat", assertFails(setDoc(doc(as("bob"), R + "/presence/alice"), { at: serverTimestamp(), expireAt: soon() })));
  await check("stranger carol CANNOT write presence", assertFails(setDoc(doc(as("carol"), R + "/presence/carol"), { at: serverTimestamp(), expireAt: soon() })));
  await check("bob reads presence", assertSucceeds(getDocs(collection(as("bob"), R + "/presence"))));
  await check("carol CANNOT read presence", assertFails(getDocs(collection(as("carol"), R + "/presence"))));
  await check("erin leaves a join note", assertSucceeds(setDoc(doc(as("erin"), R + "/joins/erin"), { name: "Erin", leave: false, at: serverTimestamp(), expireAt: soon() })));
  await check("erin CANNOT leave a note as someone else", assertFails(setDoc(doc(as("erin"), R + "/joins/frank"), { name: "F", leave: false, at: serverTimestamp(), expireAt: soon() })));
  await check("over-long name refused", assertFails(setDoc(doc(as("erin"), R + "/joins/erin"), { name: "x".repeat(21), leave: false, at: serverTimestamp(), expireAt: soon() })));
  await check("bob CANNOT list join notes", assertFails(getDocs(collection(as("bob"), R + "/joins"))));
  await check("host lists join notes", assertSucceeds(getDocs(collection(as("alice"), R + "/joins"))));
  await check("host deletes a join note", assertSucceeds(deleteDoc(doc(as("alice"), R + "/joins/carol"))));

  console.log("Host publish batch (as online.js does it)");
  await seed();
  {
    const db = as("alice"); const b = writeBatch(db);
    b.set(doc(db, R + "/hands/bob"), { json: "[7]", v: 4, expireAt: soon() });
    b.set(doc(db, R + "/host/state"), { s: "{}", v: 4, expireAt: soon() });
    b.update(doc(db, R), { pubJson: "{}", toAct: [0], v: 4, hv: { bob: 4 }, status: "playing", updatedAt: serverTimestamp(), expireAt: soon() });
    await check("host's publish batch commits", assertSucceeds(b.commit()));
  }
  // v2: batched moves ride along as frames; a friend's own move is answered in their hand doc.
  const frame = (v) => ({ v, p: "{}", t: [1] });
  await check("host writes the room with batched frames", assertSucceeds(updateDoc(doc(as("alice"), R), { pubJson: "{}", toAct: [1], v: 6, frames: [frame(4), frame(5)], updatedAt: serverTimestamp(), expireAt: soon() })));
  await check("host CANNOT write more than 200 frames", assertFails(updateDoc(doc(as("alice"), R), { v: 7, frames: Array.from({ length: 201 }, (_, i) => frame(i)), expireAt: soon() })));
  await check("frames must be a list", assertFails(updateDoc(doc(as("alice"), R), { v: 7, frames: "x", expireAt: soon() })));
  await check("bob CANNOT write frames", assertFails(updateDoc(doc(as("bob"), R), { frames: [frame(9)] })));
  await check("host answers bob's move in bob's hand doc (pub + toAct)", assertSucceeds(setDoc(doc(as("alice"), R + "/hands/bob"), { json: "[7]", v: 8, pub: "{}", toAct: [1], expireAt: soon() })));
  await check("host CANNOT put other fields in a hand doc", assertFails(setDoc(doc(as("alice"), R + "/hands/bob"), { json: "[7]", v: 8, pub: "{}", toAct: [1], x: 1, expireAt: soon() })));
  await check("bob CANNOT write his own table into his hand doc", assertFails(setDoc(doc(as("bob"), R + "/hands/bob"), { json: "[7]", v: 9, pub: "{}", toAct: [1], expireAt: soon() })));

  console.log("Self-cleaning (expired docs only)");
  await seed();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore(); const old = Timestamp.fromMillis(Date.now() - 3600e3);
    await setDoc(doc(db, "games/coup/rooms/OLDRM"), Object.assign(ROOM(), { gameId: "coup", expireAt: old }));
    await setDoc(doc(db, "games/coup/rooms/OLDRM/hands/zed"), { json: "[9]", v: 1, expireAt: old });
  });
  const expQ = (g) => query(collectionGroup(as("carol"), g), where("expireAt", "<", Timestamp.now()), limit(25));
  await check("carol lists EXPIRED rooms", assertSucceeds(getDocs(expQ("rooms"))));
  await check("carol lists EXPIRED hands", assertSucceeds(getDocs(expQ("hands"))));
  await check("carol CANNOT list rooms without the expiry filter", assertFails(getDocs(query(collectionGroup(as("carol"), "rooms"), limit(25)))));
  await check("carol CANNOT list hands with a future cutoff", assertFails(getDocs(query(collectionGroup(as("carol"), "hands"), where("expireAt", "<", Timestamp.fromMillis(Date.now() + 864e5))))));
  await check("carol deletes an expired room", assertSucceeds(deleteDoc(doc(as("carol"), "games/coup/rooms/OLDRM"))));
  await check("carol deletes an expired hand", assertSucceeds(deleteDoc(doc(as("carol"), "games/coup/rooms/OLDRM/hands/zed"))));
  await check("carol CANNOT delete a live room", assertFails(deleteDoc(doc(as("carol"), R))));
  await check("carol CANNOT delete a live hand", assertFails(deleteDoc(doc(as("carol"), R + "/hands/bob"))));

  console.log("2-digit room codes (2026-12-16)");
  await env.clearFirestore();
  const coupRoom = (host) => Object.assign(newRoom(host), { gameId: "coup" });
  await check("dave creates room 42", assertSucceeds(setDoc(doc(as("dave"), "games/coup/rooms/42"), coupRoom("dave"))));
  await check("erin CANNOT take over code 42 while it's live", assertFails(setDoc(doc(as("erin"), "games/coup/rooms/42"), coupRoom("erin"))));
  await check("erin creates room 42 in ANOTHER game (codes are per game)", assertSucceeds(setDoc(doc(as("erin"), "games/hearts/rooms/42"), newRoom("erin", { gameId: "hearts" }))));
  await check("code 10 is fine", assertSucceeds(setDoc(doc(as("dave"), "games/coup/rooms/10"), coupRoom("dave"))));
  await check("code 07 (leading zero) refused", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/07"), coupRoom("dave"))));
  await check("3-digit code refused", assertFails(setDoc(doc(as("dave"), "games/coup/rooms/123"), coupRoom("dave"))));
  await check("old 5-letter code still accepted", assertSucceeds(setDoc(doc(as("dave"), "games/coup/rooms/K7M2Q"), coupRoom("dave"))));

  console.log("Find players: the open-room board (2026-12-16)");
  const O = "games/hearts/open/42", R42 = "games/hearts/rooms/42";
  const NOTE = (extra = {}) => Object.assign({ name: "Alice", seats: 2, free: 1, createdAt: Timestamp.now(), at: serverTimestamp(), expireAt: soon() }, extra);
  async function seedOpen(roomPatch = {}) {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, R42), Object.assign(ROOM(), { status: "lobby", v: 0, toAct: [], pubJson: "null" }, roomPatch));
      await setDoc(doc(db, R42 + "/hands/alice"), { json: "[1,2]", v: 1, expireAt: soon() });
      await setDoc(doc(db, R42 + "/host/state"), { s: "{secret}", v: 1, expireAt: soon() });
      await setDoc(doc(db, O), { name: "Alice", seats: 2, free: 1, createdAt: Timestamp.now(), at: Timestamp.now(), expireAt: soon() });
      await setDoc(doc(db, "games/coup/rooms/55"), Object.assign(ROOM(), { gameId: "coup", status: "lobby" }));
      await setDoc(doc(db, "games/coup/open/55"), { name: "Dave", seats: 4, free: 3, createdAt: Timestamp.now(), at: Timestamp.now(), expireAt: soon() });
    });
  }
  const openQ = (db, game = "hearts", n = 50) => query(collection(db, `games/${game}/open`), limit(n));
  await seedOpen();
  await check("host alice posts her lobby room on the board", assertSucceeds(setDoc(doc(as("alice"), O), NOTE())));
  await check("host alice updates the free-seat count", assertSucceeds(setDoc(doc(as("alice"), O), NOTE({ free: 0 }))));
  await check("seated bob (not host) CANNOT post the room", assertFails(setDoc(doc(as("bob"), O), NOTE())));
  await check("stranger carol CANNOT post alice's room", assertFails(setDoc(doc(as("carol"), O), NOTE())));
  await check("carol CANNOT post a room that doesn't exist", assertFails(setDoc(doc(as("carol"), "games/hearts/open/77"), NOTE())));
  await check("notice CANNOT carry uids or other fields", assertFails(setDoc(doc(as("alice"), O), NOTE({ uids: ["alice", "bob"] }))));
  await check("notice CANNOT carry game state", assertFails(setDoc(doc(as("alice"), O), NOTE({ pubJson: "{}" }))));
  await check("notice CANNOT backdate its time", assertFails(setDoc(doc(as("alice"), O), NOTE({ at: Timestamp.fromMillis(Date.now() - 3600e3) }))));
  await check("notice CANNOT claim more free seats than seats", assertFails(setDoc(doc(as("alice"), O), NOTE({ free: 3 }))));
  await check("notice CANNOT be missing fields", assertFails(setDoc(doc(as("alice"), O), { name: "Alice", at: serverTimestamp(), expireAt: soon() })));
  await check("notice CANNOT live past 3 days", assertFails(setDoc(doc(as("alice"), O), NOTE({ expireAt: Timestamp.fromMillis(Date.now() + 10 * 864e5) }))));
  await check("carol lists the waiting rooms of hearts", assertSucceeds(getDocs(openQ(as("carol")))));
  {
    await check("…and gets hearts' room 42 only, with lobby fields only", (async () => {
      const s = await getDocs(openQ(as("carol")));
      const ids = s.docs.map((x) => x.id).join(","), keys = s.docs.length ? Object.keys(s.docs[0].data()).sort().join(",") : "";
      if (ids !== "42") throw new Error("got " + ids);
      if (keys !== "at,createdAt,expireAt,free,name,seats") throw new Error("keys " + keys);
    })());
    await check("listing coup's board shows coup's room, not hearts'", (async () => { const c = await getDocs(openQ(as("carol"), "coup")); if (c.docs.map((x) => x.id).join(",") !== "55") throw new Error("got " + c.docs.map((x) => x.id)); })());
  }
  await check("signed-out user CANNOT list the board", assertFails(getDocs(openQ(anon()))));
  await check("board CANNOT be listed without a limit", assertFails(getDocs(collection(as("carol"), "games/hearts/open"))));
  await check("board CANNOT be listed 100 at a time", assertFails(getDocs(openQ(as("carol"), "hearts", 100))));
  await check("all games' boards at once (collection group) CANNOT be listed", assertFails(getDocs(query(collectionGroup(as("carol"), "open"), limit(50)))));
  await check("rooms themselves still CANNOT be listed, even lobby ones", assertFails(getDocs(query(collection(as("carol"), "games/hearts/rooms"), where("status", "==", "lobby"), limit(50)))));
  await check("other-game rooms CANNOT be listed either", assertFails(getDocs(query(collection(as("carol"), "games/coup/rooms"), where("status", "==", "lobby"), limit(50)))));
  await check("signed-out user CANNOT list rooms", assertFails(getDocs(query(collection(anon(), "games/hearts/rooms"), limit(50)))));
  await check("carol still CANNOT read the host's full state of a listed room", assertFails(getDoc(doc(as("carol"), R42 + "/host/state"))));
  await check("carol still CANNOT read a hand in a listed room", assertFails(getDoc(doc(as("carol"), R42 + "/hands/alice"))));
  await check("carol CANNOT take a notice down", assertFails(deleteDoc(doc(as("carol"), O))));
  await check("host takes the notice down", assertSucceeds(deleteDoc(doc(as("alice"), O))));
  await seedOpen({ status: "playing" });
  await check("host CANNOT post a room that has started", assertFails(setDoc(doc(as("alice"), O), NOTE())));
  await check("host takes a started room's notice down", assertSucceeds(deleteDoc(doc(as("alice"), O))));
  await seedOpen();
  await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), R42)); });
  await check("anyone clears a notice whose room is gone", assertSucceeds(deleteDoc(doc(as("carol"), O))));
  await check("signed-out user CANNOT clear notices", assertFails(deleteDoc(doc(anon(), "games/coup/open/55"))));
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "games/coup/open/66"), { name: "Old", seats: 2, free: 1, createdAt: Timestamp.now(), at: Timestamp.now(), expireAt: Timestamp.fromMillis(Date.now() - 3600e3) }); });
  await check("sweep lists expired notices across games", assertSucceeds(getDocs(query(collectionGroup(as("carol"), "open"), where("expireAt", "<", Timestamp.now()), limit(25)))));

  console.log("Saved sets on a player's account (Mystery Face custom people)");
  await env.clearFirestore();
  const acct = (u) => env.authenticatedContext(u, { firebase: { sign_in_provider: "password" } }).firestore();
  const anonAcct = (u) => env.authenticatedContext(u, { firebase: { sign_in_provider: "anonymous" } }).firestore();
  const S = (u, id = "s1") => `games/mystery-face/users/${u}/sets/${id}`;
  const SET = (n = 3) => ({ title: "Family", people: Array.from({ length: n }, (_, i) => ({ id: "p" + i, name: i ? "P" + i : "", img: null })), updatedAt: Date.now() });
  await check("dana saves a set on her own account", assertSucceeds(setDoc(doc(acct("dana"), S("dana")), SET())));
  await check("dana reads her set", assertSucceeds(getDoc(doc(acct("dana"), S("dana")))));
  await check("dana lists her sets", assertSucceeds(getDocs(collection(acct("dana"), `games/mystery-face/users/dana/sets`))));
  await check("dana updates her set", assertSucceeds(setDoc(doc(acct("dana"), S("dana")), SET(5))));
  await check("eve CANNOT read dana's set", assertFails(getDoc(doc(acct("eve"), S("dana")))));
  await check("eve CANNOT list dana's sets", assertFails(getDocs(collection(acct("eve"), `games/mystery-face/users/dana/sets`))));
  await check("eve CANNOT write into dana's account", assertFails(setDoc(doc(acct("eve"), S("dana", "s2")), SET())));
  await check("eve CANNOT delete dana's set", assertFails(deleteDoc(doc(acct("eve"), S("dana")))));
  await check("signed-out user reads no set", assertFails(getDoc(doc(anon(), S("dana")))));
  await check("an anonymous login (no account) CANNOT save sets", assertFails(setDoc(doc(anonAcct("fay"), S("fay")), SET())));
  await check("set with extra fields refused", assertFails(setDoc(doc(acct("dana"), S("dana", "s3")), Object.assign(SET(), { x: 1 }))));
  await check("set with over 40 people refused", assertFails(setDoc(doc(acct("dana"), S("dana", "s4")), SET(41))));
  await check("set with a 41-letter title refused", assertFails(setDoc(doc(acct("dana"), S("dana", "s5")), Object.assign(SET(), { title: "x".repeat(41) }))));
  await check("set id with odd characters refused", assertFails(setDoc(doc(acct("dana"), S("dana", "a.b")), SET())));
  await check("sets only under a valid game id", assertFails(setDoc(doc(acct("dana"), "games/BAD!/users/dana/sets/s1"), SET())));
  await check("dana deletes her set", assertSucceeds(deleteDoc(doc(acct("dana"), S("dana")))));

  console.log("Finished games on a player's account (Catan in-person history)");
  await env.clearFirestore();
  const H = (u, id = "g1") => `games/catan/users/${u}/history/${id}`;
  const GAME = (len = 2000) => ({ at: Date.now(), data: "x".repeat(len) });
  await check("dana saves a finished game on her own account", assertSucceeds(setDoc(doc(acct("dana"), H("dana")), GAME())));
  await check("dana reads her game", assertSucceeds(getDoc(doc(acct("dana"), H("dana")))));
  await check("dana lists her games", assertSucceeds(getDocs(collection(acct("dana"), `games/catan/users/dana/history`))));
  await check("dana re-saves the same game (no duplicate)", assertSucceeds(setDoc(doc(acct("dana"), H("dana")), GAME(3000))));
  await check("eve CANNOT read dana's game", assertFails(getDoc(doc(acct("eve"), H("dana")))));
  await check("eve CANNOT list dana's games", assertFails(getDocs(collection(acct("eve"), `games/catan/users/dana/history`))));
  await check("eve CANNOT write into dana's history", assertFails(setDoc(doc(acct("eve"), H("dana", "g2")), GAME())));
  await check("eve CANNOT delete dana's game", assertFails(deleteDoc(doc(acct("eve"), H("dana")))));
  await check("signed-out user reads no game", assertFails(getDoc(doc(anon(), H("dana")))));
  await check("an anonymous login (no account) CANNOT save games", assertFails(setDoc(doc(anonAcct("fay"), H("fay")), GAME())));
  await check("game with extra fields refused", assertFails(setDoc(doc(acct("dana"), H("dana", "g3")), Object.assign(GAME(), { x: 1 }))));
  await check("game over 200,000 characters refused", assertFails(setDoc(doc(acct("dana"), H("dana", "g4")), GAME(200001))));
  await check("game whose data isn't text refused", assertFails(setDoc(doc(acct("dana"), H("dana", "g5")), { at: Date.now(), data: { a: 1 } })));
  await check("game id with odd characters refused", assertFails(setDoc(doc(acct("dana"), H("dana", "a.b")), GAME())));
  await check("history only under a valid game id", assertFails(setDoc(doc(acct("dana"), "games/BAD!/users/dana/history/g1"), GAME())));
  await check("dana deletes her game", assertSucceeds(deleteDoc(doc(acct("dana"), H("dana")))));

  await env.cleanup();
  console.log(`\nrules:${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
