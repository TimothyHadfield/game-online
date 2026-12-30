// Two headless browsers (one per player) playing real online rooms of a game against the Firebase emulators.
// Shared by invite.browsers.mjs and match.browsers.mjs. The page is the game's own; only its online.js is
// served with the emulator switched on and (optionally) every new room on code 42.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
const pw = (await import(pathToFileURL(homedir() + "/.claude/tools/node_modules/playwright/index.mjs"))).default;

export const EMU = "127.0.0.1:9190:8090";
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".html": "text/html" };

/** dirs: { "connect-four": folder, "": hub folder }. Returns { url(name), close }. */
export function serve(dirs, port, { code = "" } = {}) {
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(new URL(q.url, "http://x").pathname).slice(1), top = p.split("/")[0];
    const name = top in dirs && top ? top : "", root = dirs[name];
    let f = root && path.join(root, name ? p.slice(name.length + 1) : p);
    if (f && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!f || !fs.existsSync(f) || path.basename(f) === "sw.js") { r.writeHead(404); r.end(); return; }
    let body = fs.readFileSync(f);
    if (path.basename(f) === "online.js") {
      let t = body.toString("utf8").replace("emulator = null", 'emulator = { host: "127.0.0.1", authPort: 9190, firestorePort: 8090 }');
      if (code) t = t.replace(/function newCode\(.*\{/, (m) => m + ` return "${code}";`);
      body = t;
    }
    r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
    r.end(body);
  }).listen(port);
  return { url: (n = "") => `http://127.0.0.1:${port}/${n ? n + "/" : ""}?emu=${EMU}`, close: () => server.close() };
}

export const errs = [];
const open = [];
/** One player: their own browser. phone = 393 px iPhone, else a laptop. */
export async function player(name, { phone = true, local = {} } = {}) {
  const br = await pw[process.env.ENGINE || "webkit"].launch(); open.push(br);
  const ctx = await br.newContext(phone ? { ...pw.devices["iPhone 15"], viewport: { width: 393, height: 659 } } : { viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((d) => { if (!sessionStorage.seeded) { sessionStorage.seeded = 1; for (const k in d) if (localStorage[k] == null) localStorage[k] = d[k]; } }, local);
  // the share sheet: remember what was shared
  await ctx.addInitScript(() => { navigator.share = (o) => { window.__shared = o; return Promise.resolve(); }; });
  const p = await ctx.newPage(); p.setDefaultTimeout(60000);
  p.on("pageerror", (e) => { if (!/Firestore\/(Write|Listen)\/channel.*access control checks/.test(e.message)) errs.push(name + ": " + e.message); });
  if (process.env.DEBUG) p.on("console", (m) => console.log("     " + name + " " + m.type() + ": " + m.text().slice(0, 300)));
  return p;
}
export const closeAll = () => Promise.all(open.map((b) => b.close().catch(() => {})));
export async function warm() { for (let i = 0; i < 3; i++) await fetch("http://127.0.0.1:8090/v1/projects/th-board-games/databases/(default)/documents/warmup/x").catch(() => {}); }
export const log = (p, game) => p.evaluate((g) => (JSON.parse(localStorage["gamelog:" + g] || "{}").g || []).filter((q) => q.m === "online"), game);
const has = (p, sel, re) => p.waitForFunction(([s, r]) => { const e = document.querySelector(s); return !!e && new RegExp(r).test(e.textContent); }, [sel, re]);

/** How each game is driven. finish(W, L): W wins the room's game, L loses. */
export const GAMES = {
  "connect-four": {
    async create(p, name) {
      await p.waitForSelector("#pboard svg"); await p.evaluate(() => { window.COACH && COACH.closeOffer(); });
      if (await p.isHidden("#oCreate").catch(() => true) || !(await p.$("#oCreate"))) { await p.click("#bNew"); await p.click("#ngMode button[data-k='online']"); await p.click("[data-go]"); }
      await p.fill("#oName", name); await p.click("#oCreate"); await p.waitForSelector("#code");
      return (await p.textContent("#code")).trim();
    },
    async join(p, code, name) {
      await p.waitForSelector("#pboard svg", { state: "attached" }); await p.evaluate(() => { window.COACH && COACH.closeOffer(); });
      if (!(await p.$("#oCode"))) { await p.click("#bNew"); await p.click("#ngMode button[data-k='online']"); await p.click("[data-go]"); }
      await p.fill("#oName", name); await p.fill("#oCode", code); await p.click("#oJoin");
    },
    invite: "#oInvite", form: "#oCode", said: "#oMsg", line: "#pmatch",
    seated: (p, name) => has(p, "#seats", name),
    async start(p, other) { await p.click("#oStart"); for (const q of [p, other]) await q.waitForSelector("#pstage:not([hidden]) #pboard svg"); },
    async move(p, c, n) { await p.waitForFunction((k) => /Your turn/.test(document.querySelector("#pstatus").textContent) && document.querySelectorAll("#pboard .disc").length === k, n); await p.waitForTimeout(650); await p.click(`#pboard .hit[data-col='${c}']`); },
    async finish(W, L, upto = 99) {
      const t = await Promise.race([W, L].map((p) => p.waitForFunction(() => /Your turn/.test(document.querySelector("#pstatus").textContent)).then(() => p)));
      const lose = [1, 2, 1, 2]; let w = 0, l = 0, turn = t === W, n = 0;
      while (w < 4 && n < upto) { if (turn) { await this.move(W, 0, n); w++; } else await this.move(L, lose[l++], n); turn = !turn; n++; }
      if (w === 4) await Promise.all([W, L].map((p) => has(p, "#pstatus", "win")));
    },
    ended: (p) => p.waitForFunction(() => /win|Draw/.test(document.querySelector("#pstatus").textContent)),
    leave: (p) => p.click("#bLeave"),
  },
  checkers: {
    async home(p) { await p.waitForSelector("#v-play *"); await p.evaluate(() => { window.COACH && COACH.closeOffer(); }); if (!(await p.$("#on-name"))) await p.click('[data-on="open"]'); },
    async create(p, name) { await this.home(p); await p.fill("#on-name", name); await p.click('[data-on="create"]'); await p.waitForSelector(".code-big"); return (await p.textContent(".code-big")).trim(); },
    async join(p, code, name) { await this.home(p); await p.fill("#on-name", name); await p.fill("#on-code", code); await p.click('[data-on="join"]'); },
    invite: '[data-on="invite"]', form: "#on-code", said: ".toast, #toast",
    seated: (p, name) => has(p, ".seats", name),
    async start(p, other) { await p.click('[data-on="start"]'); for (const q of [p, other]) await q.waitForSelector('.board[data-board="play"]'); },
    async finish(W, L, upto = 99) {
      const mine = (p, n) => p.waitForFunction((k) => { const c = CkApp.cur(); return c && c.st.moves.length === k && c.st.turn === c.my && !CkApp.ui.anim && !c.st.result; }, n);
      const n0 = await W.evaluate(() => CkApp.cur().st.moves.length);
      let turn = await W.evaluate(() => { const c = CkApp.cur(); return c.st.turn === c.my; });
      for (let n = n0; n < Math.min(upto, 99); n++, turn = !turn) {
        const p = turn ? W : L; await mine(p, n); await p.waitForTimeout(400);
        if (!turn && n >= n0 + 2) { // the loser resigns on their own turn
          await L.click('[data-act="menu"]'); await L.click('[data-m="resign"]'); await L.click('.confirm-back [data-c="yes"]');
          await Promise.all([W, L].map((q) => this.ended(q))); return;
        }
        await p.evaluate(() => { const c = CkApp.cur(), m = CkRules.legal(c.st)[0]; CkApp.onSquare(m.path[0]); CkApp.onSquare(m.path[m.path.length - 1]); });
      }
    },
    ended: (p) => p.waitForFunction(() => { const c = CkApp.cur(); return !!(c && c.st.result); }),
    async leave(p) { if (await p.$(".endcard [data-act=new]")) await p.click(".endcard [data-act=new]"); else { await p.click('[data-act="menu"]'); await p.click('[data-m="new"]'); await p.click('.confirm-back [data-c="yes"]'); } },
  },
};
