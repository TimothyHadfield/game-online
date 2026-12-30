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
const HOST = process.env.EMU_HOST || "localhost"; // the profile's emulator host, see serve()
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".html": "text/html" };

/** dirs: { "connect-four": folder, "": hub folder }. swap: { "connect-four": another online.js }. Returns { url(name), close }. */
export function serve(dirs, port, { code = "", swap = {} } = {}) {
  const server = http.createServer((q, r) => {
    const p = decodeURIComponent(new URL(q.url, "http://x").pathname).slice(1), top = p.split("/")[0];
    const name = top in dirs && top ? top : "", root = dirs[name];
    let f = root && path.join(root, name ? p.slice(name.length + 1) : p);
    if (f && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!f || !fs.existsSync(f) || path.basename(f) === "sw.js") { r.writeHead(404); r.end(); return; }
    let body = fs.readFileSync(path.basename(f) === "online.js" && swap[name] || f);
    if (path.basename(f) === "online.js") {
      let t = body.toString("utf8").replace("emulator = null", 'emulator = { host: "127.0.0.1", authPort: 9190, firestorePort: 8090 }');
      if (code) t = t.replace(/function newCode\(.*\{/, (m) => m + ` return "${code}";`);
      body = t;
    }
    // the kit reads ?emu= when it loads Firebase; Battleship has cleaned the address by then
    if (path.basename(f) === "profile.js") body = body.toString("utf8").replace("cuser = null, emu = null;", `cuser = null, emu = { host: "${HOST}", authPort: 9190, firestorePort: 8090 };`);
    r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
    r.end(body);
  }).listen(port);
  // the profile's Firebase goes by another host name than the room's: WebKit allows six connections per host, and two
  // apps' long polls on the HTTP/1.1 emulator can use them all (the real servers are HTTP/2, one connection each)
  return { url: (n = "") => `http://127.0.0.1:${port}/${n ? n + "/" : ""}?emu=${EMU.replace("127.0.0.1", HOST)}`, close: () => server.close() };
}

export const errs = [], pages = [];
const open = [];
/** One player: their own browser. phone = 393 px iPhone, else a laptop. */
export async function player(name, { phone = true, local = {} } = {}) {
  const br = await pw[process.env.ENGINE || "webkit"].launch(); open.push(br);
  const ctx = await br.newContext(phone ? { ...pw.devices["iPhone 15"], viewport: { width: 393, height: 659 } } : { viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((d) => { if (!sessionStorage.seeded) { sessionStorage.seeded = 1; for (const k in d) if (localStorage[k] == null) localStorage[k] = d[k]; } }, local);
  // the share sheet: remember what was shared
  await ctx.addInitScript(() => { navigator.share = (o) => { window.__shared = o; return Promise.resolve(); }; });
  // a toast lasts 3 s, a busy laptop looks away for longer: keep what was said
  await ctx.addInitScript(() => { window.__said = []; setInterval(() => document.querySelectorAll(".toast, #toast").forEach((e) => { const t = e.textContent.trim(); if (t && __said[__said.length - 1] !== t) __said.push(t); }), 100); });
  const p = await ctx.newPage(); p.setDefaultTimeout(60000); pages.push(p);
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
    helped: (p) => p.isVisible("#bHint"), closed: "#pmatch",
    ask: (p) => p.click("#bLeave"),
  },
  checkers: {
    async home(p) { await p.waitForSelector("#v-play *"); await p.evaluate(() => { window.COACH && COACH.closeOffer(); }); if (!(await p.$("#on-name"))) await p.click('[data-on="open"]'); },
    async create(p, name) { await this.home(p); await p.fill("#on-name", name); await p.click('[data-on="create"]'); await p.waitForSelector(".code-big"); return (await p.textContent(".code-big")).trim(); },
    async join(p, code, name) { await this.home(p); await p.fill("#on-name", name); await p.fill("#on-code", code); await p.click('[data-on="join"]'); },
    invite: '[data-on="invite"]', form: "#on-code", said: ".toast, #toast", line: "#pmatch", closed: ".toast, #toast", left: ".toast, #toast",
    helped: (p) => p.evaluate(() => !!document.querySelector(".evalbar:not(.off)")),
    async ask(p) { await p.click('[data-act="menu"]'); await p.click('[data-m="new"]'); },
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
  stratego: {
    async home(p) { await p.waitForFunction(() => window.__strat && document.querySelector("#v-play *")); await p.evaluate(() => { window.COACH && COACH.closeOffer(); }); await p.click('#v-play [data-seg="mode"] [data-val="online"]'); await p.waitForSelector("#on-name"); },
    async create(p, name) { await this.home(p); await p.fill("#on-name", name); await p.click('[data-a="create"]'); await has(p, ".code-big", "^[A-Z0-9]{2,8}$"); return (await p.textContent(".code-big")).trim(); },
    async join(p, code, name) { await this.home(p); await p.fill("#on-name", name); await p.fill("#on-code", code); await p.click('[data-a="join"]'); },
    line: "#pmatch", closed: ".toast, #toast", left: ".toast, #toast",
    helped: (p) => p.evaluate(() => [...document.querySelectorAll('[data-a="hint"], [data-a="odds"]')].some((b) => b.offsetWidth > 0)),
    ask: (p) => p.click('.gacts [data-a="leave"]'), leave: (p) => p.click('.gacts [data-a="leave"]'),
    seated: (p, name) => has(p, ".seats", name),
    async start(p, other) {
      await p.click('[data-a="startroom"]');
      for (const q of [p, other]) { await q.click('.gacts [data-a="ready"]'); await q.waitForTimeout(700); }
      for (const q of [p, other]) await q.waitForFunction(() => __strat.snap().pub.phase === "play");
    },
    async finish(W, L) { // both move a few times, then the loser resigns on their own turn
      for (let n = 0; ; n++) {
        const p = await Promise.race([W, L].map((q) => q.waitForFunction((k) => { const s = typeof __strat !== "undefined" && __strat.snap(); /* the loser of the race keeps asking after a reload */ return !!s && s.myTurn && s.pub.hist.length === k; }, n).then(() => q)));
        await p.waitForTimeout(600);
        if (p === L && n >= 2) { await L.click('.gacts [data-a="resign"]'); await L.click('.confirm-back [data-a="yes"]'); break; }
        const [f, t] = await p.evaluate(() => { const m = __strat.legal()[0]; return [m[0], m[1]]; });
        await p.evaluate(([a, b]) => { __strat.act({ type: "move", from: a, to: b }); }, [f, t]);
      }
      await Promise.all([W, L].map((q) => this.ended(q)));
    },
    ended: (p) => p.waitForFunction(() => { const s = window.__strat && __strat.snap(); return !!(s && s.pub && s.pub.result); }),
  },
  battleship: {
    async home(p) { await p.waitForFunction(() => window.BSApp && document.querySelector("#info *")); await p.evaluate(() => { window.COACH && COACH.closeOffer(); }); await p.click('[data-act="newsheet"]'); await p.click('[data-opp="online"]'); await p.waitForSelector("#netName"); },
    async create(p, name) { await this.home(p); await p.fill("#netName", name); await p.click('[data-act="create"]'); await has(p, "#sheet .code", "^[A-Z0-9]{2,8}$"); return (await p.textContent("#sheet .code")).trim(); },
    async join(p, code, name) { await this.home(p); await p.fill("#netName", name); await p.fill("#netCode", code); await p.click('[data-act="join"]'); },
    line: "#pmatch", closed: "#toast", left: "#toast",
    helped: (p) => p.evaluate(() => [...document.querySelectorAll('[data-act="best"], #info .tog')].some((b) => b.offsetWidth > 0)),
    async ask(p) { await p.click((await p.isVisible('#sheet [data-act="leave"]')) ? '#sheet [data-act="leave"]' : '#info [data-act="leave"]'); },
    seated: (p, name) => has(p, "#sheet", name),
    async start(p, other) {
      await p.click('[data-act="ostart"]');
      for (const q of [p, other]) await q.click('[data-act="ready"]');
      for (const q of [p, other]) await q.waitForFunction(() => BSApp.P.snap.pub.phase === "fire");
    },
    async finish(W, L) { // W knows where L's ships are; L hits nothing
      const ships = (p) => p.evaluate(() => BSApp.P.snap.mine.ships.flat());
      const aim = await ships(L), safe = new Set(await ships(W)), miss = Array.from({ length: 100 }, (_, c) => c).filter((c) => !safe.has(c));
      let i = 0, j = 0, turn = await W.evaluate(() => BSApp.P.snap.pub.turn === BSApp.P.snap.mySeat);
      for (let n = 0; i < aim.length; n++, turn = !turn) {
        const p = turn ? W : L;
        await p.waitForFunction((k) => { const s = BSApp.P.snap; return s.pub.phase === "fire" && s.myTurn && s.pub.shots[0].length + s.pub.shots[1].length === k; }, n);
        await p.click(`#bigGrid .cell[data-c="${turn ? aim[i++] : miss[j++]}"]`); await p.click('[data-act="fire"]');
      }
      await Promise.all([W, L].map((q) => this.ended(q)));
    },
    ended: (p) => p.waitForFunction(() => { const s = window.BSApp && BSApp.P.snap; return !!(s && s.pub && s.pub.phase === "over"); }),
  },
};
