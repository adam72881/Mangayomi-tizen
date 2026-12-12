// Riassunto del dettaglio: focus, Altro…, OK apre e chiude, episodi a destra.
// Uso: node desctest.mjs <porta>
const [port = "9444"] = process.argv.slice(2);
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
  return r.result?.exceptionDetails ? "ERR " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 400) : r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = { 37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown", 13: "Enter" };
const key = async (code) => {
  for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, key: KEYS[code], code: KEYS[code] });
};
const waitFor = async (x, ms = 8000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await ev(x);
    if (v && !String(v).startsWith("ERR")) return true;
    await sleep(80);
  }
  return false;
};
const click = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'manca'; e.click(); return 'ok'})()`);
const results = [];
const ok = (name, cond, info) => { results.push((cond ? "PASS " : "FAIL ") + name + (info !== undefined ? "  → " + JSON.stringify(info) : "")); };
await send("Runtime.enable");
await waitFor("window.Mly && Mly.ui && document.querySelector('.rail-btn')");

const plot = "Tipo: TV\nStagione: Inverno 2026\nAudio: Giapponese\nTitolo alternativo: Eiyuu keiji\n\nUn giorno, mentre " + Array.from({ length: 80 }, (_, i) => "frase " + i).join(" ") + " FINE TRAMA.";
const CODE = `
class DefaultExtension extends MProvider {
  get supportsLatest() { return false; }
  async getPopular() { return { list: [{ name: "Sentenced to Be a Hero", link: "/hero", imageUrl: "" }], hasNextPage: false }; }
  async getLatestUpdates() { return { list: [], hasNextPage: false }; }
  async search() { return { list: [], hasNextPage: false }; }
  async getDetail() {
    return { name: "Sentenced to Be a Hero", description: ${JSON.stringify(plot)}, chapters: [
      { name: "Episodio 1", url: "/hero/1" },
      { name: "Episodio 2", url: "/hero/2" }
    ] };
  }
  async getVideoList() { return []; }
  getFilterList() { return []; }
  getSourcePreferences() { return []; }
}
`;

await ev(`(() => {
  const id = "99019";
  Mly.memory.extensions[id] = { id: 99019, name: "Prova Riassunto", baseUrl: "https://example.test", lang: "it", version: "1", isNsfw: false };
  Mly.memory.codes[id] = ${JSON.stringify(CODE)};
  Mly.db.saveExtensions();
  Mly.ext.drop(id);
  return 1;
})()`);
await send("Page.reload", {});
await waitFor("window.Mly && Mly.ui && document.querySelector('.rail-btn')", 15000);
await sleep(300);
await ev("Mly.ui.selectTab('browse', true); 1");
await sleep(150);
await click('[data-act="browse"][data-tab="sources"]');
await sleep(150);
ok("si apre la sorgente", (await click('[data-act="open-source"][data-id="99019"]')) === "ok");
ok("la griglia ha il titolo", await waitFor("document.querySelector('#grid-source') && document.querySelector('#grid-source')._grid.length === 1", 8000));
await ev("document.querySelector('#grid-source')._grid.activate(); 1");
ok("il dettaglio ha il riassunto intero nel testo", await waitFor("document.querySelector('[data-fid=detail-desc]') && document.querySelector('[data-fid=detail-desc]').textContent.includes('FINE TRAMA')", 8000));

const box = await ev(`(() => {
  const e = document.querySelector('[data-fid=detail-desc]');
  const s = getComputedStyle(e);
  const more = e.querySelector('.desc-more');
  const ms = getComputedStyle(more);
  return { max: s.maxHeight, h: e.clientHeight, sh: e.scrollHeight, clipped: e.classList.contains('is-clipped'), more: ms.display, text: e.textContent.slice(0, 80) };
})()`);
ok("non è più alto fisso 7.25em: occupa la colonna", box && box.max === "none" && box.h > 160, box);
ok("se il testo non ci sta si legge Altro…", box && box.sh > box.h + 8 && box.clipped && box.more === "block", box);

const fid = () => ev("(Mly.nav.current()||{}).dataset.fid || (Mly.nav.current()||{}).dataset.act || ''");
await ev("Mly.nav.focus(document.querySelector('[data-fid=detail-web]')); 1");
await key(40);
await sleep(80);
ok("Giù da Web arriva sul riassunto", (await fid()) === "detail-desc", await fid());

await key(13);
await sleep(80);
const opened = await ev(`(() => { const e = document.querySelector('[data-fid=detail-desc]'); return { open: e.classList.contains('is-open'), more: getComputedStyle(e.querySelector('.desc-more')).display }; })()`);
ok("OK apre il riassunto e toglie Altro…", opened && opened.open && opened.more === "none", opened);
const before = await ev("document.querySelector('[data-fid=detail-desc]').scrollTop");
await key(40);
await sleep(80);
const after = await ev("document.querySelector('[data-fid=detail-desc]').scrollTop");
ok("da aperto Giù scorre il testo", typeof after === "number" && after > before, { before, after });
ok("il focus resta sul riassunto mentre scorre", (await fid()) === "detail-desc", await fid());
await key(13);
await sleep(80);
ok("OK lo richiude", (await ev("document.querySelector('[data-fid=detail-desc]').classList.contains('is-open')")) === false && (await ev("document.querySelector('[data-fid=detail-desc]').scrollTop")) === 0);

await ev("Mly.nav.focus(document.querySelector('[data-fid=detail-desc]')); 1");
await key(39);
await sleep(80);
ok("Destra dal riassunto va agli episodi", (await fid()) === "detail-eps" || (await fid()) === "eps-sort", await fid());

await ev("Mly.nav.focus(document.querySelector('[data-fid=detail-play]')); 1");
await key(39);
await sleep(80);
ok("Destra da Guarda va ancora agli episodi", (await fid()) === "detail-eps" || (await fid()) === "eps-sort", await fid());
await ev("Mly.nav.focus(document.querySelector('[data-fid=detail-eps]')); 1");
await key(38);
await sleep(80);
ok("Su dagli episodi resta sul pulsante di ordine", (await fid()) === "eps-sort", await fid());

await ev("delete Mly.memory.extensions['99019']; delete Mly.memory.codes['99019']; Mly.db.saveExtensions(); Mly.ext.drop('99019'); 1");
console.log(results.join("\n"));
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
