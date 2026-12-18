/* backup.rules.test.js: emulator tests for rule block 10 (the _profile kit's cloud backup, 2026-12-18).
 * dana and eve have Google accounts; fay is an anonymous online player. Run via `npm test`
 * (RULES_FILE=<old rules> shows these fail on rules without block 10). */
const fs = require("fs");
const path = require("path");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, arrayUnion, runTransaction } = require("firebase/firestore");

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
  const C = (u, id = "2026-12", g = "connect-four") => `games/${g}/users/${u}/log/${id}`;
  const CHUNK = (len = 2000, extra = {}) => Object.assign({ data: "x".repeat(len), n: 10, more: 0, by: "dev1", updatedAt: serverTimestamp() }, extra);

  console.log("Game-log backup (games/{g}/users/{uid}/log)");
  await env.clearFirestore();
  await check("dana backs up a month chunk", assertSucceeds(setDoc(doc(acct("dana"), C("dana")), CHUNK())));
  await check("dana writes her stats doc", assertSucceeds(setDoc(doc(acct("dana"), C("dana", "stats")), { data: "{}", by: "dev1", updatedAt: serverTimestamp() })));
  await check("dana writes an overflow part", assertSucceeds(setDoc(doc(acct("dana"), C("dana", "2026-12_2")), { data: "[]", n: 0, by: "dev1", updatedAt: serverTimestamp() })));
  await check("dana updates a chunk in a transaction (read, then write)", (() => { const db = acct("dana"); return assertSucceeds(runTransaction(db, async (tx) => { await tx.get(doc(db, C("dana"))); tx.set(doc(db, C("dana")), CHUNK(3000)); })); })());
  await check("dana reads her chunk", assertSucceeds(getDoc(doc(acct("dana"), C("dana")))));
  await check("dana asks for chunks changed since her last visit", assertSucceeds(getDocs(query(collection(acct("dana"), "games/connect-four/users/dana/log"), where("updatedAt", ">", Timestamp.fromMillis(0))))));
  await check("a 450 KB chunk is fine", assertSucceeds(setDoc(doc(acct("dana"), C("dana", "2026-11")), CHUNK(450000))));
  await check("eve CANNOT read dana's backup", assertFails(getDoc(doc(acct("eve"), C("dana")))));
  await check("eve CANNOT list dana's backup", assertFails(getDocs(collection(acct("eve"), "games/connect-four/users/dana/log"))));
  await check("eve CANNOT write into dana's backup", assertFails(setDoc(doc(acct("eve"), C("dana", "2026-10")), CHUNK())));
  await check("signed-out user reads no backup", assertFails(getDoc(doc(out(), C("dana")))));
  await check("an anonymous login CANNOT back up", assertFails(setDoc(doc(anonAcct("fay"), C("fay")), CHUNK())));
  await check("an anonymous login CANNOT read its path either", assertFails(getDoc(doc(anonAcct("fay"), C("fay")))));
  await check("nobody deletes a backup, not even dana", assertFails(deleteDoc(doc(acct("dana"), C("dana")))));
  await check("chunk over 700,000 characters refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), CHUNK(700001))));
  await check("chunk with extra fields refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), CHUNK(10, { x: 1 }))));
  await check("chunk whose data isn't text refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), CHUNK(10, { data: [1, 2] }))));
  await check("chunk without updatedAt refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), { data: "[]" })));
  await check("backdated updatedAt refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), CHUNK(10, { updatedAt: Timestamp.fromMillis(0) }))));
  await check("odd chunk id refused", assertFails(setDoc(doc(acct("dana"), C("dana", "notes")), CHUNK())));
  await check("chunk under a bad game id refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-12", "BAD_ID")), CHUNK())));
  await check("a huge 'more' refused", assertFails(setDoc(doc(acct("dana"), C("dana", "2026-09")), CHUNK(10, { more: 99 }))));

  console.log("Backup index (backup/{uid})");
  const I = (u) => `backup/${u}`;
  await check("dana adds a game to her index", assertSucceeds(setDoc(doc(acct("dana"), I("dana")), { games: arrayUnion("connect-four"), updatedAt: serverTimestamp() }, { merge: true })));
  await check("dana reads her index", assertSucceeds(getDoc(doc(acct("dana"), I("dana")))));
  await check("eve CANNOT read dana's index", assertFails(getDoc(doc(acct("eve"), I("dana")))));
  await check("eve CANNOT write dana's index", assertFails(setDoc(doc(acct("eve"), I("dana")), { games: [], updatedAt: serverTimestamp() })));
  await check("nobody lists indexes", assertFails(getDocs(collection(acct("dana"), "backup"))));
  await check("anonymous CANNOT write an index", assertFails(setDoc(doc(anonAcct("fay"), I("fay")), { games: [], updatedAt: serverTimestamp() })));
  await check("index with 201 games refused", assertFails(setDoc(doc(acct("dana"), I("dana")), { games: Array.from({ length: 201 }, (_, i) => "g" + i), updatedAt: serverTimestamp() })));
  await check("dana CANNOT delete her index", assertFails(deleteDoc(doc(acct("dana"), I("dana")))));

  console.log("Public profile (profiles/{uid})");
  const P = (u) => `profiles/${u}`;
  const PROF = (extra = {}) => Object.assign({ name: "Dana", avatar: "fox", createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, extra);
  await check("dana makes her profile", assertSucceeds(setDoc(doc(acct("dana"), P("dana")), PROF())));
  await check("eve (signed in) reads dana's profile", assertSucceeds(getDoc(doc(acct("eve"), P("dana")))));
  await check("an anonymous login CANNOT read profiles", assertFails(getDoc(doc(anonAcct("fay"), P("dana")))));
  await check("signed-out user CANNOT read profiles", assertFails(getDoc(doc(out(), P("dana")))));
  await check("nobody lists profiles", assertFails(getDocs(collection(acct("eve"), "profiles"))));
  await check("dana renames herself", assertSucceeds(updateDoc(doc(acct("dana"), P("dana")), { name: "D", avatar: "owl", updatedAt: serverTimestamp() })));
  await check("dana CANNOT change when she joined", assertFails(updateDoc(doc(acct("dana"), P("dana")), { createdAt: Timestamp.fromMillis(0), updatedAt: serverTimestamp() })));
  await check("eve CANNOT edit dana's profile", assertFails(updateDoc(doc(acct("eve"), P("dana")), { name: "Mean", updatedAt: serverTimestamp() })));
  await check("anonymous CANNOT make a profile", assertFails(setDoc(doc(anonAcct("fay"), P("fay")), PROF({ name: "Fay" }))));
  await check("empty name refused", assertFails(setDoc(doc(acct("eve"), P("eve")), PROF({ name: "" }))));
  await check("21-letter name refused", assertFails(setDoc(doc(acct("eve"), P("eve")), PROF({ name: "x".repeat(21) }))));
  await check("extra profile fields refused (no email)", assertFails(setDoc(doc(acct("eve"), P("eve")), PROF({ email: "e@x.com" }))));
  await check("photo must be an https link", assertFails(setDoc(doc(acct("eve"), P("eve")), PROF({ photo: "javascript:alert(1)" }))));
  await check("dana CANNOT delete her profile", assertFails(deleteDoc(doc(acct("dana"), P("dana")))));

  await env.cleanup();
  console.log(`\nbackup rules: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
