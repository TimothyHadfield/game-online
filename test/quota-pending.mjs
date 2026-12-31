// What does the REAL Firestore library do with a write the server refuses? A local stand-in server answers every write
// with one error code. No Firebase project, no emulator.   node quota-pending.mjs   (DEPS=<test folder with node_modules>)
// "resource-exhausted" (the daily limit is used up): commit() stays pending and the library sends it again by itself.
// "permission-denied": commit() rejects. online.js must cope with both.
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.env.DEPS || here, "x.js"));
const grpc = createRequire(require.resolve("firebase/package.json"))("@grpc/grpc-js");
const { initializeApp } = require("firebase/app");
const fs = require("firebase/firestore");
fs.setLogLevel(process.env.LOG || "silent");

let answer = 0, tries = 0;                // the grpc code to refuse with; 0 = save it
const raw = (b) => b;
const server = new grpc.Server();
server.addService({ Write: { path: "/google.firestore.v1.Firestore/Write", requestStream: true, responseStream: true, requestSerialize: raw, requestDeserialize: raw, responseSerialize: raw, responseDeserialize: raw } }, {
  Write(call) {
    let n = 0;
    call.on("error", () => {}); call.on("end", () => call.end());
    call.on("data", () => {
      if (++n === 1) { call.write(Buffer.from("120174", "hex")); return; }          // hello: a stream token
      tries++;
      if (answer) call.emit("error", { code: answer, details: "refused" });
      else call.write(Buffer.from("1201751a040a020801" + "22020801", "hex"));        // saved: one write result, commit time
    });
  },
});
// A transaction goes another way: one plain Commit request per try (this is how online.js says goodbye since 2026-12-31).
let commits = 0;
server.addService({ Commit: { path: "/google.firestore.v1.Firestore/Commit", requestStream: false, responseStream: false, requestSerialize: raw, requestDeserialize: raw, responseSerialize: raw, responseDeserialize: raw } }, {
  Commit(call, done) { commits++; if (answer) done({ code: answer, details: "refused" }); else done(null, Buffer.from("0a040a02080112020801", "hex")); },
});
const port = await new Promise((ok, no) => server.bindAsync("127.0.0.1:0", grpc.ServerCredentials.createInsecure(), (e, p) => (e ? no(e) : ok(p))));
server.start();

const save = (name) => {
  const db = fs.getFirestore(initializeApp({ projectId: "demo-x", apiKey: "x" }, name));
  fs.connectFirestoreEmulator(db, "127.0.0.1", port);
  const s = { state: "pending", at: Date.now() }, b = fs.writeBatch(db);
  b.set(fs.doc(db, "a", "b"), { x: 1 });
  b.commit().then(() => { s.state = "saved"; }, (e) => { s.state = e.code; }).finally(() => { s.ms = Date.now() - s.at; });
  return s;
};
const until = async (f, ms) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); };

console.log("firebase " + require("firebase/package.json").version);
answer = 7;
const no = save("denied"); await until(() => no.state !== "pending", 10000);
console.log(`permission-denied: ${no.state} after ${no.ms} ms`);
answer = 8; tries = 0;
const full = save("quota"); await until(() => full.state !== "pending", 25000);
const during = [full.state, tries];
console.log(`resource-exhausted: ${during[0]} after 25 s, sent ${during[1]} time(s) by the library itself`);
answer = 0; const t0 = Date.now(); await until(() => full.state !== "pending", 120000);
console.log(`the server accepts writes again: ${full.state} ${((Date.now() - t0) / 1000).toFixed(1)} s later`);
// The transaction: given up with the error, and nothing of it is sent later.
const goodbye = (name) => {
  const db = fs.getFirestore(initializeApp({ projectId: "demo-x", apiKey: "x" }, name)); fs.connectFirestoreEmulator(db, "127.0.0.1", port);
  const s = { state: "pending", at: Date.now() };
  fs.runTransaction(db, async (tx) => { tx.set(fs.doc(db, "a", "b"), { x: 1 }); }).then(() => { s.state = "saved"; }, (e) => { s.state = e.code; }).finally(() => { s.ms = Date.now() - s.at; });
  return s;
};
answer = 8; commits = 0;
const tx = goodbye("tx"); await until(() => tx.state !== "pending", 60000);
const sent = commits; answer = 0; await until(() => false, 15000);
console.log(`a transaction, resource-exhausted: ${tx.state} after ${tx.ms} ms and ${sent} tries; sent ${commits - sent} time(s) in the 15 s after`);
const fine = goodbye("tx2"); await until(() => fine.state !== "pending", 10000);
server.forceShutdown();
assert.equal(tx.state, "resource-exhausted"); assert.equal(commits - sent, 1, "only the new one"); assert.equal(fine.state, "saved");
assert.equal(no.state, "permission-denied");
assert.equal(during[0], "pending"); assert.ok(during[1] >= 1);
assert.equal(full.state, "saved");
console.log("quota-pending: 4 passed");
process.exit(0);
