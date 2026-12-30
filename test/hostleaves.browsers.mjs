// The host leaves: in the middle (no error on screen, the friend plays on) and after the end (the friend's result stays).
// Two guests, own browsers, the real game page and rules, emulators only.
//   firebase emulators:exec --only firestore,auth --project th-board-games "node test/hostleaves.browsers.mjs <game id> <game folder> [shots folder]"
// The page gets this folder's online.js. OLD=<older online.js>: also old host + new friend and new host + old friend;
// OLD=… ONLY=old: both old (fail-first). ENGINE=chromium (joins are surer there) | webkit.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, player, closeAll, warm, errs, GAMES } from "./pair.mjs";
const [game, dir, shots] = process.argv.slice(2), G = GAMES[game], old = process.env.OLD;
const NEW = path.join(path.dirname(fileURLToPath(import.meta.url)), "../online.js");
let bad = 0;
const ok = (c, t, info) => { console.log((c ? "ok   " : "FAIL ") + t + (c ? "" : "  " + JSON.stringify(info))); if (!c) bad++; };
const s = serve({ [game]: dir, old: dir }, +(process.env.PORT || 8952), { swap: { [game]: NEW, old } });
const news = s.url(game), olds = s.url("old");
const runs = process.env.ONLY === "old" ? [["both old", olds, olds]] : [["both new", news, news], ...(old ? [["old host, new friend", olds, news], ["new host, old friend", news, olds]] : [])];
const said = (p) => p.evaluate(() => __said.slice());
/** The screen's own Leave, and yes to whatever it asks. */
const leave = async (p) => {
  p.setDefaultTimeout(15000);
  // over: New game, as most hosts do (Battleship's result sheet lies over it: "See boards" first)
  if (await p.isVisible("#sheet [data-act='review']").catch(() => false)) { await p.click("#sheet [data-act='close']"); await p.waitForTimeout(500); }
  const again = [".endcard [data-act=new]", "#info [data-act='again']"], seen = await Promise.all(again.map((q) => p.isVisible(q).catch(() => false)));
  await (seen.includes(true) ? p.click(again[seen.indexOf(true)]) : G.ask(p)).catch((e) => console.log("     " + e.message.split("\n")[0]));
  const b = await p.waitForSelector(".pf-ask [data-a='1'], .confirm-back [data-c='yes'], .confirm-back [data-a='yes'], .confirm-back [data-yes], button[data-go]:has-text('Leave')",{ timeout: 4000 }).catch(() => null);
  if (b) await b.click().catch(() => {});
  p.setDefaultTimeout(60000);
  await p.waitForTimeout(4000);
};
await warm();
try {
  for (const [tag, ua, ub] of runs) for (const when of ["in the middle", "after the end"]) {
    const A = await player("Ann"), B = await player("Ben");
    await A.goto(ua); await B.goto(ub);
    const code = await G.create(A, "Ann"); await G.join(B, code, "Ben"); await G.seated(A, "Ben"); await G.start(A, B);
    const name = `${game}, ${tag}, ${when}`;
    if (when === "after the end") {
      await G.finish(A, B); await B.waitForTimeout(3500);
      const text = () => B.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
      const t0 = await text(); if (shots) await B.screenshot({ path: `${shots}/${game}-${tag.replace(/\W+/g, "-")}-before.png` });
      const n = (await said(B)).length;
      await leave(A); await B.waitForTimeout(3000);
      const still = await Promise.race([G.ended(B).then(() => true, () => false), B.waitForTimeout(4000).then(() => false)]);
      if (shots) await B.screenshot({ path: `${shots}/${game}-${tag.replace(/\W+/g, "-")}-after.png` });
      const t1 = await text(), told = (await said(B)).slice(n);
      ok(still && !/room was closed|closed the room/i.test(told.join() + t1), `${name}: the friend still reads the result`, { told, before: t0.slice(0, 300), after: t1.slice(0, 300) });
      if (t0 !== t1) console.log(`     the page's words changed: ${t0.length} -> ${t1.length} letters`);
    } else {
      await leave(A);
      const a = await said(A), b = await said(B);
      const mine = tag.startsWith("old host") ? b : a.concat(b);   // an old host still reads its own old message
      ok(!/null|undefined|reading|properties|only the host/i.test(mine.join()),`${name}: nothing odd is said`, { a, b });
      ok(!(await A.evaluate((g) => localStorage["online." + g], game)), `${name}: the host is out of the room`);
      ok(await B.waitForFunction(() => { // Checkers writes "Computer" for the name; Stratego shows no names on a phone
        const s = window.__strat && __strat.snap(); return s ? s.seats.some((q) => q.kind === "computer" && /Ann/.test(q.name)) : /Ann \(computer\)|\bComputer\s*\d+ left/.test(document.body.innerText); }, null, { timeout: 15000 }).then(() => true, () => false), `${name}: a computer has Ann's seat`, await B.evaluate(() => document.body.innerText.slice(0, 200)));
    }
    const eA = (await said(A)).join(" | "); if (eA) console.log("     the host was told: " + eA);
    for (const p of [B, A]) { await p.goto("about:blank").catch(() => {}); await p.context().browser().close(); }
  }
} catch (e) { console.log(String(e.stack || e).slice(0, 900)); bad++; }
const real = errs.filter((e) => !/'sessionStorage' property from 'Window'/.test(e));   // about:blank between rooms
ok(!real.length, "no page errors", real);
await closeAll(); s.close(); console.log(bad ? bad + " FAILED" : "all passed"); process.exit(bad ? 1 : 0);
