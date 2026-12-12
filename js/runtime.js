/* Client, MProvider e SharedPreferences.
   fetch della TV non può impostare Cookie, Referer, Origin e User-Agent:
   quelli si tolgono. Se la risposta manca o è un rifiuto, la GET si riprova
   con il download nativo, che quegli header li manda. Nessun proxy di terzi.
   Non si aggira Cloudflare, anti-bot, paywall o verifica dell'età. */
(function () {
  const Mly = (window.Mly = window.Mly || {});
  const FORBIDDEN = /^(user-agent|referer|referrer|cookie|cookie2|host|origin|connection|content-length|accept-charset|accept-encoding|keep-alive|te|trailer|transfer-encoding|upgrade|via|dnt|expect|date)$/i;

  if (!String.prototype.substringAfter) {
    String.prototype.substringAfter = function (pattern) {
      const i = this.indexOf(pattern);
      return i === -1 ? this.substring(0) : this.substring(i + pattern.length);
    };
    String.prototype.substringAfterLast = function (pattern) { return this.split(pattern).pop(); };
    String.prototype.substringBefore = function (pattern) {
      const i = this.indexOf(pattern);
      return i === -1 ? this.substring(0) : this.substring(0, i);
    };
    String.prototype.substringBeforeLast = function (pattern) {
      const i = this.lastIndexOf(pattern);
      return i === -1 ? this.substring(0) : this.substring(0, i);
    };
    String.prototype.substringBetween = function (left, right) {
      const i = this.indexOf(left);
      if (i === -1) return "";
      const j = this.indexOf(right, i + left.length);
      return j === -1 ? "" : this.substring(i + left.length, j);
    };
  }

  const callState = { stripped: [], issue: "", issueDetail: "" };
  function beginCall() {
    callState.stripped = [];
    callState.issue = "";
    callState.issueDetail = "";
  }
  function noteIssue(kind, detail) {
    if (!callState.issue) {
      callState.issue = kind;
      callState.issueDetail = detail || "";
    }
  }
  function blockNote() {
    if (callState.issue === "cloudflare") {
      return "Il sito ha risposto con un controllo del browser. Aprilo con Web: la pagina gira in questa app, il controllo si completa come sul telefono e i cookie restano. Poi Indietro e Riprova.";
    }
    if (callState.issue === "age") {
      return "Il sito chiede la verifica dell'età. Aprilo con Web, completala nella pagina, poi Indietro e Riprova.";
    }
    if (callState.issue === "headers") {
      return "Questa sorgente imposta " + [...new Set(callState.stripped)].join(", ") + ". Il browser della TV non li manda su fetch: li manda il download della TV, se c'è.";
    }
    return "";
  }

  function splitHeaders(headers) {
    const ok = {};
    const stripped = [];
    if (headers) {
      Object.keys(headers).forEach((k) => {
        if (headers[k] == null) return;
        if (FORBIDDEN.test(k) || /^(proxy-|sec-)/i.test(k)) stripped.push(k);
        else ok[k] = String(headers[k]);
      });
    }
    return { ok, stripped };
  }

  function detectIssue(status, body, stripped) {
    const text = String(body || "").slice(0, 200000);
    const title = ((text.match(/<title[^>]*>([^<]{0,180})/i) || [])[1] || "").trim();
    const head = (title + "\n" + text.slice(0, 5000)).toLowerCase();
    if (/just a moment|attention required|cf-browser-verification|cf-chl|checking your browser|verify you are human/.test(head)) {
      noteIssue("cloudflare", title);
      return;
    }
    if ((status >= 400 || /verify your age|age verification/.test(title.toLowerCase())) &&
        /verify your age|age verification|yoti|agekey|visitors in italy/.test(head)) {
      noteIssue("age", title);
      return;
    }
    if (stripped.length && status >= 400) noteIssue("headers");
  }

  function headerMap(response) {
    const map = {};
    response.headers.forEach((value, key) => { map[key.toLowerCase()] = value; });
    if (response.headers.getSetCookie) {
      const cookies = response.headers.getSetCookie();
      if (cookies && cookies.length) map["set-cookie"] = cookies.join(", ");
    }
    return map;
  }

  // Siti per cui la richiesta con i cookie fallisce (es. CORS con "*"): lì si torna a "omit".
  const noCookieHosts = {};
  function hostOf(u) { try { return new URL(u).host; } catch (e) { return ""; } }
  // Chaturbate tiene la verifica e il login in cookie SameSite=None. Se una
  // richiesta fallisce non si passa a "omit": senza quei cookie l'elenco non arriva.
  function keepCookies(url) {
    return /(^|\.)chaturbate\.com$/i.test(hostOf(url));
  }

  async function http(method, url, headers, body, options) {
    const follow = !options || options.followRedirects !== false;
    const split = splitHeaders(headers);
    if (split.stripped.length) callState.stripped.push(...split.stripped);
    const withCookies = (keepCookies(url) || !!(Mly.memory && Mly.memory.settings && Mly.memory.settings.siteCookies)) && !noCookieHosts[hostOf(url)];
    const init = { method, headers: split.ok, redirect: follow ? "follow" : "manual", credentials: withCookies ? "include" : "omit" };
    if (method !== "GET" && method !== "HEAD" && body != null) {
      const ctypeKey = Object.keys(split.ok).find((k) => k.toLowerCase() === "content-type");
      const ctype = ctypeKey ? split.ok[ctypeKey].toLowerCase() : "";
      if (typeof body === "string") init.body = body;
      else if (ctype.includes("application/json")) init.body = JSON.stringify(body);
      else if (typeof body === "object") {
        const form = new URLSearchParams();
        Object.keys(body).forEach((k) => form.append(k, body[k] == null ? "" : String(body[k])));
        init.body = form.toString();
        if (!ctypeKey) init.headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    init.signal = ctrl.signal;
    let response;
    try {
      try {
        response = await fetch(url, init);
      } catch (first) {
        if (!withCookies || keepCookies(url) || (first && first.name === "AbortError")) throw first;
        // Con i cookie la richiesta è stata rifiutata: si riprova come prima, senza cookie.
        noCookieHosts[hostOf(url)] = true;
        init.credentials = "omit";
        response = await fetch(url, init);
      }
    } catch (e) {
      clearTimeout(timer);
      // fetch non legge la risposta (CORS o rete). La GET nativa non ha quel limite.
      if (!(e && e.name === "AbortError") && wantsNative(headers)) {
        const again = await nativeGet(url, headers);
        if (again) return again;
      }
      noteIssue(callState.issue || "network");
      const why = e && e.name === "AbortError" ? "tempo scaduto" : "errore di rete";
      throw new Error(
        "Impossibile caricare la pagina (" + why + "). " +
        "Se il sito chiede un controllo, aprilo con Web: la pagina gira in questa app e i cookie restano nel suo motore.",
      );
    }
    clearTimeout(timer);
    let status = response.status;
    if (response.type === "opaqueredirect") status = status || 302;
    const text = response.type === "opaqueredirect" ? "" : await response.text();
    // Header tolti e rifiuto: il download nativo li rimanda. Se non c'è, resta questa risposta.
    if (status >= 400 && wantsNative(headers) && !paginaDiControllo(text)) {
      const again = await nativeGet(url, headers);
      if (again) return again;
    }
    detectIssue(status, text, split.stripped);
    return packResult(method, url, follow, split.ok, status, text, response.type === "opaqueredirect" ? {} : headerMap(response), response.statusText || "", (status >= 300 && status < 400) || response.type === "opaqueredirect");
  }

  function packResult(method, url, follow, sent, status, text, headers, reason, isRedirect) {
    detectIssue(status, text, []);
    return {
      body: text,
      headers: headers || {},
      isRedirect: !!isRedirect,
      persistentConnection: false,
      reasonPhrase: reason || "",
      statusCode: status,
      request: { method, url, headers: sent || {}, followRedirects: follow },
    };
  }

  // User-Agent lo mette già il motore, ed è lo stesso della pagina aperta con Web
  // (cf_clearance è legato a quello). Referer, Origin e Cookie fetch non li manda:
  // solo in quel caso, se la risposta manca, li invia il download della TV.
  function paginaDiControllo(text) {
    const head = String(text || "").slice(0, 6000).toLowerCase();
    return /just a moment|cf-browser|checking your browser|checking access|verify your age|verifica dell'età/.test(head);
  }
  function wantsNative(headers) {
    if (!headers) return false;
    return Object.keys(headers).some((k) => /^(referer|referrer|origin|cookie|cookie2)$/i.test(k) && headers[k]);
  }

  function headerFields(headers) {
    const out = {};
    if (!headers) return out;
    Object.keys(headers).forEach((k) => {
      if (headers[k] == null) return;
      out[String(k)] = String(headers[k]);
    });
    return out;
  }

  // GET nativa: il download della TV non passa da fetch, quindi può mandare
  // Referer, Origin, Cookie e User-Agent. Manca su molti browser di prova e
  // su qualche TV: allora si restituisce null e resta il risultato di fetch.
  function nativeReady() {
    try {
      if (!(window.tizen && tizen.download && tizen.filesystem && tizen.systeminfo)) return false;
      return tizen.systeminfo.getCapability("http://tizen.org/feature/download") !== false;
    } catch (e) { return false; }
  }
  function readDownloaded(path) {
    let handle = null;
    try {
      handle = tizen.filesystem.openFile(path, "r");
      const text = handle.readString();
      handle.close();
      handle = null;
      try { if (typeof tizen.filesystem.deleteFile === "function") tizen.filesystem.deleteFile(path); } catch (e) {}
      return text == null ? "" : String(text);
    } catch (e) {
      try { if (handle) handle.close(); } catch (e2) {}
      return null;
    }
  }
  function nativeGet(url, headers) {
    if (!nativeReady()) return Promise.resolve(null);
    if (!/^https?:/i.test(String(url || ""))) return Promise.resolve(null);
    const name = "mlyhttp-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + ".bin";
    let req;
    try {
      req = new tizen.DownloadRequest(String(url), "wgt-private", name, "ALL", headerFields(headers));
    } catch (e) { return Promise.resolve(null); }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
      const timer = setTimeout(() => finish(null), 8000);
      let id = -1;
      try {
        id = tizen.download.start(req, {
          onprogress: (downloadId, received) => {
            // Una playlist o una pagina, non un filmato intero.
            if (received > 8 * 1024 * 1024) {
              try { tizen.download.cancel(downloadId); } catch (e) {}
              clearTimeout(timer);
              finish(null);
            }
          },
          oncompleted: (downloadId, path) => {
            clearTimeout(timer);
            const text = readDownloaded(path);
            if (text == null) { finish(null); return; }
            finish(packResult("GET", url, true, headerFields(headers), 200, text, {}, "", false));
          },
          onfailed: () => { clearTimeout(timer); finish(null); },
        });
      } catch (e) { clearTimeout(timer); finish(null); return; }
      if (id === -1) { clearTimeout(timer); finish(null); }
    });
  }

  class Client {
    constructor(reqcopyWith) { this.reqcopyWith = reqcopyWith || {}; }
    head(url, headers) { return http("HEAD", url, headers, null, this.reqcopyWith); }
    get(url, headers) { return http("GET", url, headers, null, this.reqcopyWith); }
    post(url, headers, body) { return http("POST", url, headers, body, this.reqcopyWith); }
    put(url, headers, body) { return http("PUT", url, headers, body, this.reqcopyWith); }
    delete(url, headers, body) { return http("DELETE", url, headers, body, this.reqcopyWith); }
    patch(url, headers, body) { return http("PATCH", url, headers, body, this.reqcopyWith); }
  }

  class MProvider {
    get source() { return this.__source || {}; }
    get supportsLatest() { throw new Error("supportsLatest not implemented"); }
    getHeaders() { throw new Error("getHeaders not implemented"); }
    async getPopular() { throw new Error("getPopular not implemented"); }
    async getLatestUpdates() { throw new Error("getLatestUpdates not implemented"); }
    async search() { throw new Error("search not implemented"); }
    async getDetail() { throw new Error("getDetail not implemented"); }
    async getPageList() { throw new Error("getPageList not implemented"); }
    async getVideoList() { throw new Error("getVideoList not implemented"); }
    getFilterList() { throw new Error("getFilterList not implemented"); }
    getSourcePreferences() { throw new Error("getSourcePreferences not implemented"); }
  }

  function valueOf(pref) {
    if (!pref) return "";
    if (pref.listPreference) {
      const lp = pref.listPreference;
      const i = lp.valueIndex == null ? 0 : lp.valueIndex;
      return (lp.entryValues || [])[i] != null ? lp.entryValues[i] : "";
    }
    if (pref.checkBoxPreference) return !!pref.checkBoxPreference.value;
    if (pref.switchPreferenceCompat) return !!pref.switchPreferenceCompat.value;
    if (pref.editTextPreference) return pref.editTextPreference.value == null ? "" : String(pref.editTextPreference.value);
    if (pref.multiSelectListPreference) return pref.multiSelectListPreference.values || [];
    return "";
  }

  function prefGet(sourceId, key) {
    const bag = Mly.memory.prefs[sourceId] || {};
    if (Object.prototype.hasOwnProperty.call(bag, key)) return valueOf(bag[key]);
    if (Mly.memory._readingPrefs) return "";
    Mly.memory._readingPrefs = true;
    let defs = [];
    try { defs = Mly.ext.instance(sourceId).getSourcePreferences() || []; }
    finally { Mly.memory._readingPrefs = false; }
    const found = defs.find((d) => d && d.key === key);
    if (!found) throw new Error("Error when getting source preference");
    if (!Mly.memory.prefs[sourceId]) Mly.memory.prefs[sourceId] = {};
    Mly.memory.prefs[sourceId][key] = found;
    Mly.db.savePrefs();
    return valueOf(found);
  }
  function stringGet(sourceId, key, def) {
    if (!Mly.memory.strings[sourceId]) Mly.memory.strings[sourceId] = {};
    const bag = Mly.memory.strings[sourceId];
    if (Object.prototype.hasOwnProperty.call(bag, key)) return bag[key] == null ? "" : String(bag[key]);
    bag[key] = def == null ? "" : String(def);
    Mly.db.saveStrings();
    return bag[key];
  }
  function stringSet(sourceId, key, value) {
    if (!Mly.memory.strings[sourceId]) Mly.memory.strings[sourceId] = {};
    Mly.memory.strings[sourceId][key] = value == null ? "" : String(value);
    Mly.db.saveStrings();
  }
  function makeSharedPreferences(sourceId) {
    return class SharedPreferences {
      get(key) { return prefGet(sourceId, key); }
      getString(key, defaultValue) { return stringGet(sourceId, key, defaultValue); }
      setString(key, value) { return stringSet(sourceId, key, value); }
    };
  }

  // Stesso contratto di Mangayomi: la pagina, gli script, e
  // window.flutter_inappwebview.callHandler('setResponse', testo).
  // Samsung non installa un .tpk sulla TV: niente WebView nativa e niente
  // server su localhost. Lo script gira sulla pagina scaricata, origine
  // dell'app. Il token di Gofile nasce solo su gofile.io e non si falsifica.
  // Il controllo del browser si fa con Web, in questo stesso motore.
  function absUrl(base, input) {
    try { return new URL(String(input || ""), base).href; } catch (e) { return String(input || ""); }
  }
  function headerBag(init) {
    const out = {};
    const h = init && init.headers;
    if (!h) return out;
    if (typeof h.forEach === "function") h.forEach((v, k) => { out[k] = v; });
    else Object.keys(h).forEach((k) => { out[k] = h[k]; });
    return out;
  }
  async function evaluateJavascriptViaWebview(url, headers, scripts, timeoutSec) {
    const pageUrl = String(url || "");
    if (!/^https?:/i.test(pageUrl)) throw new Error("Indirizzo non valido.");
    const list = Array.isArray(scripts) ? scripts : (scripts ? [String(scripts)] : []);
    const timeoutMs = Math.min(120, Math.max(5, Number(timeoutSec) || 30)) * 1000;
    const page = await http("GET", pageUrl, headers || {}, null, {});
    const html = page.body || "";
    return new Promise((resolve, reject) => {
      const frame = document.createElement("iframe");
      frame.setAttribute("title", "pagina estensione");
      frame.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
      let done = false;
      let started = false;
      const timer = setTimeout(() => finish(new Error("Tempo scaduto sulla pagina")), timeoutMs);
      function cleanup() {
        clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        try { frame.remove(); } catch (e) {}
      }
      function finish(err, value) {
        if (done) return;
        done = true;
        cleanup();
        if (err) reject(err);
        else resolve(value == null ? "" : String(value));
      }
      function onMsg(ev) {
        if (!ev.data || ev.data.mlyWv !== "setResponse") return;
        finish(null, ev.data.body);
      }
      window.addEventListener("message", onMsg);
      frame.srcdoc = "<!doctype html><html><head></head><body></body></html>";
      frame.onload = () => {
        if (started) return;
        started = true;
        try {
          const doc = frame.contentDocument;
          const win = frame.contentWindow;
          win.flutter_inappwebview = {
            callHandler: (name, payload) => {
              if (name === "setResponse") {
                win.parent.postMessage({ mlyWv: "setResponse", body: payload == null ? "" : String(payload) }, "*");
              }
              return Promise.resolve(null);
            },
          };
          const bridge = win.flutter_inappwebview;
          doc.open();
          doc.write(html);
          doc.close();
          const win2 = frame.contentWindow;
          const doc2 = frame.contentDocument;
          win2.flutter_inappwebview = bridge;
          if (doc2.head) {
            const base = doc2.createElement("base");
            base.href = pageUrl;
            doc2.head.insertBefore(base, doc2.head.firstChild);
          }
          const rawFetch = win2.fetch.bind(win2);
          win2.fetch = (input, init) => {
            const raw = typeof input === "string" ? input : (input && input.url) || "";
            const target = absUrl(pageUrl, raw);
            const methodName = (init && init.method) || "GET";
            return http(methodName, target, headerBag(init), init && init.body, {}).then((res) => (
              new win2.Response(res.body || "", { status: res.statusCode || 200 })
            )).catch(() => rawFetch(input, init));
          };
          list.forEach((code) => {
            const s = doc2.createElement("script");
            s.textContent = String(code);
            (doc2.body || doc2.documentElement).appendChild(s);
          });
          if (!list.length) finish(null, "");
        } catch (e) { finish(e); }
      };
      (document.body || document.documentElement).appendChild(frame);
    });
  }
  async function createHlsProxyUrl(url) { return url; }
  function notAvailable(name) {
    return function () { throw new Error(name + " non è disponibile su questa TV."); };
  }

  Mly.runtime = {
    Client, MProvider, beginCall, blockNote, callState, valueOf, prefGet,
    makeSharedPreferences, evaluateJavascriptViaWebview, createHlsProxyUrl, notAvailable,
  };
})();
