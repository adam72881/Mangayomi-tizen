// Simula il disco della TV: localStorage si perde alla chiusura, il file resta solo dopo close().
import fs from "fs";
import vm from "vm";
import path from "path";
import { fileURLToPath } from "url";

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../js/storage.js"), "utf8");
const results = [];
const ok = (name, cond, info) => {
  results.push((cond ? "PASS " : "FAIL ") + name + (info !== undefined ? "  → " + JSON.stringify(info) : ""));
};

function makeLS(map, opts = {}) {
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      if (opts.throwSet) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      map.set(String(k), String(v));
    },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
  };
}
function makeIDB(store) {
  return {
    open() {
      const req = {};
      const db = {
        objectStoreNames: { contains(name) { return name === "kv"; } },
        transaction() {
          const tx = {
            objectStore() {
              return {
                get(key) {
                  const r = {};
                  queueMicrotask(() => {
                    r.result = store.has(key) ? structuredClone(store.get(key)) : undefined;
                    if (r.onsuccess) r.onsuccess();
                  });
                  return r;
                },
                put(value, key) {
                  store.set(key, structuredClone(value));
                  return {};
                },
              };
            },
          };
          queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
          return tx;
        },
      };
      queueMicrotask(() => {
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}
function makeFs(disk, ctl) {
  return {
    openFile(filePath, mode) {
      if (mode === "r") {
        if (!Object.prototype.hasOwnProperty.call(disk, filePath)) throw new Error("NotFoundError");
        const data = disk[filePath];
        return { readString() { return data; }, close() {} };
      }
      // Come Tizen: "w" tronca subito. I byte restano solo dopo sync/close.
      disk[filePath] = "";
      if (ctl && ctl.fail === filePath) throw new Error("IOError");
      let buf = "";
      let open = true;
      return {
        writeString(s) {
          if (!open) throw new Error("closed");
          buf += String(s);
          return Buffer.byteLength(String(s));
        },
        sync() { if (open) disk[filePath] = buf; },
        close() { disk[filePath] = buf; open = false; },
      };
    },
  };
}
function boot(opts = {}) {
  const map = opts.ls || new Map();
  const disk = opts.disk || {};
  const localStorage = makeLS(map, opts.lsOpts || {});
  const document = { hidden: false, addEventListener() {} };
  const window = {
    localStorage,
    indexedDB: makeIDB(opts.idb || new Map()),
    addEventListener() {},
  };
  if (opts.tizen !== false) window.tizen = { filesystem: makeFs(disk, opts.ctl) };
  window.window = window;
  const context = {
    window, document, localStorage, indexedDB: window.indexedDB,
    console, queueMicrotask, setTimeout, clearTimeout,
    Promise, JSON, Object, Array, String, Number, Error, Date, Math,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(src, context, { filename: "js/storage.js" });
  return context.window.Mly;
}
function item(name) {
  return { id: "7|/" + name, sourceId: "7", link: "/" + name, name, categories: [], addedAt: 1 };
}
function active(disk, kind) {
  const slot = String(disk["wgt-private/mly/" + kind + ".slot"] || "").trim();
  const raw = disk["wgt-private/mly/" + kind + "-" + slot + ".json"];
  return raw ? JSON.parse(raw) : null;
}

const disk0 = {};
ok("flush prima di init non scrive un file vuoto", boot({ disk: disk0 }).db.flush() === false && Object.keys(disk0).length === 0);

{
  const disk = {};
  const ls = new Map();
  const m = boot({ disk, ls });
  await m.db.init();
  m.memory.settings.lang = "en";
  m.memory.settings.categories = ["Da vedere"];
  m.memory.extensions = { "7": { id: 7, name: "AnimeWorld", isNsfw: false } };
  m.memory.codes = { "7": "class DefaultExtension {}" };
  m.memory.prefs = { "7": { ordine: { listPreference: { valueIndex: 2 } } } };
  m.memory.strings = { "7": { cookie: "sessione" } };
  m.memory.library = [item("One Piece")];
  m.memory.history = [
    { id: "vecchia" },
    { id: "7|/ep", sourceId: "7", episodeUrl: "/ep", title: "One Piece", episodeName: "Ep. 3", positionMs: 125000, durationMs: 1400000, seriesLink: "/one" },
  ];
  m.memory.updates = [{ id: "u", sourceId: "7", seriesLink: "/one", episodeUrl: "/ep4", title: "One Piece" }];
  m.memory.progress = { "7|/one": { watched: { "/ep1": true }, positionMs: 125000, episodeUrl: "/ep", positions: { "/ep": { positionMs: 125000, durationMs: 1400000 } } } };
  ls.set("mly.lastAutoUpdate", "1700000000000");
  m.db.saveExtensions();
  const onDisk = active(disk, "state");
  const slot = disk["wgt-private/mly/state.slot"];
  ok("il salvataggio è sul disco prima che la funzione torni", !!(onDisk && onDisk.library && onDisk.library[0] && onDisk.library[0].name === "One Piece" && slot === "1"), slot);
  ok("il codice delle estensioni non resta nei 5 MB di localStorage", !ls.has("mly.codes"));
  const closed = boot({ disk, ls: new Map(), idb: new Map() });
  await closed.db.init();
  ok("dopo la chiusura: libreria", closed.memory.library.length === 1 && closed.memory.library[0].name === "One Piece");
  ok("dopo la chiusura: cronologia senza la voce vecchia", closed.memory.history.length === 1 && closed.memory.history[0].title === "One Piece" && closed.memory.history[0].positionMs === 125000);
  ok("dopo la chiusura: punto di visione", closed.memory.progress["7|/one"].positionMs === 125000 && closed.memory.progress["7|/one"].watched["/ep1"] === true);
  ok("dopo la chiusura: impostazioni", closed.memory.settings.lang === "en" && closed.memory.settings.categories[0] === "Da vedere");
  ok("dopo la chiusura: estensione e preferenze", closed.memory.extensions["7"].name === "AnimeWorld" && closed.memory.codes["7"].includes("DefaultExtension") && closed.memory.strings["7"].cookie === "sessione" && closed.memory.prefs["7"].ordine.listPreference.valueIndex === 2);
  ok("dopo la chiusura: aggiornamenti", closed.memory.updates.length === 1 && closed.memory.updates[0].episodeUrl === "/ep4");
  ok("dopo la chiusura: orario dell'aggiornamento automatico", closed.memory.meta.lastAutoUpdate === 1700000000000);
}

{
  const ls = new Map();
  const a = boot({ tizen: false, ls });
  await a.db.init();
  a.memory.library = [item("Browser")];
  a.memory.codes = { "1": "codice-browser" };
  a.db.saveExtensions();
  ok("senza Tizen la copia resta in localStorage", ls.has("mly.library") && ls.has("mly.codes"));
  const b = boot({ tizen: false, ls });
  await b.db.init();
  ok("senza Tizen la riapertura rilegge localStorage", b.memory.library[0].name === "Browser" && b.memory.codes["1"] === "codice-browser");
}

{
  const disk = {};
  const thrown = boot({ disk, lsOpts: { throwSet: true } });
  await thrown.db.init();
  thrown.memory.library = [item("Quota")];
  thrown.memory.history = [{ id: "h", sourceId: "9", episodeUrl: "/e", title: "Quota", episodeName: "Ep. 1", positionMs: 10, durationMs: 100 }];
  thrown.db.saveLibrary();
  thrown.db.saveHistory();
  const again = boot({ disk, ls: new Map() });
  await again.db.init();
  ok("se localStorage rifiuta la scrittura, il file basta", again.memory.library[0].name === "Quota" && again.memory.history[0].title === "Quota");
}

{
  const idb = new Map();
  idb.set("library", [item("Da IDB")]);
  idb.set("codes", { "3": "sorgente-idb" });
  idb.set("history", [{ sourceId: "3", episodeUrl: "/e", title: "Visto da IDB", episodeName: "Ep. 1" }]);
  idb.set("progress", { "3|/Da IDB": { positionMs: 5000, episodeUrl: "/e" } });
  idb.set("settings", { lang: "it", categories: ["Preferiti"] });
  const disk = {};
  const m = boot({ disk, idb, ls: new Map() });
  await m.db.init();
  ok("primo avvio: libreria e codice rimasti solo in IndexedDB", m.memory.library[0].name === "Da IDB" && m.memory.codes["3"] === "sorgente-idb");
  ok("primo avvio: cronologia e impostazioni da IndexedDB", m.memory.history[0].title === "Visto da IDB" && m.memory.settings.categories[0] === "Preferiti" && m.memory.progress["3|/Da IDB"].positionMs === 5000);
  const later = boot({ disk, idb: new Map(), ls: new Map() });
  await later.db.init();
  ok("dopo l'import, il file basta anche senza IndexedDB", later.memory.library[0].name === "Da IDB" && later.memory.codes["3"] === "sorgente-idb" && later.memory.history[0].title === "Visto da IDB");
}

{
  const idb = new Map();
  idb.set("library", [item("Non deve tornare")]);
  const ls = new Map();
  ls.set("mly.library", "[]");
  const m = boot({ idb, ls });
  await m.db.init();
  ok("una libreria svuotata non si ricostruisce da IndexedDB", m.memory.library.length === 0);
}

{
  const disk = {};
  const ls = new Map();
  const m = boot({ disk, ls });
  await m.db.init();
  m.memory.library = [item("File")];
  m.db.saveLibrary();
  ls.set("mly.library", JSON.stringify([item("Locale")]));
  ls.set("mly.savedAt", String(Date.now() + 100000));
  await m.db.init();
  ok("se il file non si era scritto, resta la copia più nuova di localStorage", m.memory.library[0].name === "Locale");
}

{
  const disk = {};
  const ls = new Map();
  const m = boot({ disk, ls });
  await m.db.init();
  m.memory.library = [item("Vecchio")];
  m.db.saveLibrary();
  const slot = String(disk["wgt-private/mly/state.slot"]).trim();
  const key = "wgt-private/mly/state-" + slot + ".json";
  const data = JSON.parse(disk[key]);
  data.library = [item("FileNuovo")];
  data.savedAt = Date.now() + 50000;
  disk[key] = JSON.stringify(data);
  await m.db.init();
  ok("il file più nuovo vince su localStorage rimasto indietro", m.memory.library[0].name === "FileNuovo");
}

{
  const disk = {};
  const ctl = {};
  const m = boot({ disk, ctl });
  await m.db.init();
  m.memory.library = [item("Salvato")];
  m.db.saveLibrary();
  ctl.fail = "wgt-private/mly/state-0.json";
  m.memory.library = [item("Interrotto")];
  m.db.saveLibrary();
  const again = boot({ disk, ls: new Map() });
  await again.db.init();
  ok("se la scrittura si interrompe, resta la copia precedente", again.memory.library[0].name === "Salvato", again.memory.library.map((x) => x.name));
}

{
  const disk = {};
  const m = boot({ disk });
  await m.db.init();
  m.memory.library = [item("Prima")];
  m.db.saveLibrary();
  m.memory.library = [item("Seconda")];
  m.db.saveLibrary();
  const slot = String(disk["wgt-private/mly/state.slot"]).trim();
  disk["wgt-private/mly/state-" + slot + ".json"] = "{";
  const again = boot({ disk, ls: new Map() });
  await again.db.init();
  ok("se la copia attiva è illeggibile, si usa l'altra", again.memory.library[0].name === "Prima", again.memory.library.map((x) => x.name));
}

console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
