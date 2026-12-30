// Head-to-head and friend rating, in a real game page: two signed-in friends (own browsers), the real rules, emulators only.
//   firebase emulators:exec --only firestore,auth --project th-board-games "node test/match.browsers.mjs <game id> <game folder> <hub folder> [shots folder]"
// Made-up Google users only. PART=record (slice 3) or rating (slice 4); default both.
import { serve, player, closeAll, warm, errs, GAMES } from "./pair.mjs";
const [game, dir, hub, shots] = process.argv.slice(2), G = GAMES[game], part = process.env.PART || "";
let bad = 0;
const ok = (c, t) => { console.log((c ? "ok   " : "FAIL ") + t); if (!c) bad++; };
const s = serve({ [game]: dir, "": hub }, 8942), url = s.url(game), T = Date.now().toString(36);
const until = (p, fn, arg) => p.waitForFunction(fn, arg);
const line = (p, re) => until(p, ([q, r]) => { const e = document.querySelector(q); return !!e && new RegExp(r).test(e.textContent); }, [G.line, re]).then(() => p.textContent(G.line), () => p.evaluate((q) => { const e = document.querySelector(q); return "(shows: " + (e ? e.textContent : "nothing") + ", match " + JSON.stringify(Profile.match.state()) + ")"; }, G.line));
const signIn = (p, who) => p.evaluate(([a, b]) => Profile.cloud._emuSignIn(a, b).then(() => Profile.cloud.user.uid), ["emu-" + who + "-" + T, who + " Test"]);
const used = (p) => p.evaluate(() => Profile.cloud.info().today);
/** The kit's own Firestore login on this page, for the test's set-up and look-ups. */
const fire = (p, src, arg) => p.evaluate(async ([f, a]) => {
  const C = "https://www.gstatic.com/firebasejs/12.16.0/", [A, F] = await Promise.all([import(C + "firebase-app.js"), import(C + "firebase-firestore.js")]);
  return new Function("F", "db", "a", "return (" + f + ")(F, db, a)")(F, F.getFirestore(A.getApp("game-profile")), a);
}, [src.toString(), arg]);
const matches = (p, uid) => fire(p, async (F, db, u) => (await F.getDocs(F.query(F.collection(db, "matches"), F.where("members", "array-contains", u)))).docs.map((d) => ({ id: d.id, ...JSON.parse(JSON.stringify(d.data())) })), uid);
async function room(A, B, na = "Ann", nb = "Ben") {
  await A.goto(url); await B.goto(url);
  const code = await G.create(A, na); await G.join(B, code, nb); await G.seated(A, nb); await G.start(A, B);
}
const both = (P) => Promise.all(P.map((p) => until(p, () => { const m = Profile.match.state(); return m && m.st === "on"; })));
const quit = async (A, B) => { await G.leave(B); await B.waitForTimeout(1500); await G.leave(A); await A.waitForTimeout(1500); };
await warm();
try {
  const A = await player("Ann"), B = await player("Ben");
  await A.goto(url); await B.goto(url);
  const ua = await signIn(A, "Ann"), ub = await signIn(B, "Ben"), pair = [ua, ub].sort();
  await fire(A, (F, db, a) => F.setDoc(F.doc(db, "friendships", a.pair.join("_")), { members: a.pair, by: a.me, status: "pending", at: F.serverTimestamp() }), { pair, me: ua });
  await fire(B, (F, db, a) => F.updateDoc(F.doc(db, "friendships", a.join("_")), { status: "accepted" }), pair);

  if (part !== "rating") {
    await room(A, B); await both([A, B]);
    const a0 = await used(A), b0 = await used(B);
    await G.finish(A, B);
    const la = await line(A, "You 1–0 Ben"), lb = await line(B, "You 0–1 Ann");
    ok(/You 1–0 Ben/.test(la), "Ann's end line: " + la.trim()); ok(/You 0–1 Ann/.test(lb), "Ben's end line: " + lb.trim());
    if (shots) { await A.waitForTimeout(3500); await A.screenshot({ path: `${shots}/${game}-end-393.png` }); }
    const m = await matches(A, ua);
    ok(m.length === 1 && m[0].p[ua].say === "w" && m[0].p[ub].say === "l", "one match, both results in it: " + m.map((x) => x.id + " " + x.v).join());
    const a1 = await used(A), b1 = await used(B);
    console.log(`     from the claim to the end: Ann ${a1.reads - a0.reads} reads ${a1.writes - a0.writes} writes, Ben ${b1.reads - b0.reads} reads ${b1.writes - b0.writes} writes (all of the kit, backup included)`);
    await A.reload(); await G.ended(A);
    const lr = await line(A, "You 1–0 Ben"); ok(/You 1–0 Ben/.test(lr), "the same after a reload: " + lr.trim());
    ok((await matches(A, ua)).length === 1, "and nothing more was written");
    await quit(A, B);
    // the Hub: here, and on a device that never played
    const H = await player("Ann2", { phone: false });
    for (const [p, re, who] of [[A, "You 1–0", "Ann"], [B, "You 0–1", "Ben"], [H, "You 1–0", "Ann, second device"]]) {
      await p.goto(s.url() + "#friends"); if (p === H) await signIn(H, "Ann");
      await until(p, (r) => new RegExp(r).test(document.querySelector("#fr-list").innerText), re).catch(() => {});
      const t = (await p.innerText("#fr-list")).replace(/\s+/g, " "); ok(new RegExp(re).test(t), `Hub, ${who}: ${t}`);
    }
    if (shots) {
      await A.waitForTimeout(800); await A.click("#fr-list summary"); await A.waitForTimeout(300); await A.screenshot({ path: `${shots}/hub-friends-393.png` });
      await H.click("#fr-list summary"); await H.waitForTimeout(300); await H.screenshot({ path: `${shots}/hub-friends-1440.png` });
    }
  }
  ok(!errs.length, "no page errors " + errs.join(" | "));
} catch (e) { console.log(String(e.stack || e).slice(0, 900)); bad++; }
await closeAll(); s.close();
console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
