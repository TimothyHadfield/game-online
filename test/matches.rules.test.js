/* matches.rules.test.js: emulator tests for rule block 12 (friend games: matches/{id}, 2026-12-30;
 * _profile/docs/friends-elo-plan.md "PHASE 4 REVISED"). ann and bob are accepted friends, cal asked ann (pending),
 * dee is a stranger, fay is an anonymous online player. Run via `npm test`
 * (RULES_FILE=<old rules> shows these fail on rules without block 12). */
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, orderBy, serverTimestamp, Timestamp, arrayUnion, deleteField } = require("firebase/firestore");

let pass = 0, fail = 0;
async function check(label, p) {
  try { await p; console.log("  PASS  " + label); pass++; }
  catch (e) { console.log("  FAIL  " + label + "\n          -> " + String(e.message || e).split("\n")[0]); fail++; }
}

(async () => {
  const env = await initializeTestEnvironment({
    projectId: "demo-boardgames",
    firestore: { rules: fs.readFileSync(process.env.RULES_FILE || path.join(__dirname, "..", "firestore.rules"), "utf8"), host: "127.0.0.1", port: 8090 },
  });
  const acct = (u) => env.authenticatedContext(u, { firebase: { sign_in_provider: "google.com" } }).firestore();
  const anonAcct = (u) => env.authenticatedContext(u, { firebase: { sign_in_provider: "anonymous" } }).firestore();
  const out = () => env.unauthenticatedContext().firestore();
  const raw = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
  await env.clearFirestore();
  await raw(async (db) => {
    await setDoc(doc(db, "friendships/ann_bob"), { members: ["ann", "bob"], by: "ann", status: "accepted", at: Timestamp.now() });
    await setDoc(doc(db, "friendships/ann_cal"), { members: ["ann", "cal"], by: "cal", status: "pending", at: Timestamp.now() });
  });
  let n = 0;
  const id = (code = "42") => `connect-four_${code}_${1767000000000 + ++n}`;
  const E = (seat, extra = {}) => Object.assign({ seat, r: 1200, n: 0 }, extra);
  const NEW = (m, u, seat = 0, extra = {}) => Object.assign({ game: m.split("_")[0], code: m.split("_")[1], v: "7 × 6", std: true, members: [u], p: { [u]: E(seat) }, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, extra);
  const make = (u, m, seat, extra) => setDoc(doc(acct(u), "matches/" + m), NEW(m, u, seat, extra));
  const join = (db, u, m, seat = 1, extra = {}) => updateDoc(doc(db, "matches/" + m), Object.assign({ members: arrayUnion(u), ["p." + u]: E(seat), updatedAt: serverTimestamp() }, extra));
  const say = (db, m, who, what, extra = {}) => updateDoc(doc(db, "matches/" + m), Object.assign({ [`p.${who}.say`]: what, updatedAt: serverTimestamp() }, extra));

  console.log("Starting a match (matches/{id})");
  const m1 = id();
  await check("ann looks for a match that isn't there yet", assertSucceeds(getDoc(doc(acct("ann"), "matches/" + m1))));
  await check("ann makes it", assertSucceeds(make("ann", m1)));
  await check("an anonymous player CANNOT make one", assertFails((() => { const m = id(); return setDoc(doc(anonAcct("fay"), "matches/" + m), NEW(m, "fay")); })()));
  await check("signed out CANNOT make one", assertFails((() => { const m = id(); return setDoc(doc(out(), "matches/" + m), NEW(m, "x")); })()));
  await check("ann CANNOT put bob in it herself", assertFails((() => { const m = id(); return make("ann", m, 0, { members: ["ann", "bob"], p: { ann: E(0), bob: E(1) } }); })()));
  await check("ann CANNOT start one in bob's name", assertFails((() => { const m = id(); return setDoc(doc(acct("ann"), "matches/" + m), NEW(m, "bob")); })()));
  await check("a result cannot come with the first write", assertFails((() => { const m = id(); return make("ann", m, 0, { p: { ann: E(0, { say: "w" }) } }); })()));
  await check("a made-up creation time refused", assertFails((() => { const m = id(); return make("ann", m, 0, { createdAt: Timestamp.fromMillis(Date.now() + 9e6) }); })()));
  await check("a bad id refused", assertFails(make("ann", "connect-four_42")));
  await check("game or code that isn't the id's refused", assertFails((() => { const m = id(); return make("ann", m, 0, { game: "chess" }); })()));
  await check("a silly rating refused", assertFails((() => { const m = id(); return make("ann", m, 0, { p: { ann: E(0, { r: 99999 }) } }); })()));
  await check("extra fields refused", assertFails((() => { const m = id(); return make("ann", m, 0, { note: "x" }); })()));

  console.log("The friend joins");
  await check("dee (a stranger) CANNOT read it", assertFails(getDoc(doc(acct("dee"), "matches/" + m1))));
  await check("dee CANNOT join", assertFails(join(acct("dee"), "dee", m1)));
  await check("cal (request not answered) CANNOT join", assertFails(join(acct("cal"), "cal", m1)));
  await check("an anonymous login CANNOT join", assertFails(join(anonAcct("bob2"), "bob2", m1)));
  await check("ann CANNOT say a result before a friend joined", assertFails(say(acct("ann"), m1, "ann", "w")));
  await check("ann CANNOT add bob", assertFails(join(acct("ann"), "bob", m1)));
  await check("bob (accepted friend) reads it", assertSucceeds(getDoc(doc(acct("bob"), "matches/" + m1))));
  await check("bob CANNOT take ann's seat number", assertFails(join(acct("bob"), "bob", m1, 0)));
  await check("bob CANNOT change ann's rating while joining", assertFails(join(acct("bob"), "bob", m1, 1, { "p.ann.r": 400 })));
  await check("bob CANNOT join with a result", assertFails(updateDoc(doc(acct("bob"), "matches/" + m1), { members: arrayUnion("bob"), "p.bob": E(1, { say: "w" }), updatedAt: serverTimestamp() })));
  await check("bob CANNOT change what the game was", assertFails(join(acct("bob"), "bob", m1, 1, { std: false })));
  await check("bob joins", assertSucceeds(join(acct("bob"), "bob", m1)));
  await check("bob CANNOT join twice", assertFails(join(acct("bob"), "bob", m1)));
  await check("no third player, even a friend of nobody", assertFails(join(acct("dee"), "dee", m1, 1)));
  const late = id();
  await raw((db) => setDoc(doc(db, "matches/" + late), Object.assign(NEW(late, "ann"), { createdAt: Timestamp.fromMillis(Date.now() - 90000), updatedAt: Timestamp.fromMillis(Date.now() - 90000) })));
  await check("bob CANNOT join a game started over a minute ago", assertFails(join(acct("bob"), "bob", late)));

  console.log("Saying how it ended");
  await check("bob CANNOT write ann's result", assertFails(say(acct("bob"), m1, "ann", "l")));
  await check("dee CANNOT write a result", assertFails(say(acct("dee"), m1, "ann", "l")));
  await check("a made-up result refused", assertFails(say(acct("ann"), m1, "ann", "x")));
  await check("ann CANNOT touch her starting rating with it", assertFails(say(acct("ann"), m1, "ann", "w", { "p.ann.r": 800 })));
  await check("a backdated result refused", assertFails(say(acct("ann"), m1, "ann", "w", { updatedAt: Timestamp.fromMillis(0) })));
  await check("ann says she won", assertSucceeds(say(acct("ann"), m1, "ann", "w")));
  await check("ann CANNOT change it", assertFails(say(acct("ann"), m1, "ann", "l")));
  await check("ann CANNOT send it again", assertFails(say(acct("ann"), m1, "ann", "w")));
  await check("ann CANNOT take it back", assertFails(updateDoc(doc(acct("ann"), "matches/" + m1), { "p.ann.say": deleteField(), updatedAt: serverTimestamp() })));
  await check("bob says he lost", assertSucceeds(say(acct("bob"), m1, "bob", "l")));
  await check("nobody deletes a match", assertFails(deleteDoc(doc(acct("ann"), "matches/" + m1))));

  console.log("Reading them back");
  const mine = (db, u, since = 0) => getDocs(query(collection(db, "matches"), where("members", "array-contains", u), where("updatedAt", ">", Timestamp.fromMillis(since)), orderBy("updatedAt")));
  await check("ann lists her matches since a time", assertSucceeds((async () => { const s = await mine(acct("ann"), "ann"); if (s.size !== 2) throw new Error("got " + s.size); })()));
  await check("dee CANNOT list ann's matches", assertFails(mine(acct("dee"), "ann")));
  await check("nobody lists them all", assertFails(getDocs(collection(acct("ann"), "matches"))));
  await check("an anonymous login CANNOT list", assertFails(mine(anonAcct("fay"), "fay")));
  await raw((db) => deleteDoc(doc(db, "friendships/ann_bob")));
  await check("after unfriending, bob still reads the finished game he played", assertSucceeds(getDoc(doc(acct("bob"), "matches/" + m1))));
  const m2 = id(); await make("ann", m2);
  await check("but CANNOT join a new one", assertFails(join(acct("bob"), "bob", m2)));

  await env.cleanup();
  console.log(`\nmatches rules: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
