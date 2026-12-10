// Browser: ricarica vera (localStorage di Chromium) e chiusura simulata (il disco resta, localStorage no).
import fs from "fs";
const [port = "9445"] = process.argv.slice(2);
const outDir = process.env.ARTIFACT_DIR || "/tmp";
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = list.find((t) => t.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = {};
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
};
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true });
  return r.result?.exceptionDetails ? "ERR " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || "").slice(0, 500) : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info) => { results.push((cond ? "PASS " : "FAIL ") + name + (info !== undefined ? "  → " + JSON.stringify(info) : "")); };
await send("Runtime.enable");
await send("Page.enable");
const waitFor = async (x, ms = 20000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await ev(x);
    if (v && !String(v).startsWith("ERR")) return v;
    await sleep(200);
  }
  return false;
};
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  const file = outDir + "/" + name + ".png";
  fs.writeFileSync(file, Buffer.from(r.result.data, "base64"));
  return file;
}

await waitFor("window.Mly && Mly.ui && Mly.version");
ok("versione 0.3.13", await ev("Mly.version") === "0.3.13", await ev("Mly.version"));

const seed = `(() => {
  Mly.memory.library = [{ id: "1|/reload", sourceId: "1", link: "/reload", name: "TITOLO-RELOAD", categories: [], addedAt: 1 }];
  Mly.memory.history = [{ id: "1|/ep", sourceId: "1", episodeUrl: "/ep", title: "STORIA-RELOAD", episodeName: "Ep. 2", positionMs: 90000, durationMs: 1200000, seriesLink: "/reload" }];
  Mly.memory.progress = { "1|/reload": { watched: {}, positionMs: 90000, episodeUrl: "/ep", positions: { "/ep": { positionMs: 90000, durationMs: 1200000 } } } };
  Mly.db.saveLibrary();
  Mly.db.saveHistory();
  Mly.db.saveProgress();
  return Mly.memory.library[0].name;
})()`;
ok("scrittura prima della ricarica", await ev(seed) === "TITOLO-RELOAD", await ev("Mly.memory.library.map(x=>x.name).join(',')"));
await ev("Mly.ui.selectTab('history', true); 1");
await sleep(200);
await ev("Mly.ui.selectTab('library', true); 1");
await sleep(400);
ok("in sessione la libreria è a schermo", String(await ev("document.getElementById('stage').innerText")).includes("TITOLO-RELOAD"));

await send("Page.reload", { ignoreCache: true });
// Mly.memory esiste già mentre init è a metà: si aspetta Mly.ui, che parte solo a init finito.
ok("dopo la ricarica vera libreria e cronologia ci sono", await waitFor("window.Mly && Mly.ui && Mly.memory.library.some(x => x.name==='TITOLO-RELOAD') && Mly.memory.history.some(x => x.title==='STORIA-RELOAD' && x.positionMs===90000)") === true);
await ev("Mly.ui.selectTab('history', true); 1");
await sleep(300);
await ev("Mly.ui.selectTab('library', true); 1");
await sleep(500);
ok("dopo la ricarica vera il titolo è a schermo", String(await ev("document.getElementById('stage').innerText")).includes("TITOLO-RELOAD"));
await shot("libreria_dopo_ricarica");

const installFs = `(() => {
  window.__disk = {};
  window.tizen = window.tizen || {};
  window.tizen.filesystem = {
    openFile(path, mode) {
      if (mode === "r") {
        if (!Object.prototype.hasOwnProperty.call(window.__disk, path)) throw new Error("NotFoundError");
        const data = window.__disk[path];
        return { readString() { return data; }, close() {} };
      }
      window.__disk[path] = "";
      let buf = "";
      return {
        writeString(s) { buf += String(s); return String(s).length; },
        sync() { window.__disk[path] = buf; },
        close() { window.__disk[path] = buf; },
      };
    },
  };
  Mly.memory.library = [{ id: "1|/tizen", sourceId: "1", link: "/tizen", name: "TITOLO-TIZEN", categories: [], addedAt: 2 }];
  Mly.memory.history = [{ id: "1|/ep2", sourceId: "1", episodeUrl: "/ep2", title: "STORIA-TIZEN", episodeName: "Ep. 4", positionMs: 15000, durationMs: 800000, seriesLink: "/tizen" }];
  Mly.memory.progress = { "1|/tizen": { watched: { "/ep1": true }, positionMs: 15000, episodeUrl: "/ep2" } };
  Mly.memory.settings.lang = "it";
  Mly.memory.extensions = Object.assign({}, Mly.memory.extensions, { "1": { id: 1, name: "Prova", isNsfw: false } });
  Mly.memory.codes = Object.assign({}, Mly.memory.codes, { "1": "class DefaultExtension {}" });
  Mly.db.saveExtensions();
  Mly.db.saveLibrary();
  Mly.db.saveHistory();
  Mly.db.saveProgress();
  const slot = window.__disk["wgt-private/mly/state.slot"];
  const raw = window.__disk["wgt-private/mly/state-" + slot + ".json"];
  return raw && raw.includes("TITOLO-TIZEN") && raw.includes("STORIA-TIZEN");
})()`;
ok("chiusura simulata: i dati sono sul file prima del ritorno", await ev(installFs) === true, await ev("Object.keys(window.__disk||{})"));

const wipe = `(() => new Promise((resolve) => {
  localStorage.clear();
  const req = indexedDB.open("mangayomi", 1);
  req.onerror = () => resolve("open-err");
  req.onsuccess = () => {
    try {
      const tx = req.result.transaction("kv", "readwrite");
      tx.objectStore("kv").put([{ id: "9|/vecchio", sourceId: "9", link: "/vecchio", name: "TITOLO-IDB" }], "library");
      tx.oncomplete = () => resolve("ok");
      tx.onerror = () => resolve("tx-err");
    } catch (e) { resolve("tx-throw"); }
  };
}))()`;
ok("web storage svuotato e IndexedDB con un titolo diverso", await ev(wipe) === "ok");
ok("init rilegge il file, non il titolo messo in IndexedDB", await ev("(async () => { await Mly.db.init(); return Mly.memory.library.map(x => x.name).join(','); })()") === "TITOLO-TIZEN");
ok("cronologia e punto di visione riletti dal file", await ev("Mly.memory.history[0].title === 'STORIA-TIZEN' && Mly.memory.progress['1|/tizen'].positionMs === 15000 && Mly.memory.codes['1'].includes('DefaultExtension')") === true);
await ev("Mly.ui.selectTab('history', true); 1");
await sleep(400);
ok("cronologia a schermo dopo la chiusura simulata", String(await ev("document.getElementById('stage').innerText")).includes("STORIA-TIZEN"));
await shot("cronologia_dopo_chiusura");
await ev("Mly.ui.selectTab('library', true); 1");
await sleep(400);
ok("libreria a schermo dopo la chiusura simulata", String(await ev("document.getElementById('stage').innerText")).includes("TITOLO-TIZEN") && !String(await ev("document.getElementById('stage').innerText")).includes("TITOLO-IDB"));
await shot("libreria_dopo_chiusura");
await ev("Mly.ui.selectTab('more', true); 1");
await sleep(300);
ok("Altro mostra la versione 0.3.13", String(await ev("document.getElementById('stage').innerText")).includes("0.3.13"));
await shot("versione_altro");

console.log(results.join("\n"));
ws.close();
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
