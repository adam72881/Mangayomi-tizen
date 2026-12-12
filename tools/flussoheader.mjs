// Prova il ripiego AVPlay e il download nativo, senza una TV.
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 8791;
const dbg = 9347;
let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, extra == null ? "" : JSON.stringify(extra).slice(0, 300)); }
}

const page = `<!doctype html><meta charset="utf-8"><title>prova</title>
<video id="player-video" playsinline></video>
<div id="player-error" hidden></div>
<script src="/js/runtime.js"></script>
<script src="/js/player.js"></script>
<script>
window.Mly = window.Mly || {};
Mly.memory = { settings: { useAvPlay: false }, extensions: {}, prefs: {}, strings: {} };
Mly.ui = { rememberPlayback() {}, epNumber() { return 1; }, prevIndex() { return -1; }, nextIndex() { return -1; }, playEpisode() {} };
Mly.db = { savePrefs() {}, saveStrings() {} };
</script>`;

const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/" || u === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
    return;
  }
  if (u === "/vietato") {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("no");
    return;
  }
  const file = path.join(root, decodeURIComponent(u));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { "content-type": "text/javascript" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const chrome = spawn("google-chrome", [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
  "--autoplay-policy=no-user-gesture-required",
  `--remote-debugging-port=${dbg}`, `http://127.0.0.1:${port}/`,
], { stdio: "ignore" });
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve(b));
    }).on("error", reject);
  });
}
for (let i = 0; i < 40; i++) {
  try { JSON.parse(await get(`http://127.0.0.1:${dbg}/json/version`)); break; }
  catch (e) { await new Promise((r) => setTimeout(r, 200)); }
}
const list = JSON.parse(await get(`http://127.0.0.1:${dbg}/json/list`));
const tab = list.find((t) => t.type === "page" && t.url.includes("127.0.0.1"));
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
function call(method, params) {
  const n = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(n, (m) => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}
await call("Runtime.enable", {});
async function ev(expression) {
  const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 500));
  return result.result && result.result.value;
}

const native = await ev(`(async () => {
  const seen = {};
  window.tizen = {
    systeminfo: { getCapability: () => true },
    DownloadRequest: function (url, dest, name, net, headers) { this.url = url; this.httpHeader = headers || {}; },
    download: { start(req, cb) { seen.url = req.url; seen.header = req.httpHeader; setTimeout(() => cb.oncompleted(1, "wgt-private/x.bin"), 0); return 1; }, cancel() {} },
    filesystem: { openFile() { return { readString: () => "corpo-nativo", close() {} }; }, deleteFile() { seen.deleted = true; } }
  };
  const client = new Mly.runtime.Client();
  const res = await client.get("http://127.0.0.1:${port}/vietato", { "Referer": "https://www.erome.com/", "User-Agent": "prova" });
  delete window.tizen;
  return { status: res.statusCode, body: res.body, url: seen.url, referer: seen.header && seen.header.Referer, deleted: !!seen.deleted };
})()`);
ok("GET 403 con Referer riprova il download nativo", native && native.status === 200 && native.body === "corpo-nativo" && native.referer === "https://www.erome.com/", native);

const bridge = await ev(`(async () => {
  const out = await Mly.runtime.evaluateJavascriptViaWebview("http://127.0.0.1:${port}/", {}, [
    "window.flutter_inappwebview.callHandler('setResponse', document.title);"
  ], 8);
  return out;
})()`);
ok("lo script della pagina risponde dal ponte", bridge === "prova", bridge);

const av = await ev(`(async () => {
  const calls = [];
  window.webapis = { avplay: {
    open(u) { calls.push(["open", u]); },
    setDisplayRect() {},
    setStreamingProperty(k, v) { calls.push([k, v]); },
    setListener() {},
    prepareAsync(ok) { calls.push(["prepare"]); ok(); },
    play() { calls.push(["play"]); },
    stop() {}, close() {},
    getState() { return "IDLE"; },
    getCurrentTime() { return 0; }, getDuration() { return 0; },
    seekTo() {}
  } };
  Mly.player.attach({
    name: "prova", title: "prova", sourceId: "1", link: "/a",
    videos: [{ url: "https://v63.erome.com/9669/25NFRvNW/UpInniuM_720p.mp4", quality: "720p", headers: { "Referer": "https://www.erome.com/a/25NFRvNW", "User-Agent": "prova" } }],
    episodes: [], episodeIndex: 0, startAt: 0
  });
  for (let i = 0; i < 40 && !calls.some((c) => c[0] === "open"); i++) await new Promise((r) => setTimeout(r, 250));
  const custom = calls.find((c) => c[0] === "CUSTOM_MESSAGE");
  const videoSrc = document.getElementById("player-video").getAttribute("src") || "";
  return { calls: calls.map((c) => c[0]), header: custom ? String(custom[1]).slice(0, 220) : "", videoSrc };
})()`);
ok("MP4 con Referer parte su AVPlay senza il tag video", av && av.calls.includes("open") && av.calls.includes("play") && !av.videoSrc, av);
ok("AVPlay riceve il Referer", av && /erome\.com/.test(av.header || ""), av);

const hlsProbe = await ev(`(async () => {
  const opens = [];
  const prev = window.webapis.avplay.open;
  window.webapis.avplay.open = (u) => { opens.push(u); return prev.call(window.webapis.avplay, u); };
  let cfg = null;
  function Hls(o) { cfg = o; }
  Hls.isSupported = () => true;
  Hls.Events = { MANIFEST_PARSED: "m", LEVEL_LOADED: "l", ERROR: "e" };
  Hls.prototype.on = function () { return this; };
  Hls.prototype.attachMedia = function () {};
  Hls.prototype.loadSource = function () {};
  Hls.prototype.destroy = function () {};
  window.Hls = Hls;
  Mly.player.attach({
    name: "hls", title: "hls", sourceId: "1", link: "/h",
    videos: [{ url: "https://example.test/a.m3u8", quality: "1080p", headers: { "Referer": "https://example.test/" } }],
    episodes: [], episodeIndex: 0, startAt: 0
  });
  await new Promise((r) => setTimeout(r, 80));
  return { worker: cfg && cfg.enableWorker, buffer: cfg && cfg.maxBufferLength, back: cfg && cfg.backBufferLength, frag: cfg && cfg.fragLoadingTimeOut, opens };
})()`);
ok("HLS con Referer resta su hls.js, buffer corto", hlsProbe && hlsProbe.worker === true && hlsProbe.buffer === 12 && hlsProbe.back === 10 && hlsProbe.frag === 8000 && hlsProbe.opens.length === 0, hlsProbe);

const hung = await ev(`(async () => {
  const orig = window.fetch;
  window.fetch = (_u, init) => new Promise((_res, rej) => {
    const signal = init && init.signal;
    if (signal && signal.aborted) { rej(new DOMException("aborted", "AbortError")); return; }
    if (signal) signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
  });
  const t = Date.now();
  const v = await Mly.player.isPlaceholderStream("https://stripchat.com/room.m3u8");
  window.fetch = orig;
  return { v, ms: Date.now() - t };
})()`);
ok("il controllo Stripchat non aspetta oltre 3 secondi", hung && hung.v === false && hung.ms >= 2500 && hung.ms < 5000, hung);

console.log("Totale:", pass, "PASS,", fail, "FAIL");
ws.close();
chrome.kill("SIGKILL");
server.close();
process.exit(fail ? 1 : 0);
