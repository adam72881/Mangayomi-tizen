// Anteprime episodi: dati veri di AnimeSaturn e AnimeWorld, poi la griglia dell'app.
// Uso: node epthumbs.mjs <porta>
import fs from "fs";
const [port = "9444"] = process.argv.slice(2);
const extDir = "/agent/repos/mangayomi-anime-extensions/src/";
const asCode = fs.readFileSync(extDir + "animesaturn.js", "utf8");
const awCode = fs.readFileSync(extDir + "animeworld.js", "utf8");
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
  return r.result?.exceptionDetails ? "ERR " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 500) : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (x, ms = 20000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await ev(x);
    if (v && !String(v).startsWith("ERR")) return v;
    await sleep(200);
  }
  return null;
};
const results = [];
const ok = (name, cond, info) => { results.push((cond ? "PASS " : "FAIL ") + name + (info !== undefined ? "  → " + JSON.stringify(info).slice(0, 300) : "")); };
await send("Runtime.enable");
await waitFor("window.Mly && Mly.ui && document.querySelector('.rail-btn')", 15000);
await ev(`window.__as = ${JSON.stringify(asCode)}; window.__aw = ${JSON.stringify(awCode)}; 1`);
const raw = await ev(`(async () => {
  function install(id, name, base, code) {
    Mly.memory.extensions[id] = { id: Number(id), name, baseUrl: base, lang: "it", version: "test", isNsfw: false };
    Mly.memory.codes[id] = code;
    Mly.ext.drop(id);
  }
  install("6402811590", "AnimeSaturn", "https://www.animesaturn.net", __as);
  install("7311902045", "AnimeWorld", "https://www.animeworld.ac", __aw);
  const saturn = await Mly.ext.instance("6402811590").getDetail("/anime/toaru-anbu-no-item-S2S14");
  const popular = await Mly.ext.instance("7311902045").getPopular(1);
  const link = popular.list[0].link;
  const world = await Mly.ext.instance("7311902045").getDetail(link);
  const own = (ch) => !!(ch && (ch.thumbnailUrl || ch.imageUrl));
  return {
    saturn: {
      name: saturn.name,
      cover: saturn.imageUrl || "",
      n: (saturn.chapters || []).length,
      own: (saturn.chapters || []).filter(own).length,
      chapters: saturn.chapters,
    },
    world: {
      name: world.name || popular.list[0].name,
      cover: world.imageUrl || popular.list[0].imageUrl || "",
      n: (world.chapters || []).length,
      own: (world.chapters || []).filter(own).length,
      sample: (world.chapters || []).slice(0, 3).map((c) => c.thumbnailUrl || c.imageUrl || ""),
      chapters: world.chapters,
    },
  };
})()`);
if (String(raw).startsWith("ERR")) {
  console.log("FAIL lettura siti", raw);
  process.exit(1);
}
ok("AnimeSaturn non dà immagini di episodio", raw.saturn.n === 9 && raw.saturn.own === 0 && /^https?:/.test(raw.saturn.cover), { n: raw.saturn.n, own: raw.saturn.own, cover: raw.saturn.cover });
ok("AnimeWorld dà miniature proprie", raw.world.n > 0 && raw.world.own > 0, { name: raw.world.name, n: raw.world.n, own: raw.world.own, sample: raw.world.sample });

const pack = {
  saturn: { name: raw.saturn.name, imageUrl: raw.saturn.cover, chapters: raw.saturn.chapters.map((c) => ({ name: c.name, url: c.url })) },
  world: { name: raw.world.name, imageUrl: raw.world.cover, chapters: raw.world.chapters.map((c) => ({ name: c.name, url: c.url, thumbnailUrl: c.thumbnailUrl || c.imageUrl || "" })) },
};
const CODE = `
class DefaultExtension extends MProvider {
  get supportsLatest() { return false; }
  async getPopular() {
    return { list: [
      { name: "Saturn", link: "/s", imageUrl: "" },
      { name: "World", link: "/w", imageUrl: "" },
      { name: "Vuoto", link: "/v", imageUrl: "" }
    ], hasNextPage: false };
  }
  async getLatestUpdates() { return { list: [], hasNextPage: false }; }
  async search() { return { list: [], hasNextPage: false }; }
  async getDetail(url) {
    var data = ${JSON.stringify(pack)};
    if (String(url).indexOf("/w") >= 0) return data.world;
    if (String(url).indexOf("/v") >= 0) return { name: "Vuoto", imageUrl: "", chapters: [{ name: "Episodio 1", url: "/v/1" }] };
    return data.saturn;
  }
  async getVideoList() { return []; }
  getFilterList() { return []; }
  getSourcePreferences() { return []; }
}
`;
await ev(`(() => {
  const id = "99021";
  Mly.memory.extensions[id] = { id: 99021, name: "Prova Anteprime", baseUrl: "https://example.test", lang: "it", version: "1", isNsfw: false };
  Mly.memory.codes[id] = ${JSON.stringify(CODE)};
  Mly.db.saveExtensions();
  Mly.ext.drop(id);
  return 1;
})()`);
await send("Page.reload", {});
await waitFor("window.Mly && Mly.ui", 15000);
await sleep(300);
await ev("Mly.ui.selectTab('browse', true); 1");
await sleep(150);
await ev(`(()=>{const e=document.querySelector('[data-act="browse"][data-tab="sources"]'); if(e) e.click(); return 1})()`);
await sleep(150);
await ev(`(()=>{const e=document.querySelector('[data-act="open-source"][data-id="99021"]'); if(e) e.click(); return 1})()`);
await waitFor("document.querySelector('#grid-source') && document.querySelector('#grid-source')._grid.length === 3", 8000);
await ev("document.querySelector('#grid-source')._grid.activate(); 1");
const shown = await waitFor(`(() => {
  const img = document.querySelector('[data-mount=episodes] img[src]');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const srcs = [...document.querySelectorAll('[data-mount=episodes] .vrow:not([hidden]) img')].map((i) => i.getAttribute('src') || '');
  return { n: srcs.length, src: srcs[0] || '', all: srcs.every((s) => s === srcs[0] && s.indexOf('saturncdn.net') >= 0), w: img.naturalWidth };
})()`, 20000);
ok("AnimeSaturn in app: ogni episodio mostra la locandina del sito", shown && shown.all && shown.w > 10, shown);
await ev("Mly.ui.back(); 1");
await sleep(200);
await ev("document.querySelector('#grid-source')._grid.jump(1); document.querySelector('#grid-source')._grid.activate(); 1");
const worldShown = await waitFor(`(() => {
  const img = document.querySelector('[data-mount=episodes] img[src]');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const src = img.getAttribute('src') || '';
  return { src, w: img.naturalWidth };
})()`, 20000);
const worldOwn = raw.world.sample.find((s) => s);
ok("AnimeWorld in app tiene la sua miniatura", worldShown && worldShown.w > 10 && (!worldOwn || worldShown.src === worldOwn || worldShown.src.indexOf('anilist') >= 0 || worldShown.src.indexOf('animeworld') >= 0), { worldShown, worldOwn });
await ev("Mly.ui.back(); 1");
await sleep(200);
await ev("document.querySelector('#grid-source')._grid.jump(2); document.querySelector('#grid-source')._grid.activate(); 1");
await waitFor("document.querySelector('[data-mount=episodes]')", 8000);
await sleep(300);
const empty = await ev(`(() => {
  const box = document.querySelector('[data-mount=episodes] .vrow-thumb');
  return { hidden: !box || box.hidden || getComputedStyle(box).display === 'none' };
})()`);
ok("senza nessuna immagine il riquadro non c'è", empty && empty.hidden, empty);
await ev("delete Mly.memory.extensions['99021']; delete Mly.memory.codes['99021']; Mly.db.saveExtensions(); Mly.ext.drop('99021'); 1");
console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
