// A tap counts even when the room says something between the press and the release (the screen is redrawn then).
//   node press.browsers.mjs            WebKit and Chromium, this online.js
//   ONLINE_JS=<old copy> node press.browsers.mjs      (the taps are lost on the old code)
// A page that redraws its button on every event, as the games do. No network: createLocal, same emitter as online rooms.
import { createRequire } from "node:module"; import path from "node:path"; import os from "node:os"; import fs from "node:fs"; import http from "node:http"; import { fileURLToPath } from "node:url";
const pw = createRequire(import.meta.url)(path.join(os.homedir(), ".claude/tools/node_modules/playwright"));
const here = path.dirname(fileURLToPath(import.meta.url)), kit = fs.readFileSync(process.env.ONLINE_JS || path.join(here, "../online.js"), "utf8");
const PAGE = `<!doctype html><meta name=viewport content="width=device-width"><style>button,#pad,#plain{display:block;width:200px;height:60px;margin:10px}#pad{cursor:pointer;background:#cde}#plain{background:#eee}</style><div id=app></div><script type=module>
import { createLocal } from "/online.js";
const game = { setup: () => ({ n: 0 }), toAct: () => [0], apply: (s) => { s.n++; return s; }, publicView: (s) => s, privateView: () => null, isOver: () => false };
const room = createLocal({ game, seats: ["human"] }), T = window.T = { taps: 0, drawn: 0, order: [], hear() { room.start(); }, room };
room.on("change", (s) => { T.drawn++; T.order.push(s.pub.n); document.querySelector("#app").innerHTML = '<button id=go>Start</button><div id=pad>pad</div><div id=plain>text</div><button id=move>Move</button><input id=name>';
  document.querySelector("#go").onclick = document.querySelector("#pad").onclick = () => T.taps++; document.querySelector("#move").onclick = () => { room.act({}); T.after = T.order.at(-1); }; });
room.start();</script>`;
const srv = http.createServer((q, r) => { const js = q.url === "/online.js"; r.writeHead(200, { "content-type": js ? "text/javascript" : "text/html" }); r.end(js ? kit : PAGE); });
await new Promise((go) => srv.listen(0, "127.0.0.1", go));
let bad = 0;
await Promise.all(["webkit", "chromium"].map(async (engine) => {
  const ok = (c, t) => { console.log((c ? "  PASS  " : "  FAIL  ") + engine + ": " + t); if (!c) bad++; };
  const b = await pw[engine].launch(), p = await b.newPage(); p.on("pageerror", (e) => ok(false, e.message));
  await p.goto(`http://127.0.0.1:${srv.address().port}/`); await p.waitForFunction(() => window.T && T.drawn);
  const at = async (s) => { const r = await p.locator(s).boundingBox(); return [r.x + 40, r.y + 20]; }, get = (k) => p.evaluate((x) => window.T[x], k), hear = (n = 1) => p.evaluate((k) => { for (let i = 0; i < k; i++) window.T.hear(); }, n);
  for (const s of ["#go", "#pad"]) {
    await p.evaluate(() => { T.taps = 0; });
    for (let i = 0; i < 20; i++) { await p.mouse.move(...await at(s)); await p.mouse.down(); await hear(2); await p.waitForTimeout(15); await p.mouse.up(); await p.waitForTimeout(25); }
    const n = await get("taps"); ok(n === 20, `${s}: ${20 - n} of 20 taps lost`);
  }
  let d = await get("drawn"); await p.mouse.move(...await at("#go")); await p.mouse.down(); await hear(3); ok(await get("drawn") === d, "nothing is redrawn under the finger");
  await p.mouse.move(350, 400); await p.mouse.up(); await p.waitForTimeout(550); ok(await get("drawn") === d + 3, "released elsewhere: all three events told");
  d = await get("drawn"); await p.mouse.move(...await at("#go")); await p.mouse.down(); await hear(); await p.waitForTimeout(3200); ok(await get("drawn") === d + 1, "a finger that stays down: told after 3 s"); await p.mouse.up();
  await p.waitForTimeout(500); d = await get("drawn"); await p.mouse.move(...await at("#plain")); await p.mouse.down(); await hear(); ok(await get("drawn") === d + 1, "a press on plain text holds nothing"); await p.mouse.up();
  await p.evaluate(() => { T.order = []; }); await p.mouse.move(...await at("#move")); await p.mouse.down(); await hear(); await p.mouse.up(); await p.waitForTimeout(40);
  ok(JSON.stringify(await get("order")) === "[0,1]" && await get("after") === 1, "a move: the waiting news first, my own move at once");
  await b.close();
}));
srv.close(); console.log(bad ? bad + " FAILED" : "press: all passed"); process.exitCode = bad ? 1 : 0;
