// Head-to-head and friend rating, in a real game page: two signed-in friends (own browsers), the real rules, emulators only.
//   firebase emulators:exec --only firestore,auth --project th-board-games "node test/match.browsers.mjs <game id> <game folder> <hub folder> [shots folder]"
// Made-up Google users only. PART=record (one game, reload, Hub), rating (leaving, disagreeing) or others (a guest, an old
// build); default all, ~10 min. OLD=<folder of a build without matches> adds the old-build game.
import { serve, pages, player, closeAll, warm, errs, GAMES } from "./pair.mjs";
const [game, dir, hub, shots] = process.argv.slice(2), G = GAMES[game], part = process.env.PART || "";
let bad = 0;
const ok = (c, t) => { console.log((c ? "ok   " : "FAIL ") + t); if (!c) bad++; };
const s = serve({ [game]: dir, "": hub, ...(process.env.OLD ? { old: process.env.OLD } : {}) }, 8942), url = s.url(game), T = Date.now().toString(36);
const until = (p, fn, arg) => p.waitForFunction(fn, arg);
const line = (p, re, at = G.line) => /toast/.test(at)
  ? p.waitForFunction((r) => __said.some((t) => new RegExp(r).test(t)), re, { timeout: 25000 }).then(() => p.evaluate((r) => __said.find((t) => new RegExp(r).test(t)), re), () => p.evaluate(() => "(shows: " + JSON.stringify([__said, Profile.match.state()]) + ")"))
  : p.waitForFunction(([q, r]) => { const e = document.querySelector(q); return !!e && new RegExp(r).test(e.textContent); }, [at, re], { timeout: 20000 }).then(() => p.textContent(at), () => p.evaluate((q) => { const e = document.querySelector(q); return "(shows: " + (e ? e.textContent : "nothing") + ", match " + JSON.stringify(Profile.match.state()) + ")"; }, at));
const shown = async (p, re, who, at) => { const t = (await line(p, re, at)).trim(); ok(new RegExp(re).test(t) && !/^\(shows/.test(t), who + ": " + t); };
const rate = (p) => p.evaluate((g) => { const m = Profile.match.rating(g); return m.rating + "/" + m.n; }, game);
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
/** Both go home, whatever is asked on the way. */
const quit = async (...P) => { for (const p of P.reverse()) { p.setDefaultTimeout(15000); await (await p.$(".endcard [data-act=new]") ? G.leave(p) : G.ask(p)).catch(() => {}); const b = await p.waitForSelector(".pf-ask [data-a='1'], .confirm-back [data-c='yes'], .confirm-back [data-a='yes'], h3:has-text('Leave this room?') ~ .row [data-go]", { timeout: 8000 }).catch(() => null); if (b) await b.click().catch(() => {}); p.setDefaultTimeout(60000); await p.waitForTimeout(1500); } };
const helped = (p) => G.helped(p);
await warm();
try {
  const A = await player("Ann"), B = await player("Ben");
  await A.goto(url); await B.goto(url);
  const ua = await signIn(A, "Ann"), ub = await signIn(B, "Ben"), pair = [ua, ub].sort();
  await fire(A, (F, db, a) => F.setDoc(F.doc(db, "friendships", a.pair.join("_")), { members: a.pair, by: a.me, status: "pending", at: F.serverTimestamp() }), { pair, me: ua });
  await fire(B, (F, db, a) => F.updateDoc(F.doc(db, "friendships", a.join("_")), { status: "accepted" }), pair);

  if (!part || part === "record") {
    await room(A, B); await both([A, B]);
    const a0 = await used(A), b0 = await used(B);
    const phone = A.viewportSize(), laptop = async (name) => { await A.setViewportSize({ width: 1440, height: 900 }); await A.waitForTimeout(1500); await A.screenshot({ path: `${shots}/${game}-${name}-1440.png` }); await A.setViewportSize(phone); await A.waitForTimeout(800); };
    if (shots) await laptop("rated");
    await G.finish(A, B);
    const la =await line(A, "You 1–0 Ben"), lb = await line(B, "You 0–1 Ann");
    ok(/You 1–0 Ben/.test(la), "Ann's end line: " + la.trim()); ok(/You 0–1 Ann/.test(lb), "Ben's end line: " + lb.trim());
    if (shots) { await A.waitForTimeout(3500); await A.screenshot({ path: `${shots}/${game}-end-393.png` }); await laptop("end"); }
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
      const seen = () => p.waitForFunction((r) => new RegExp(r).test(document.querySelector("#fr-list").innerText), re, { timeout: 30000 });
      await seen().catch(() => p.reload().then(seen)).catch(() => {}); // the emulator's stream can hang on "Loading…" in WebKit
      const t = (await p.innerText("#fr-list")).replace(/\s+/g, " "); ok(new RegExp(re).test(t) && !/2–0|0–2/.test(t), `Hub, ${who}: ${t}`); // 2–0 after one game: Battleship counted it again on a reload
    }
    if (shots) {
      await A.waitForTimeout(800); await A.click("#fr-list summary"); await A.waitForTimeout(300); await A.screenshot({ path: `${shots}/hub-friends-393.png` });
      await H.click("#fr-list summary"); await H.waitForTimeout(300); await H.screenshot({ path: `${shots}/hub-friends-1440.png` });
    }
  }

  if (!part || part === "rating") {
    if (part === "rating") { await room(A, B); await both([A, B]); await G.finish(A, B); await shown(A, "Rating 1220 \\(\\+20\\)", "Ann, a win"); await quit(A, B); }
    // no help, the mark, and the one who joined leaves
    await room(A, B); await both([A, B]); await A.waitForTimeout(600);
    ok(!(await helped(A)) && !(await helped(B)), "no hint on either page while a game against a friend is on");
    ok(/Rated/.test(await A.innerText("body")), "it says Rated");
    if (shots) await A.screenshot({ path: `${shots}/${game}-rated-393.png` });
    await G.ask(B); await B.waitForSelector(".pf-ask");
    ok(/Leave this game\?.*counts as a loss/s.test(await B.innerText(".pf-ask")), "leaving asks first");
    // it fades in; headless WebKit on a busy laptop was measured drawing 0 frames in 600 ms, so wait for it, not for a time
    await B.waitForFunction(() => +getComputedStyle(document.querySelector(".pf-ask")).opacity === 1, null, { polling: 100, timeout: 20000 }).catch(() => {});
    const box = await B.evaluate(() => { const o = document.querySelector(".pf-ask"), d = o.querySelector(".pf-dlg"), r = d.getBoundingClientRect(), a = o.getAnimations().map((x) => [x.animationName, x.playState, x.currentTime]); return { opacity: +getComputedStyle(o).opacity, top: d.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 14)), at: [r.x, r.y, r.width, r.height].map(Math.round), a, see: document.visibilityState, focus: document.hasFocus() }; });
    ok(box.opacity === 1 && box.top, "and the box can be seen: " + JSON.stringify(box));
    if (shots) await B.screenshot({ path: `${shots}/${game}-leave-393.png` });
    await B.click(".pf-ask [data-a='0']"); await B.waitForTimeout(500);
    ok(await B.evaluate(() => Profile.match.live()), "Keep playing: still in it");
    await G.ask(B); await B.click(".pf-ask [data-a='1']");
    await shown(A, "You 2–0 Ben · Rating 1238 \\(\\+18\\)", "Ben left, Ann's page", G.left);
    if (shots) await A.screenshot({ path: `${shots}/${game}-left-393.png` });
    ok(await helped(A), "the hint is back for the rest against the computer");
    if (game === "connect-four") ok(!/Rated/.test(await A.innerText("body")), "and it no longer says Rated");
    await until(B, (g) => Profile.match.rating(g).n === 2, game).catch(() => {});
    ok(await rate(A) === "1238/2" && await rate(B) === "1162/2", "both devices: Ann " + await rate(A) + ", Ben " + await rate(B));
    if (bad) console.log("     on the server: " + JSON.stringify((await matches(A, ua)).map((m) => [m.id, m.p])));
    await quit(B, A).catch(() => {});
    // the host leaves: the other one takes the room over, against the computer
    await room(A, B); await both([A, B]); await G.ask(A); await A.click(".pf-ask [data-a='1']");
    await shown(B, "You 1–2 Ann · Rating 1186 \\(\\+24\\)", "the host left, Ben's page", G.closed);
    if (shots) await B.screenshot({ path: `${shots}/${game}-closed-393.png` });
    await quit(B);
    // one says so, then they disagree
    await room(A, B); await both([A, B]);
    await A.evaluate(() => Profile.match.finish(Profile.match.state().id, "w")); if (game === "connect-four") await shown(A, "Waiting for Ben", "only Ann said something");
    const mid = await rate(A);
    await A.waitForTimeout(1500);
    ok(mid === "1214/3" && await rate(A) === mid && await rate(B) === "1186/3", "nothing moved: " + mid + ", " + await rate(B));
    await B.evaluate(() => Profile.match.finish(Profile.match.state().id, "w")); await shown(A, "Results differ: not counted", "both say they won", G.left);
    ok(await rate(A) === "1214/3" && await rate(B) === "1186/3", "still nothing moved");
    await quit(A, B);
    ok((await matches(A, ua)).filter((x) => x.members.length === 2).length === 4, "four matches between the two in all");
  }

  if (!part || part === "others") { // a guest, then a friend whose page is an old build
    if (part) { await room(A, B); await both([A, B]); await G.finish(A, B); await shown(A, "Rating 1220 \\(\\+20\\)", "Ann, a win"); await quit(A, B); }
    const was = await rate(A), pairs = async () => (await matches(A, ua)).filter((x) => x.members.length === 2).length, n = await pairs();
    const C = await player("Gil");
    await room(A, C, "Ann", "Gil"); await G.finish(A, C); await A.waitForTimeout(2500);
    ok(await rate(A) === was && (await A.textContent(G.line).catch(() => "") || "").trim() === "", "a guest: not rated, no line");
    await quit(A, C);
    if (process.env.OLD) {
      await A.goto(url); await B.goto(s.url("old"));
      const code = await G.create(A, "Ann"); await G.join(B, code, "Ben"); await G.seated(A, "Ben"); await G.start(A, B);
      await G.finish(A, B); await A.waitForTimeout(2500);
      ok(await rate(A) === was, "an old build: not rated");
      await quit(A, B); await B.goto(url);
    }
    ok(await pairs() === n, "and no match between two was made");
  }
  if (!part || part === "rating") {
    if (shots && game === "connect-four") {
      const H = await player("Ann3", { phone: false }); await B.goto(s.url() + "#friends"); await until(B, () => /You 1–2/.test(document.querySelector("#fr-list").innerText)).catch(() => {}); await B.waitForTimeout(1500);
      for (const [p, n] of [[A, "393"], [H, "1440"]]) {
        await p.goto(s.url() + "#friends"); if (p === H) await signIn(H, "Ann");
        await until(p, () => /You 2–1/.test(document.querySelector("#fr-list").innerText)).catch(() => {}); await p.waitForTimeout(800);
        await p.selectOption("#fr-game", { label: "Connect Four (friends)" }, { timeout: 5000 }).catch(() => {});
        const t = (await p.innerText("#fr-board")).replace(/\s+/g, " "); ok(/Ann \(you\) 1214\? 2–1.*Ben 1186\? 1–2/.test(t), "Hub board, " + n + ": " + t);
        await p.screenshot({ path: `${shots}/hub-rating-${n}.png` });
      }
    }
  }
  ok(!errs.length, "no page errors " + errs.join(" | "));
} catch (e) { console.log(String(e.stack || e).slice(0, 900)); bad++; for (const p of pages) console.log("     said: " + JSON.stringify(await p.evaluate(() => [window.__said, localStorage["online." + location.pathname.split("/")[1]], Object.keys(localStorage).filter((k) => /^online\./.test(k)).map((k) => k + "=" + localStorage[k])]).catch((x) => x.message))); if (shots) for (const [i, p] of pages.entries()) await p.screenshot({ path: `${shots}/${game}-error-${i}.png`, timeout: 5000 }).catch(() => {}); }
await closeAll(); s.close();
console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
