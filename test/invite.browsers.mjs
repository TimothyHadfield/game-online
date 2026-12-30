// Invite link + one record per game, in a real game page: two players (own browsers), emulators only.
//   firebase emulators:exec --only firestore,auth --project th-board-games "node test/invite.browsers.mjs <game id> <game folder> [shots folder]"
// Two games in a row in room 42 must give two complete records on both devices; an invite opens the very room it
// was made for; the first game's invite is refused once room 42 is somebody's next game.
import { serve, player, closeAll, warm, log, errs, GAMES } from "./pair.mjs";
const [game, dir, shots] = process.argv.slice(2), G = GAMES[game];
let bad = 0;
const ok = (c, t) => { console.log((c ? "ok   " : "FAIL ") + t); if (!c) bad++; };
const s = serve({ [game]: dir }, 8941, { code: "42" }), url = s.url(game);
const old = !!process.env.OLD; // the code before invites: join by typing
await warm();
try {
  const A = await player("Ann"), B = await player("Ben");
  for (const p of [A, B]) await p.goto(url);
  const code = await G.create(A, "Ann");
  ok(code === "42", "Ann's room is " + code);
  let first = "";
  if (!old) {
    ok(await A.isVisible(G.invite), "the lobby shows Invite");
    if (shots) await A.screenshot({ path: `${shots}/${game}-lobby-393.png` });
    await A.click(G.invite);
    first = (await A.evaluate(() => window.__shared)).url;
    ok(/\?join=42&t=[0-9a-z]{8}$/.test(first), "the link carries the room and its age: " + first.replace(/^.*\/\/[^/]+/, ""));
    ok(await A.evaluate(() => { const b = document.documentElement; return b.scrollWidth <= innerWidth && b.scrollHeight <= innerHeight + 1; }), "lobby fits the phone, no scrolling");
    // Ben has never played: the link opens the join form with the code in it
    await B.goto(first + "&emu=127.0.0.1:9190:8090");
    await B.waitForFunction((q) => { const e = document.querySelector(q); return e && e.value === "42"; }, G.form);
    if (shots) await B.screenshot({ path: `${shots}/${game}-invited-393.png` });
    ok(!/join=/.test(B.url()), "the invite is taken out of the address");
    await G.join(B, "42", "Ben");
  } else await G.join(B, "42", "Ben");
  await G.seated(A, "Ben"); await G.start(A, B);
  await G.finish(A, B);
  await B.waitForTimeout(1200);
  await G.leave(B); await B.waitForTimeout(1500); await G.leave(A); await A.waitForTimeout(2500);

  // the second game gets the same code
  await A.goto(url); await B.goto(url);
  const c2 = await G.create(A, "Ann");
  ok(c2 === "42", "the next room is 42 again");
  if (!old) {
    await B.goto(first + "&emu=127.0.0.1:9190:8090");
    await B.waitForFunction((q) => [...document.querySelectorAll(q)].some((e) => /old room/.test(e.textContent)), G.said);
    ok(true, "the first game's invite is refused: That invite is for an old room.");
    if (shots) await B.screenshot({ path: `${shots}/${game}-stale-393.png` });
    await A.click(G.invite); const second = (await A.evaluate(() => window.__shared)).url;
    ok(second !== first, "the new room has its own link");
    await B.goto(second + "&emu=127.0.0.1:9190:8090"); // a name is known now: straight in
  } else await G.join(B, "42", "Ben");
  await G.seated(A, "Ben"); ok(true, old ? "Ben joined" : "the new link takes Ben straight in");
  await G.start(A, B); await G.finish(A, B); await B.waitForTimeout(1200);
  for (const [p, n, r] of [[A, "Ann", "w"], [B, "Ben", "l"]]) {
    const l = await log(p, game);
    ok(l.length === 2 && l.every((q) => q.r === r && q.s && q.v && q.n === 2) && new Set(l.map((q) => q.i)).size === 2, `${n}: two complete records (${JSON.stringify(l.map((q) => [q.r, !!q.s, q.v || null]))})`);
  }
  await A.reload(); await G.ended(A); await A.waitForTimeout(800);
  ok((await log(A, game)).length === 2, "still two after a reload on the finished game");
  ok(!errs.length, "no page errors " + errs.join(" | "));
} catch (e) { console.log(String(e.stack || e).slice(0, 900)); bad++; }
await closeAll(); s.close();
console.log(bad ? `${bad} FAILED` : "all passed"); process.exit(bad ? 1 : 0);
