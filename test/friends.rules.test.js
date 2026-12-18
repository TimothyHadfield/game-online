/* friends.rules.test.js: emulator tests for rule block 11 (Friends on the Hub, 2026-12-18; docs/friends-elo-plan.md
 * "REVISED", phase 3a). ann, bob and cal have Google accounts; fay is an anonymous online player. Run via `npm test`
 * (RULES_FILE=<old rules> shows these fail on rules without block 11). */
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, writeBatch } = require("firebase/firestore");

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
  await env.clearFirestore();
  // every player already has a profile (the kit makes it at sign-in); made with rules off so these tests need only block 11
  await env.withSecurityRulesDisabled(async (c) => {
    for (const u of ["ann", "bob", "cal", "dee"]) await setDoc(doc(c.firestore(), "profiles/" + u), { name: u, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
  });
  const claim = (db, u, code) => { const b = writeBatch(db); b.update(doc(db, "profiles/" + u), { code, updatedAt: serverTimestamp() }); b.set(doc(db, "codes/" + code), { uid: u, at: serverTimestamp() }); return b.commit(); };

  console.log("Friend codes (codes/{code}, profiles/{uid}.code)");
  await check("ann claims code ANNABC with her profile in one batch", assertSucceeds(claim(acct("ann"), "ann", "ANNABC")));
  await check("bob claims BEBXYZ", assertSucceeds(claim(acct("bob"), "bob", "BEBXYZ")));
  await check("cal (signed in) looks up bob's code", assertSucceeds(getDoc(doc(acct("cal"), "codes/BEBXYZ"))));
  await check("nobody lists codes", assertFails(getDocs(collection(acct("cal"), "codes"))));
  await check("an anonymous login CANNOT look up a code", assertFails(getDoc(doc(anonAcct("fay"), "codes/BEBXYZ"))));
  await check("signed-out user CANNOT look up a code", assertFails(getDoc(doc(out(), "codes/BEBXYZ"))));
  await check("ann CANNOT take a second code", assertFails(claim(acct("ann"), "ann", "ANNDEF")));
  await check("ann CANNOT change her profile's code", assertFails(updateDoc(doc(acct("ann"), "profiles/ann"), { code: "ANNDEF", updatedAt: serverTimestamp() })));
  await check("ann can still rename herself (code kept)", assertSucceeds(updateDoc(doc(acct("ann"), "profiles/ann"), { name: "Ann", updatedAt: serverTimestamp() })));
  await check("cal CANNOT take bob's code", assertFails(claim(acct("cal"), "cal", "BEBXYZ")));
  await check("cal CANNOT point a code at bob", assertFails(setDoc(doc(acct("cal"), "codes/CALQQQ"), { uid: "bob", at: serverTimestamp() })));
  await check("a code alone, without it in the profile, refused", assertFails(setDoc(doc(acct("cal"), "codes/CALQQQ"), { uid: "cal", at: serverTimestamp() })));
  await check("a code with look-alike letters (O, I) or digits refused", assertFails(claim(acct("cal"), "cal", "CAL0IO")));
  await check("bob CANNOT delete or rewrite his code", assertFails(deleteDoc(doc(acct("bob"), "codes/BEBXYZ"))));
  await check("cal claims CALQQQ", assertSucceeds(claim(acct("cal"), "cal", "CALQQQ")));

  console.log("Friend requests (friendships/{a_b})");
  const F = (a, b) => "friendships/" + [a, b].sort().join("_");
  const REQ = (by, other, extra = {}) => Object.assign({ members: [by, other].sort(), by, status: "pending", at: serverTimestamp() }, extra);
  await check("ann asks bob", assertSucceeds(setDoc(doc(acct("ann"), F("ann", "bob")), REQ("ann", "bob"))));
  await check("bob sees it in his list (members array-contains bob)", assertSucceeds(getDocs(query(collection(acct("bob"), "friendships"), where("members", "array-contains", "bob")))));
  await check("listing all friendships refused", assertFails(getDocs(collection(acct("bob"), "friendships"))));
  await check("cal CANNOT list ann's friendships", assertFails(getDocs(query(collection(acct("cal"), "friendships"), where("members", "array-contains", "ann")))));
  await check("cal CANNOT read the ann_bob doc", assertFails(getDoc(doc(acct("cal"), F("ann", "bob")))));
  await check("ann CANNOT accept her own request", assertFails(updateDoc(doc(acct("ann"), F("ann", "bob")), { status: "accepted" })));
  await check("bob CANNOT change anything but the status", assertFails(updateDoc(doc(acct("bob"), F("ann", "bob")), { status: "accepted", by: "bob" })));
  await check("bob CANNOT set a made-up status", assertFails(updateDoc(doc(acct("bob"), F("ann", "bob")), { status: "best" })));
  await check("cal CANNOT accept for bob", assertFails(updateDoc(doc(acct("cal"), F("ann", "bob")), { status: "accepted" })));
  await check("bob CANNOT ask ann back over her pending request", assertFails(setDoc(doc(acct("bob"), F("ann", "bob")), REQ("bob", "ann"))));
  await check("bob accepts", assertSucceeds(updateDoc(doc(acct("bob"), F("ann", "bob")), { status: "accepted" })));
  await check("bob CANNOT flip it back to pending", assertFails(updateDoc(doc(acct("bob"), F("ann", "bob")), { status: "pending" })));
  await check("cal CANNOT forge an accepted friendship with ann", assertFails(setDoc(doc(acct("cal"), F("ann", "cal")), REQ("cal", "ann", { status: "accepted" }))));
  await check("cal CANNOT make a request in ann's name", assertFails(setDoc(doc(acct("cal"), F("ann", "cal")), REQ("ann", "cal"))));
  await check("cal CANNOT make a friendship between ann and dee", assertFails(setDoc(doc(acct("cal"), F("ann", "dee")), REQ("ann", "dee"))));
  await check("unsorted members refused", assertFails(setDoc(doc(acct("cal"), "friendships/cal_ann"), Object.assign(REQ("cal", "ann"), { members: ["cal", "ann"] }))));
  await check("wrong doc id refused", assertFails(setDoc(doc(acct("cal"), "friendships/ann_zzz"), REQ("cal", "ann"))));
  await check("asking yourself refused", assertFails(setDoc(doc(acct("cal"), "friendships/cal_cal"), { members: ["cal", "cal"], by: "cal", status: "pending", at: serverTimestamp() })));
  await check("an anonymous login CANNOT ask", assertFails(setDoc(doc(anonAcct("fay"), F("ann", "fay")), REQ("fay", "ann"))));
  await check("cal asks ann", assertSucceeds(setDoc(doc(acct("cal"), F("ann", "cal")), REQ("cal", "ann"))));
  await check("ann declines", assertSucceeds(updateDoc(doc(acct("ann"), F("ann", "cal")), { status: "declined" })));
  await check("cal CANNOT ask again over the decline", assertFails(setDoc(doc(acct("cal"), F("ann", "cal")), REQ("cal", "ann"))));
  await check("cal CANNOT accept it himself", assertFails(updateDoc(doc(acct("cal"), F("ann", "cal")), { status: "accepted" })));
  await check("cal CANNOT delete the decline to ask again", assertFails(deleteDoc(doc(acct("cal"), F("ann", "cal")))));
  await check("cal can read his own (declined) doc", assertSucceeds(getDoc(doc(acct("cal"), F("ann", "cal")))));
  await check("cal can check a pair doc of his that doesn't exist yet", assertSucceeds(getDoc(doc(acct("cal"), F("cal", "dee")))));
  await check("ann (who declined) may clear it", assertSucceeds(deleteDoc(doc(acct("ann"), F("ann", "cal")))));
  await check("cal asks dee, then cancels his own pending request", assertSucceeds((async () => { await setDoc(doc(acct("cal"), F("cal", "dee")), REQ("cal", "dee")); await deleteDoc(doc(acct("cal"), F("cal", "dee"))); })()));

  console.log("What friends see (summaries/{uid})");
  const S = (u) => "summaries/" + u;
  const SUM = (extra = {}) => Object.assign({ name: "Ann", avatar: "fox", data: JSON.stringify({ g: [{ g: "cribbage", p: 10, w: 6, r: 1250, n: 10 }], rc: [] }), updatedAt: serverTimestamp() }, extra);
  await check("ann writes her summary", assertSucceeds(setDoc(doc(acct("ann"), S("ann")), SUM())));
  await check("ann reads her summary", assertSucceeds(getDoc(doc(acct("ann"), S("ann")))));
  await check("bob (accepted friend) reads ann's summary", assertSucceeds(getDoc(doc(acct("bob"), S("ann")))));
  await check("cal (not a friend) CANNOT read ann's summary", assertFails(getDoc(doc(acct("cal"), S("ann")))));
  await check("dee CANNOT read it while her request is pending", assertFails((async () => { await setDoc(doc(acct("dee"), F("ann", "dee")), REQ("dee", "ann")); return getDoc(doc(acct("dee"), S("ann"))); })()));
  await check("signed-out user CANNOT read a summary", assertFails(getDoc(doc(out(), S("ann")))));
  await check("nobody lists summaries", assertFails(getDocs(collection(acct("bob"), "summaries"))));
  await check("bob CANNOT write ann's summary", assertFails(setDoc(doc(acct("bob"), S("ann")), SUM({ name: "Mean" }))));
  await check("a summary over 20,000 characters refused", assertFails(setDoc(doc(acct("ann"), S("ann")), SUM({ data: "x".repeat(20001) }))));
  await check("extra summary fields refused", assertFails(setDoc(doc(acct("ann"), S("ann")), SUM({ email: "a@x.com" }))));
  await check("backdated summary refused", assertFails(setDoc(doc(acct("ann"), S("ann")), SUM({ updatedAt: Timestamp.fromMillis(0) }))));
  await check("an anonymous login CANNOT write a summary", assertFails(setDoc(doc(anonAcct("fay"), S("fay")), SUM())));
  await check("bob removes ann as a friend", assertSucceeds(deleteDoc(doc(acct("bob"), F("ann", "bob")))));
  await check("after that bob CANNOT read ann's summary", assertFails(getDoc(doc(acct("bob"), S("ann")))));
  await check("nobody deletes a summary", assertFails(deleteDoc(doc(acct("ann"), S("ann")))));

  await env.cleanup();
  console.log(`\nfriends rules: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
