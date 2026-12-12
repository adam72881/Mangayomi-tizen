// Copertine: niente scarico di tutta la lista, quattro alla volta, niente originale pieno.
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 8792;
const dbg = 9348;
let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, extra == null ? "" : JSON.stringify(extra).slice(0, 400)); }
}

const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const hits = [];
const held = [];

const page = `<!doctype html><meta charset="utf-8"><title>copertine</title>
<style>
  .vgrid-host { position: relative; }
  .vgrid-viewport { position: absolute; inset: 0; overflow: hidden; }
  .vgrid-track { position: relative; width: 100%; }
  .vcell { position: absolute; }
</style>
<div id="host" class="vgrid-host" style="width:960px;height:0"></div>
<script src="/js/grid.js"></script>`;

const server = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/" || u === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
    return;
  }
  if (u === "/js/grid.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    fs.createReadStream(path.join(root, "js/grid.js")).pipe(res);
    return;
  }
  if (u === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  hits.push(u);
  if (u.startsWith("/slow/")) {
    held.push(res);
    return;
  }
  if (u.startsWith("/medium/")) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("no");
    return;
  }
  if (u.startsWith("/ok/")) {
    res.writeHead(200, { "content-type": "image/gif", "cache-control": "public, max-age=300" });
    res.end(gif);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const chrome = spawn("google-chrome", [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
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

const thumb = await ev(`({
  medium: Mly.grid.thumb("http://127.0.0.1:${port}/large/a.jpg"),
  gif: Mly.grid.thumb("http://127.0.0.1:${port}/a.gif"),
  lg: Mly.grid.thumb("https://x/thumbnails/abc/thumb_lg.webp")
})`);
ok("la miniatura non è il file pieno", thumb && thumb.medium.endsWith("/medium/a.jpg") && thumb.gif === "" && /thumb_md/.test(thumb.lg), thumb);

const cold = await ev(`(async () => {
  const host = document.getElementById("host");
  const items = Array.from({ length: 30 }, (_, i) => ({ name: "t" + i, link: "/s" + i, imageUrl: "http://127.0.0.1:${port}/slow/" + i + ".jpg" }));
  const grid = Mly.grid.mount(host, { items });
  await new Promise((r) => setTimeout(r, 250));
  const stats = Mly.grid.coverStats();
  return { h: host.clientHeight, stats, src: host.querySelectorAll("img[src]").length };
})()`);
ok("senza altezza non parte nessuna copertina", cold && cold.stats.held === 0 && cold.stats.busy === 0 && cold.src === 0, cold);
ok("il server non riceve copertine a altezza zero", hits.length === 0, hits.slice());

const wave = await ev(`(async () => {
  const host = document.getElementById("host");
  host.style.height = "420px";
  host._grid.relayout();
  await new Promise((r) => setTimeout(r, 350));
  return Mly.grid.coverStats();
})()`);
await new Promise((r) => setTimeout(r, 100));
ok("partono quattro copertine, non tutta la lista", wave && wave.busy === 4 && wave.held === 4 && hits.length === 4, { wave, hits: hits.length });

held.splice(0).forEach((res) => { res.writeHead(404); res.end("no"); });
await new Promise((r) => setTimeout(r, 200));

const beforeLarge = hits.length;
const missed = await ev(`(async () => {
  const host = document.getElementById("host");
  if (host._grid.destroy) host._grid.destroy();
  host._grid.setItems([{ name: "pieno", link: "/p", imageUrl: "http://127.0.0.1:${port}/large/a.jpg" }], false);
  await new Promise((r) => setTimeout(r, 500));
  const img = host.querySelector("img");
  return { src: img ? (img.getAttribute("src") || "") : "", broken: !!(img && img.parentElement && img.parentElement.classList.contains("broken")) };
})()`);
const largeHits = hits.slice(beforeLarge).filter((u) => u.indexOf("/large/") >= 0);
ok("se la miniatura fallisce non si scarica l'originale", missed && missed.broken && largeHits.length === 0 && (missed.src || "").indexOf("/large/") < 0, { missed, largeHits, after: hits.slice(beforeLarge) });

const beforeOk = hits.filter((u) => u.startsWith("/ok/")).length;
const again = await ev(`(async () => {
  const host = document.getElementById("host");
  const item = { name: "ok", link: "/o", imageUrl: "http://127.0.0.1:${port}/ok/1.jpg" };
  host._grid.setItems([item], false);
  await new Promise((r) => setTimeout(r, 400));
  const first = host.querySelector("img") && host.querySelector("img").getAttribute("src");
  host._grid.setItems([{ name: "altro", link: "/z", imageUrl: "" }], false);
  host._grid.setItems([item], false);
  await new Promise((r) => setTimeout(r, 250));
  const second = host.querySelector("img") && host.querySelector("img").getAttribute("src");
  return { first: first || "", second: second || "", held: Mly.grid.coverStats().held };
})()`);
await new Promise((r) => setTimeout(r, 100));
const okHits = hits.filter((u) => u.startsWith("/ok/")).length - beforeOk;
ok("la copertina già letta non si riscarica", again && again.first.endsWith("/ok/1.jpg") && again.second.endsWith("/ok/1.jpg") && okHits === 1, { again, okHits });

console.log("Totale:", pass, "PASS,", fail, "FAIL");
ws.close();
chrome.kill("SIGKILL");
server.close();
process.exit(fail ? 1 : 0);
