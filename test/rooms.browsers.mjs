// Does the host always hear a friend join? N rooms in a row on the same two pages, nobody signed in.
// Usage (in the emulators): node test/rooms.browsers.mjs <game id> <game folder> [rooms, default 6]   ENGINE=chromium|webkit
import { serve, player, closeAll, warm, GAMES } from "./pair.mjs";
const [game, dir, n = "6"] = process.argv.slice(2), G = GAMES[game], s = serve({ [game]: dir }, 4387), url = s.url(game);
let bad = 0;
await warm();
try {
  const A = await player("Ann"), B = await player("Ben");
  for (const p of [A, B]) p.setDefaultTimeout(40000);
  for (let i = 1; i <= +n; i++) {
    await A.goto(url); await B.goto(url);
    const code = await G.create(A, "Ann"), t = Date.now(); await G.join(B, code, "Ben");
    const heard = await G.seated(A, "Ben").then(() => true, () => false), ms = Date.now() - t;
    if (!heard) bad++;
    console.log(`${heard ? "ok  " : "FAIL"} room ${i}: ${heard ? "heard after " + ms + " ms" : "the host heard nothing in 40 s; Ben was told " + JSON.stringify(await B.evaluate(() => __said))}`);
    for (const p of [B, A]) { await (p === A && heard ? G.ask(p) : p.evaluate(() => 0)).catch(() => {}); await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^online\.(?!sweptAt)/.test(k)) localStorage.removeItem(k); }); }
    await A.waitForTimeout(1200);
  }
} catch (e) { console.log(String(e.stack || e).slice(0, 700)); bad++; }
await closeAll(); s.close(); console.log(bad ? bad + " FAILED" : "all passed"); process.exit(bad ? 1 : 0);
