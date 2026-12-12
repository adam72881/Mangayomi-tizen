/* Libreria, cronologia, progressi, impostazioni, estensioni.
   Su Tizen localStorage e IndexedDB restano nella RAM del processo: setItem
   riesce e l'app li vede finché è aperta, ma exit() (o lo spegnimento) uccide
   il processo prima del flush su disco. Alla riapertura le chiavi non ci sono.
   Il file in wgt-private, chiuso con close()/sync(), è quello che Samsung
   garantisce scritto sul disco anche se il processo muore subito dopo.
   I dati già finiti su localStorage o IndexedDB si importano al primo avvio. */
(function () {
  const Mly = (window.Mly = window.Mly || {});
  const LS = {
    settings: "mly.settings",
    extensions: "mly.extensions",
    prefs: "mly.prefs",
    strings: "mly.strings",
    library: "mly.library",
    history: "mly.history",
    updates: "mly.updates",
    progress: "mly.progress",
    codes: "mly.codes",
  };
  const DIR = "wgt-private/mly";
  const memory = {
    settings: {},
    extensions: {},
    codes: {},
    prefs: {},
    strings: {},
    library: [],
    history: [],
    updates: [],
    progress: {},
    meta: { lastAutoUpdate: 0 },
  };
  const DEFAULTS = {
    repoUrl: "https://raw.githubusercontent.com/adam72881/mangayomi-anime-extensions/main/anime_index.json",
    // Più repository di estensioni, come in Mangayomi. repoUrl resta per le installazioni vecchie.
    repoUrls: ["https://raw.githubusercontent.com/adam72881/mangayomi-anime-extensions/main/anime_index.json"],
    // "auto" = lingua di sistema della TV; oppure "it" / "en" scelti in Altro › Lingua.
    lang: "auto",
    // Cookie dei siti gestiti dal motore della TV (credentials: "include"): così i login fatti
    // dalle estensioni (PMVHaven, HypnoTube…) possono restare validi. Sperimentale.
    siteCookies: true,
    // Copertine per riga nelle griglie: 0 = automatico come Mangayomi (max 150 dp), oppure 4–10.
    gridCols: 0,
    useAvPlay: false,
    categories: [],
  };

  let loaded = false;
  let ready = false;
  let revState = 0;
  let revCodes = 0;
  let revStrings = 0;
  let stringsJson = null;
  let stringsOnFile = false;
  let stringsTimer = 0;
  let codesReady = Promise.resolve();
  let codesJson = null;
  let codesOnFile = false;
  let dbp = null;

  function readStored(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw == null) return undefined;
      return JSON.parse(raw);
    } catch (e) {
      return undefined;
    }
  }
  function codesAreDurable() {
    return codesOnFile || !!readSlot("codes");
  }
  function writeJson(key, value) {
    let text;
    try { text = JSON.stringify(value); }
    catch (e) { return false; }
    try {
      localStorage.setItem(key, text);
      return true;
    } catch (e) {
      // Il tetto di localStorage è 5 MB. Il codice delle estensioni lo riempie
      // e le scritture successive falliscono in silenzio: si liberano solo se
      // una copia su file c'è già.
      if (key !== LS.codes && codesAreDurable()) {
        try { localStorage.removeItem(LS.codes); } catch (e2) {}
        try {
          localStorage.setItem(key, text);
          return true;
        } catch (e3) {}
      }
      return false;
    }
  }
  function note(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (e) {}
  }
  function lsStamp(key) {
    try {
      const n = Number(localStorage.getItem(key));
      return n > 0 ? n : 0;
    } catch (e) {
      return 0;
    }
  }

  function idb() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        try {
          if (typeof indexedDB === "undefined" || !indexedDB.open) {
            reject(new Error("IndexedDB unavailable"));
            return;
          }
          const req = indexedDB.open("mangayomi", 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv");
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error || new Error("IndexedDB unavailable"));
        } catch (e) {
          reject(e);
        }
      });
      dbp.catch(() => { dbp = null; });
    }
    return dbp;
  }
  function idbGet(key) {
    return idb().then((db) => new Promise((resolve) => {
      try {
        const tx = db.transaction("kv", "readonly");
        const req = tx.objectStore("kv").get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch (e) {
        resolve(undefined);
      }
    })).catch(() => undefined);
  }
  function idbSet(key, value) {
    return idb().then((db) => new Promise((resolve) => {
      try {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) {
        resolve(false);
      }
    })).catch(() => false);
  }

  function tizenFs() {
    try {
      const root = typeof window !== "undefined" ? window : globalThis;
      const fs = root.tizen && root.tizen.filesystem;
      if (fs && typeof fs.openFile === "function") return fs;
    } catch (e) {}
    return null;
  }
  function fileRead(path) {
    const fs = tizenFs();
    if (!fs) return null;
    let handle = null;
    try {
      handle = fs.openFile(path, "r");
      const text = handle.readString();
      handle.close();
      handle = null;
      return text == null ? null : String(text);
    } catch (e) {
      try { if (handle) handle.close(); } catch (e2) {}
      return null;
    }
  }
  function fileWrite(path, text) {
    const fs = tizenFs();
    if (!fs) return false;
    let handle = null;
    try {
      // "w" tronca il file all'apertura: si scrive sempre sullo slot non attivo,
      // e il puntatore si aggiorna solo dopo close(), che sincronizza il disco.
      handle = fs.openFile(path, "w", true);
      handle.writeString(text);
      // close() è già il flush sul disco. sync() prima di close() lo faceva due volte
      // e bloccava il telecomando per tutta la scrittura.
      handle.close();
      handle = null;
      return true;
    } catch (e) {
      try { if (handle) handle.close(); } catch (e2) {}
      return false;
    }
  }
  function pointerOf(kind) {
    const raw = fileRead(DIR + "/" + kind + ".slot");
    if (raw == null) return null;
    const t = String(raw).trim();
    return t === "0" || t === "1" ? t : null;
  }
  function readSlot(kind) {
    if (!tizenFs()) return null;
    const prefer = pointerOf(kind);
    const found = [];
    for (let i = 0; i < 2; i++) {
      const s = String(i);
      const raw = fileRead(DIR + "/" + kind + "-" + s + ".json");
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") found.push({ s: s, parsed: parsed });
      } catch (e) {}
    }
    if (!found.length) return null;
    if (prefer) {
      for (let i = 0; i < found.length; i++) if (found[i].s === prefer) return found[i].parsed;
    }
    found.sort((a, b) => (Number(b.parsed.rev) || 0) - (Number(a.parsed.rev) || 0));
    return found[0].parsed;
  }
  function writeSlot(kind, extra, savedAt) {
    if (!tizenFs()) return false;
    const rev = (kind === "codes" ? revCodes : kind === "strings" ? revStrings : revState) + 1;
    const next = pointerOf(kind) === "0" ? "1" : "0";
    let json;
    try { json = JSON.stringify(Object.assign({ rev: rev, savedAt: savedAt }, extra)); }
    catch (e) { return false; }
    if (!fileWrite(DIR + "/" + kind + "-" + next + ".json", json)) return false;
    if (!fileWrite(DIR + "/" + kind + ".slot", next)) return false;
    if (kind === "codes") revCodes = rev;
    else if (kind === "strings") revStrings = rev;
    else revState = rev;
    return true;
  }

  function asObj(v) {
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  }
  function cleanHistory(list) {
    // "mly.history" della vecchia v0.1 aveva un'altra forma: si tengono solo le voci di questa app.
    return (Array.isArray(list) ? list : []).filter((h) => h && h.sourceId && h.episodeUrl && h.title);
  }
  function normalizeSettings() {
    memory.settings = Object.assign({}, DEFAULTS, memory.settings || {});
    if (!Array.isArray(memory.settings.repoUrls)) memory.settings.repoUrls = [memory.settings.repoUrl || DEFAULTS.repoUrl];
    else memory.settings.repoUrls = memory.settings.repoUrls.slice();
  }
  function currentStamp() {
    return Math.max(lsStamp("mly.lastAutoUpdate"), Number(memory.meta.lastAutoUpdate) || 0);
  }
  function restoreStamp() {
    if (!memory.meta.lastAutoUpdate) return;
    try {
      if (!localStorage.getItem("mly.lastAutoUpdate")) {
        localStorage.setItem("mly.lastAutoUpdate", String(memory.meta.lastAutoUpdate));
      }
    } catch (e) {}
  }
  function applyState(data) {
    memory.settings = asObj(data && data.settings);
    normalizeSettings();
    memory.extensions = asObj(data && data.extensions);
    memory.prefs = asObj(data && data.prefs);
    memory.strings = asObj(data && data.strings);
    memory.library = data && Array.isArray(data.library) ? data.library : [];
    memory.history = cleanHistory(data && data.history);
    memory.updates = data && Array.isArray(data.updates) ? data.updates : [];
    memory.progress = asObj(data && data.progress);
    memory.meta.lastAutoUpdate = Number(data && data.lastAutoUpdate) || 0;
    revState = Number(data && data.rev) || 0;
    restoreStamp();
  }
  async function pick(lsKey, idbKey) {
    const fromLs = readStored(lsKey);
    if (fromLs !== undefined) return fromLs;
    return idbGet(idbKey);
  }
  async function applyLegacy() {
    memory.settings = asObj(await pick(LS.settings, "settings"));
    normalizeSettings();
    memory.extensions = asObj(await pick(LS.extensions, "extensions"));
    memory.prefs = asObj(await pick(LS.prefs, "prefs"));
    memory.strings = asObj(await pick(LS.strings, "strings"));
    const library = await pick(LS.library, "library");
    memory.library = Array.isArray(library) ? library : [];
    memory.history = cleanHistory(await pick(LS.history, "history"));
    const updates = await pick(LS.updates, "updates");
    memory.updates = Array.isArray(updates) ? updates : [];
    memory.progress = asObj(await pick(LS.progress, "progress"));
    let stamp = lsStamp("mly.lastAutoUpdate");
    if (!stamp) stamp = Number(await idbGet("lastAutoUpdate")) || 0;
    memory.meta.lastAutoUpdate = stamp;
    restoreStamp();
  }

  function stateExtra() {
    return {
      settings: memory.settings,
      extensions: memory.extensions,
      prefs: memory.prefs,
      library: memory.library,
      history: memory.history,
      updates: memory.updates,
      progress: memory.progress,
      lastAutoUpdate: memory.meta.lastAutoUpdate || 0,
    };
  }
  function mirrorState() {
    const okLib = writeJson(LS.library, memory.library);
    const okHist = writeJson(LS.history, memory.history);
    const okProg = writeJson(LS.progress, memory.progress);
    const okSet = writeJson(LS.settings, memory.settings);
    writeJson(LS.extensions, memory.extensions);
    writeJson(LS.prefs, memory.prefs);
    writeJson(LS.strings, memory.strings);
    writeJson(LS.updates, memory.updates);
    idbSet("library", memory.library);
    idbSet("history", memory.history);
    idbSet("progress", memory.progress);
    idbSet("settings", memory.settings);
    idbSet("extensions", memory.extensions);
    idbSet("prefs", memory.prefs);
    idbSet("strings", memory.strings);
    idbSet("updates", memory.updates);
    if (memory.meta.lastAutoUpdate) {
      note("mly.lastAutoUpdate", memory.meta.lastAutoUpdate);
      idbSet("lastAutoUpdate", memory.meta.lastAutoUpdate);
    }
    return okLib && okHist && okProg && okSet;
  }
  function writeStringsNow() {
    if (!loaded) return false;
    let body;
    try { body = JSON.stringify(memory.strings || {}); }
    catch (e) { return false; }
    if (stringsOnFile && body === stringsJson) return true;
    const savedAt = Date.now();
    const ok = writeSlot("strings", { strings: memory.strings || {} }, savedAt);
    if (ok) {
      stringsJson = body;
      stringsOnFile = true;
      return true;
    }
    return writeJson(LS.strings, memory.strings || {});
  }
  function loadStringsFile() {
    const file = readSlot("strings");
    if (!file || !plainObj(file.strings)) return false;
    memory.strings = file.strings;
    revStrings = Number(file.rev) || 0;
    try { stringsJson = JSON.stringify(memory.strings); } catch (e) { stringsJson = null; }
    stringsOnFile = true;
    return true;
  }
  function writeState() {
    if (!loaded) return false;
    if (!stringsOnFile && memory.strings && Object.keys(memory.strings).length) writeStringsNow();
    memory.meta.lastAutoUpdate = currentStamp();
    const savedAt = Date.now();
    const ok = writeSlot("state", stateExtra(), savedAt);
    // Il file è la copia che resta dopo la chiusura. localStorage e IndexedDB
    // si riscrivono solo se il file non c'è: prima partivano tutti e tre a ogni
    // tocco e bloccavano il thread principale.
    if (ok) {
      note("mly.savedAt", savedAt);
      return true;
    }
    const mirrored = mirrorState();
    if (mirrored) note("mly.savedAt", savedAt + 1);
    return false;
  }
  function writeCodes() {
    if (!loaded) return false;
    let body;
    try { body = JSON.stringify(memory.codes || {}); }
    catch (e) { return false; }
    if (codesOnFile && body === codesJson) return true;
    const savedAt = Date.now();
    const ok = writeSlot("codes", { codes: memory.codes || {} }, savedAt);
    if (ok) {
      codesJson = body;
      codesOnFile = true;
      try { localStorage.removeItem(LS.codes); } catch (e) {}
      note("mly.codesSavedAt", savedAt);
    } else if (writeJson(LS.codes, memory.codes || {})) {
      codesJson = body;
      codesOnFile = false;
      note("mly.codesSavedAt", savedAt + 1);
    }
    idbSet("codes", memory.codes || {});
    return ok;
  }
  function plainObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  async function loadCodes() {
    const file = readSlot("codes");
    const fileAt = file && Number(file.savedAt) || 0;
    // Il codice va sul file prima del resto: altrimenti riempie i 5 MB di
    // localStorage e la copia di libreria e cronologia non ci sta.
    if (file && plainObj(file.codes) && fileAt >= lsStamp("mly.codesSavedAt")) {
      memory.codes = file.codes;
      revCodes = Number(file.rev) || 0;
      try { codesJson = JSON.stringify(memory.codes); } catch (e) { codesJson = null; }
      codesOnFile = true;
      return;
    }
    let codes = readStored(LS.codes);
    if (codes === undefined) codes = await idbGet("codes");
    memory.codes = asObj(codes);
    writeCodes();
  }

  async function init() {
    const file = readSlot("state");
    const fileAt = file && Number(file.savedAt) || 0;
    const useFile = !!(file && fileAt >= lsStamp("mly.savedAt"));
    if (useFile) applyState(file);
    else await applyLegacy();
    loadStringsFile();
    loaded = true;
    if (!useFile) {
      writeStringsNow();
      writeState();
    }
    ready = true;
    // Il codice delle estensioni è il file grosso: nella pagina si legge dopo
    // la prima schermata. Nei test, senza document.getElementById, si aspetta.
    if (typeof document !== "undefined" && typeof document.getElementById === "function") {
      codesReady = new Promise((resolve) => {
        setTimeout(() => { Promise.resolve(loadCodes()).then(() => resolve(), () => resolve()); }, 0);
      });
    } else {
      await loadCodes();
    }
    return memory;
  }
  function flush() {
    if (!ready) return false;
    if (stringsTimer) { clearTimeout(stringsTimer); stringsTimer = 0; writeStringsNow(); }
    const stateOk = writeState();
    const codesOk = writeCodes();
    return stateOk && codesOk;
  }
  function saveStrings() {
    if (!loaded) return false;
    if (typeof setTimeout !== "function") return writeStringsNow();
    clearTimeout(stringsTimer);
    stringsTimer = setTimeout(() => { stringsTimer = 0; writeStringsNow(); }, 200);
    return true;
  }

  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", () => {
      try { if (document.hidden) flush(); } catch (e) {}
    });
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("pagehide", () => { try { flush(); } catch (e) {} });
  }

  Mly.db = {
    memory: memory,
    init: init,
    flush: flush,
    saveSettings: function () { writeState(); },
    saveExtensions: function () { writeCodes(); writeStringsNow(); writeState(); },
    savePrefs: function () { writeState(); },
    saveStrings: function () { return saveStrings(); },
    whenCodes: function () { return codesReady; },
    saveLibrary: function () { writeState(); },
    saveHistory: function () { writeState(); },
    saveUpdates: function () { writeState(); },
    saveProgress: function () { writeState(); },
  };
  Mly.memory = memory;
})();
