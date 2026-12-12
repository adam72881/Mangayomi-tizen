/* Playback. The first stream is the highest concrete quality, never Auto.
   An HLS master is locked to its highest level before any fragment loads. */
(function () {
  const Mly = (window.Mly = window.Mly || {});

  function heightOf(video) {
    const label = String((video && video.quality) || "");
    if (/^\s*auto\b/i.test(label) || /adattiva|adaptive/i.test(label)) return -1;
    let m = label.match(/(2160|1440|1080|720|480|360|240)\s*p?/i);
    if (m) return parseInt(m[1], 10);
    if (/4\s*k/i.test(label)) return 2160;
    if (/2\s*k/i.test(label)) return 1440;
    const url = String((video && video.url) || "");
    m = url.match(/(2160|1440|1080|720|480|360|240)p/i);
    if (m) return parseInt(m[1], 10);
    if (/originale|original|source/i.test(label)) return 1;
    return 0;
  }

  function bestIndex(videos) {
    let best = 0;
    let score = -Infinity;
    let bestIsHls = false;
    (videos || []).forEach((v, i) => {
      if (!v || !v.url) return;
      const s = heightOf(v);
      const isHls = /\.m3u8(\?|$)/i.test(v.url);
      if (s > score || (s === score && isHls && !bestIsHls)) {
        score = s;
        best = i;
        bestIsHls = isHls;
      }
    });
    return best;
  }

  function lockHighest(hls) {
    const levels = hls.levels || [];
    if (!levels.length) return { index: 0, height: 0 };
    let best = 0;
    let h = -1;
    levels.forEach((level, i) => {
      const height = level.height || 0;
      if (height >= h) { h = height; best = i; }
    });
    hls.autoLevelCapping = best;
    hls.currentLevel = best;
    hls.loadLevel = best;
    hls.nextLevel = best;
    return { index: best, height: h, auto: hls.autoLevelEnabled };
  }

  let hls = null;
  let hlsBlob = null;
  let video = null;
  let frame = null;
  let usingAv = false;

  // Referer, Origin e Cookie il browser della TV non li manda. Il lettore
  // Samsung sì, con setStreamingProperty.
  function hasStreamHeaders(chosen) {
    const h = chosen && chosen.headers;
    if (!h) return false;
    return Object.keys(h).some((k) => /^(referer|referrer|origin|user-agent|cookie|cookie2)$/i.test(k) && h[k]);
  }
  // Il tag video non può attaccare Referer, Origin o Cookie. Lo User-Agent
  // è già quello del motore, quindi da solo non sposta il file su AVPlay.
  function needsNativeHeaders(chosen) {
    const h = chosen && chosen.headers;
    if (!h) return false;
    return Object.keys(h).some((k) => /^(referer|referrer|origin|cookie|cookie2)$/i.test(k) && h[k]);
  }

  function pandaFirst(chosen) {
    const h = (chosen && chosen.headers) || {};
    const blob = [h.Referer, h.referer, h.Origin, h.origin, chosen && chosen.url].join(" ");
    return /pandalive\.co\.kr/i.test(blob);
  }

  function avReady() {
    return !!(window.webapis && window.webapis.avplay);
  }

  function appDiag(player, detail) {
    const ver = (Mly && Mly.version) || "?";
    return "App " + ver + " · " + player + (detail ? " · " + detail : "");
  }

  function avCode(value) {
    if (value == null || value === "") return "sconosciuto";
    if (typeof value === "string" || typeof value === "number") return String(value);
    return value.name || value.message || value.code || value.type || "sconosciuto";
  }

  function hlsNetFatal(data) {
    if (!data || !data.fatal) return false;
    if (data.type === "networkError") return true;
    const details = String(data.details || "");
    if (/LoadError|LoadTimeOut|TimeOut/i.test(details)) return true;
    const code = data.response && data.response.code;
    return code === 0 || code === 403;
  }

  function hlsStatus(data) {
    const details = data && data.details ? String(data.details) : (data && data.type) || "";
    const code = data && data.response ? data.response.code : undefined;
    if (code === 0 || code) return details + " HTTP " + code;
    if (data && data.type === "networkError") return details + " HTTP 0";
    return details;
  }

  function setAvPlane(on) {
    document.documentElement.classList.toggle("av-live", !!on);
  }

  function applyAvHeaders(av, chosen) {
    const h = (chosen && chosen.headers) || {};
    const ua = h["User-Agent"] || h["user-agent"] || (navigator.userAgent || "Mozilla/5.0");
    const lines = [];
    Object.keys(h).forEach((k) => {
      if (!h[k] || /^user-agent$/i.test(k)) return;
      lines.push(k + ": " + String(h[k]).replace(/[\r\n]+/g, " "));
    });
    let mode = "USER_AGENT";
    try { av.setStreamingProperty("USER_AGENT", ua); } catch (e) { mode = "header non impostati"; }
    if (lines.length) {
      const block = lines.join("\r\n") + "\r\n";
      let sent = false;
      // Samsung descrive CUSTOM_MESSAGE per il motore di streaming (Referer, Origin).
      // Da Tizen 6 un nome fuori enum lancia TypeMismatchError: gli stessi header
      // vanno allora in coda allo User-Agent.
      try { av.setStreamingProperty("CUSTOM_MESSAGE", block); sent = true; mode = "CUSTOM_MESSAGE"; } catch (e) {}
      if (!sent) {
        try { av.setStreamingProperty("USER_AGENT", ua + "\r\n" + block); mode = "USER_AGENT+header"; } catch (e2) {}
      }
    }
    const cookie = h.Cookie || h.cookie;
    if (cookie) {
      try { av.setStreamingProperty("COOKIE", String(cookie)); } catch (e) {}
    }
    try { av.setStreamingProperty("ADAPTIVE_INFO", "STARTBITRATE=HIGHEST"); } catch (e) {}
    return mode;
  }

  let avClock = 0;
  function startAvClock() {
    clearInterval(avClock);
    avClock = setInterval(onTime, 1000);
  }
  function stopAvClock() {
    clearInterval(avClock);
    avClock = 0;
  }
  function releaseAv() {
    stopAvClock();
    usingAv = false;
    setAvPlane(false);
    const av = window.webapis && window.webapis.avplay;
    if (!av) return;
    try { av.stop(); } catch (e) {}
    try { av.close(); } catch (e) {}
  }
  function armSkip() {
    if (!frame || frame._skipAsked) return;
    frame._skipAsked = true;
    loadSkipTimes(frame);
  }

  function playWithAv(chosen, startMs, onFail) {
    const av = window.webapis && window.webapis.avplay;
    let failed = false;
    const fail = (msg) => {
      if (failed) return;
      failed = true;
      releaseAv();
      if (onFail && chosen && !chosen._avFailed) { chosen._avFailed = true; onFail(); return; }
      showError(msg);
    };
    if (!av || !chosen || !chosen.url) {
      if (onFail) { onFail(); return; }
      showError("Il lettore Samsung non è disponibile: manca webapis.\n" + appDiag("hls.js", "webapis assente"));
      return;
    }
    chosen._avTried = true;
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    usingAv = true;
    setAvPlane(true);
    if (video) {
      try { video.pause(); } catch (e) {}
      video.removeAttribute("src");
      try { video.load(); } catch (e) {}
    }
    let mode = "header non impostati";
    try {
      av.open(chosen.url);
      try { av.setDisplayRect(0, 0, 1920, 1080); } catch (e) {}
      mode = applyAvHeaders(av, chosen);
      av.setListener({
        onbufferingstart: () => setWaiting(true),
        onbufferingcomplete: () => { played = true; setWaiting(false); clearError(); armSkip(); },
        onstreamcompleted: () => onEnded(),
        onerror: (eventType) => fail("Il lettore Samsung non ha aperto il flusso.\n" + appDiag("AVPlay", avCode(eventType) + " · " + mode)),
      });
      av.prepareAsync(() => {
        if (startMs > 3000) { try { av.seekTo(startMs); } catch (e) {} }
        try { av.play(); } catch (e) {}
        played = true;
        setWaiting(false);
        clearError();
        startAvClock();
        armSkip();
      }, (err) => fail("Il lettore Samsung non ha preparato il flusso.\n" + appDiag("AVPlay", avCode(err) + " · " + mode)));
    } catch (e) {
      fail("Il lettore Samsung non ha aperto questo flusso.\n" + appDiag("AVPlay", avCode(e && e.message) + " · " + mode));
    }
  }
  let lastSave = 0;
  let lastDisk = 0;
  let qualityOpen = false;
  let qualityIndex = 0;
  // Control row (Mangayomi-like overlay). -1 = keys drive the video directly.
  let ctl = -1;
  let subIndex = -1;
  let hideTimer = 0;
  let played = false;
  let ignoreKeysUntil = 0;
  const HIDE_MS = 3000; // overlay hides after 3 s without keys while playing
  const SKIP_INTRO_MS = 85000; // Mangayomi default skip duration

  // AniSkip: tempi esatti di sigla iniziale e finale, dal database della community
  // (api.aniskip.com), cercando prima il numero MyAnimeList dell'anime su AniList.
  // Solo un pulsante a comparsa: niente salti automatici. Se i servizi non
  // rispondono entro pochi secondi non succede niente e resta «+85 s».
  function timeoutFetch(url, init, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, Object.assign({}, init, { signal: ctrl.signal, credentials: "omit" })).finally(() => clearTimeout(t));
  }
  function cleanTitle(t) {
    return String(t || "").replace(/\((ita|sub ita|jp|dub)\)/ig, "").replace(/\b(sub\s*ita|ita|dub)\b/ig, "").replace(/\s+/g, " ").trim();
  }
  async function malIdFor(title) {
    const key = "mly.malid." + title.toLowerCase();
    try { const c = localStorage.getItem(key); if (c) return Number(c) || 0; } catch (e) {}
    const res = await timeoutFetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ query: "query($s:String){Media(search:$s,type:ANIME){idMal}}", variables: { s: title } }),
    }, 4000);
    const data = await res.json();
    const id = Number(data && data.data && data.data.Media && data.data.Media.idMal) || 0;
    try { localStorage.setItem(key, String(id)); } catch (e) {}
    return id;
  }
  async function loadSkipTimes(target) {
    target.skipTimes = [];
    try {
      const meta = Mly.memory.extensions[String(target.sourceId)];
      if (meta && meta.isNsfw) return;
      const ep = target.episodes && target.episodes[target.episodeIndex];
      const n = ep && Mly.ui && Mly.ui.epNumber ? Mly.ui.epNumber(ep.name) : NaN;
      const title = cleanTitle(target.title);
      if (!title || !(n > 0)) return;
      const mal = await malIdFor(title);
      if (!mal || frame !== target) return;
      const res = await timeoutFetch("https://api.aniskip.com/v2/skip-times/" + mal + "/" + Math.floor(n) + "?types[]=op&types[]=ed&episodeLength=0", {}, 4000);
      const data = await res.json();
      if (frame !== target || !data || !data.found) return;
      target.skipTimes = (data.results || []).map((r) => ({ type: r.skipType, start: r.interval.startTime, end: r.interval.endTime }))
        .filter((r) => (r.type === "op" || r.type === "ed") && r.end > r.start);
      paintChrome();
    } catch (e) {}
  }
  function activeSkip() {
    if (!frame || !frame.skipTimes || !frame.skipTimes.length) return null;
    const t = currentMs() / 1000;
    return frame.skipTimes.find((r) => t >= r.start && t < r.end - 1) || null;
  }
  function doSkip() {
    const r = activeSkip();
    if (!r) return false;
    seek((r.end - currentMs() / 1000) * 1000);
    return true;
  }
  const PLAY_SVG = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  const PAUSE_SVG = '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6zM14 5v14h4V5z"/></svg>';
  const LOCK_SVG = '<svg viewBox="0 0 24 24"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg>';
  const UNLOCK_SVG = '<svg viewBox="0 0 24 24"><path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z"/></svg>';

  function isOpen() { return !!frame; }

  function qualityLabel(v, fallback) {
    if (!v) return fallback || "";
    if (v.quality) return v.quality;
    const h = heightOf(v);
    return h > 1 ? h + "p" : "Video";
  }
  // Short label for the Qualità button: only the resolution, never a server or source
  // name (AnimeWorld used to show up as a badge on the right).
  let lockedHeight = 0;
  function shortQuality(v) {
    if (!v) return "";
    const h = heightOf(v);
    if (h > 1) return h + "p";
    if (lockedHeight > 1) return lockedHeight + "p";
    if (h === -1) return "Auto";
    return "";
  }
  function nearestP(h) {
    const buckets = [2160, 1440, 1080, 720, 540, 480, 360, 240];
    let best = h;
    let dist = 80;
    buckets.forEach((b) => {
      const d = Math.abs(b - h);
      if (d < dist) { dist = d; best = b; }
    });
    return best;
  }
  function qualityButtonLabel() {
    if (!frame) return "Video";
    const h = heightOf(frame.videos[frame.videoIndex]);
    if (h > 1) return h + "p";
    if (lockedHeight > 1) return lockedHeight + "p";
    if (video && video.videoHeight > 1) return nearestP(video.videoHeight) + "p";
    return "Video";
  }

  function onTime() {
    const now = Date.now();
    if (now - lastSave > 2000) {
      lastSave = now;
      const disk = now - lastDisk > 15000;
      if (disk) lastDisk = now;
      remember(false, disk);
    }
    const sec = Math.floor(currentMs() / 1000);
    if (sec !== onTime.sec) { onTime.sec = sec; paintChrome(); }
  }
  function onPlaying() { played = true; setWaiting(false); clearError(); paintChrome(); show(); armSkip(); }
  function onPause() { remember(false); paintChrome(); }
  function onWaiting() { setWaiting(true); }
  function onCanPlay() { if (played) setWaiting(false); }
  function onVideoError() {
    if (!video || !video.getAttribute("src")) return;
    const chosen = frame && frame.videos && frame.videos[frame.videoIndex];
    if (chosen && hasStreamHeaders(chosen) && !chosen._avTried && !usingAv && avReady()) {
      chosen._avTried = true;
      playWithAv(chosen, frame.resumeFrom || 0);
      return;
    }
    showError("Il video non è partito. " + headerNote());
  }
  function bindVideo(node) {
    node.addEventListener("timeupdate", onTime);
    node.addEventListener("ended", onEnded);
    node.addEventListener("playing", onPlaying);
    node.addEventListener("waiting", onWaiting);
    node.addEventListener("canplay", onCanPlay);
    node.addEventListener("pause", onPause);
    node.addEventListener("seeked", paintChrome);
    node.addEventListener("error", onVideoError);
  }
  function unbindVideo(node) {
    if (!node) return;
    node.removeEventListener("timeupdate", onTime);
    node.removeEventListener("ended", onEnded);
    node.removeEventListener("playing", onPlaying);
    node.removeEventListener("waiting", onWaiting);
    node.removeEventListener("canplay", onCanPlay);
    node.removeEventListener("pause", onPause);
    node.removeEventListener("seeked", paintChrome);
    node.removeEventListener("error", onVideoError);
  }

  function stop(noSave) {
    cancelNext();
    locked = false;
    if (!noSave && frame && (video || usingAv)) { try { remember(false); } catch (e) {} }
    stopAvClock();
    qualityOpen = false;
    ctl = -1;
    subIndex = -1;
    lockedHeight = 0;
    played = false;
    clearTimeout(hideTimer);
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    if (hlsBlob) { try { URL.revokeObjectURL(hlsBlob); } catch (e) {} hlsBlob = null; }
    if (usingAv && window.webapis && window.webapis.avplay) {
      try { window.webapis.avplay.stop(); window.webapis.avplay.close(); } catch (e) {}
    }
    usingAv = false;
    setAvPlane(false);
    if (video) {
      unbindVideo(video);
      video.pause();
      video.removeAttribute("src");
      try { video.load(); } catch (e) {}
    }
    video = null;
    frame = null;
  }

  function currentMs() {
    if (usingAv && window.webapis && window.webapis.avplay) {
      try { return window.webapis.avplay.getCurrentTime(); } catch (e) { return 0; }
    }
    return video ? Math.floor(video.currentTime * 1000) : 0;
  }
  function durationMs() {
    if (usingAv && window.webapis && window.webapis.avplay) {
      try { return window.webapis.avplay.getDuration(); } catch (e) { return 0; }
    }
    return video && isFinite(video.duration) ? Math.floor(video.duration * 1000) : 0;
  }

  function remember(done, disk) {
    if (!frame || !Mly.ui) return;
    let cur = currentMs();
    // While a resumed episode is still seeking, keep the saved position instead of 0.
    if (frame.resumeFrom) {
      if (cur >= frame.resumeFrom - 5000) frame.resumeFrom = 0;
      else if (!done) cur = frame.resumeFrom;
    }
    if (disk !== false) lastDisk = Date.now();
    Mly.ui.rememberPlayback(frame, cur, durationMs(), !!done, disk);
  }
  function save() { if (frame) { try { remember(false); } catch (e) {} } }
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
  window.addEventListener("pagehide", save);
  window.addEventListener("beforeunload", save);

  function isPaused() {
    if (usingAv && window.webapis && window.webapis.avplay) {
      try { return window.webapis.avplay.getState() !== "PLAYING"; } catch (e) { return false; }
    }
    return !video || video.paused;
  }

  function controls() {
    return [...document.querySelectorAll("#player-ctl [data-pc]")];
  }
  function usable(btn) { return btn && !btn.disabled && !btn.hidden; }

  function subtitleList() {
    const v = frame && frame.videos[frame.videoIndex];
    return (v && v.subtitles) || [];
  }

  function show() {
    if (locked && !nextTimer) return;
    const shade = document.getElementById("player-shade");
    if (shade) shade.classList.add("is-shown");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!frame || ctl >= 0 || qualityOpen || isPaused()) return;
      const el = document.getElementById("player-shade");
      if (el) el.classList.remove("is-shown");
    }, HIDE_MS);
  }

  function paintChrome() {
    const bar = document.getElementById("player-bar");
    const knob = document.getElementById("player-knob");
    const cur = document.getElementById("player-cur");
    const durEl = document.getElementById("player-dur");
    const time = document.getElementById("player-time");
    const list = document.getElementById("player-qualities");
    const q = document.getElementById("player-quality");
    const dur = durationMs();
    const now = currentMs();
    const ratio = dur ? Math.min(1, now / dur) : 0;
    if (bar) bar.style.transform = "scaleX(" + ratio + ")";
    if (knob) knob.style.left = (ratio * 100).toFixed(2) + "%";
    if (cur) cur.textContent = fmt(now);
    if (durEl) durEl.textContent = fmt(dur);
    if (time) time.textContent = fmt(now) + " / " + fmt(dur);
    if (q && frame) q.textContent = shortQuality(frame.videos[frame.videoIndex]);
    const pop = document.getElementById("player-skip");
    if (pop) {
      const r = locked ? null : activeSkip();
      pop.hidden = !r;
      if (r) {
        const label = (r.type === "op" ? "Salta sigla" : "Salta finale");
        const span = pop.querySelector(".skip-label");
        if (span && span.textContent !== label) span.textContent = label;
      }
    }
    const paused = isPaused();
    const center = document.getElementById("player-center");
    if (center) {
      center.hidden = !paused || !frame || !(video && video.readyState >= 2 || usingAv);
    }
    const shade = document.getElementById("player-shade");
    if (shade && locked && !nextTimer) { shade.classList.remove("is-shown"); shade._sticky = false; }
    else if (shade && (paused || ctl >= 0 || qualityOpen)) { shade.classList.add("is-shown"); shade._sticky = true; }
    else if (shade && shade._sticky) { shade._sticky = false; show(); }
    const btns = controls();
    btns.forEach((btn) => {
      const id = btn.dataset.pc;
      if (id === "play") {
        const want = paused ? "play" : "pause";
        if (btn.dataset.state !== want) {
          btn.dataset.state = want;
          btn.innerHTML = paused ? PLAY_SVG : PAUSE_SVG;
          btn.setAttribute("aria-label", paused ? "Riproduci" : "Pausa");
        }
      } else if (id === "prev") btn.disabled = prevOf() < 0;
      else if (id === "next") btn.disabled = nextOf() < 0;
      else if (id === "quality") {
        const label = qualityButtonLabel();
        const span = btn.querySelector(".pctl-label");
        if (span && span.textContent !== label) span.textContent = label;
        btn.setAttribute("aria-label", "Qualità " + label);
        btn.disabled = !frame || frame.videos.length < 2;
      }
      else if (id === "subs") {
        // Solo se la sorgente fornisce davvero dei sottotitoli: altrimenti il pulsante non c'è.
        const subs = subtitleList();
        btn.hidden = !subs.length;
        const label = subIndex < 0 ? "Sottotitoli: no" : "Sottotitoli: " + ((subs[subIndex] && subs[subIndex].label) || ("Traccia " + (subIndex + 1)));
        const span = btn.querySelector(".pctl-label");
        if (span && span.textContent !== label) span.textContent = label;
      }
    });
    if (ctl >= 0 && !usable(btns[ctl])) ctl = btns.findIndex(usable);
    btns.forEach((btn, i) => btn.classList.toggle("is-focused", i === ctl));
    if (list) list.hidden = !qualityOpen;
    if (!qualityOpen) paintChrome._qi = -1;
    if (qualityOpen && list) {
      [...list.querySelectorAll("button")].forEach((btn, i) => {
        btn.classList.toggle("is-focused", i === qualityIndex);
        btn.classList.toggle("is-current", frame && i === frame.videoIndex);
        if (i === qualityIndex && paintChrome._qi !== qualityIndex) {
          paintChrome._qi = qualityIndex;
          btn.scrollIntoView({ block: "nearest" });
        }
      });
    }
  }

  function applySubtitles() {
    if (!video) return;
    const tracks = video.textTracks || [];
    for (let i = 0; i < tracks.length; i++) tracks[i].mode = i === subIndex ? "showing" : "disabled";
  }
  function loadSubtitles() {
    if (!video) return;
    [...video.querySelectorAll("track")].forEach((t) => t.remove());
    subtitleList().forEach((t, i) => {
      const el = document.createElement("track");
      el.kind = "subtitles";
      el.label = t.label || ("Traccia " + (i + 1));
      el.src = t.file;
      video.appendChild(el);
    });
    applySubtitles();
  }

  function fmt(ms) {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    const m = Math.floor(s / 60);
    return m + ":" + String(s % 60).padStart(2, "0");
  }

  const OFFLINE_ROOM = "Stanza privata o offline";

  function sourceLabel() {
    if (!frame || !frame.sourceId || !Mly.memory || !Mly.memory.extensions) return "";
    const src = Mly.memory.extensions[String(frame.sourceId)];
    return src ? ((src.name || "") + " " + (src.baseUrl || "")) : "";
  }
  function stripchatContext(url) {
    return /stripchat|doppiocdn|saawsedge/i.test(String(url || "") + " " + sourceLabel());
  }
  function playlistSeconds(text) {
    const parts = String(text || "").match(/#EXTINF:([0-9.]+)/gi) || [];
    return parts.reduce((sum, line) => sum + parseFloat(line.split(":")[1]), 0);
  }
  // The 12s "Find the real thing on STRIPCHAT.COM" clip is a short VOD.
  // A public room is a live playlist and is left alone. No HD bypass.
  function isPlaceholderPlaylist(text, url) {
    const body = String(text || "");
    const where = body + "\n" + String(url || "");
    if (/find the real thing/i.test(where) && /stripchat/i.test(where)) return true;
    if (!stripchatContext(url) && !/stripchat|doppiocdn|saawsedge/i.test(where)) return false;
    const vod = /#EXT-X-ENDLIST/i.test(body) || /PLAYLIST-TYPE:\s*VOD/i.test(body);
    const dur = playlistSeconds(body);
    return vod && dur >= 8 && dur <= 16;
  }
  async function isPlaceholderStream(url) {
    if (!stripchatContext(url) || !/\.m3u8(\?|$)/i.test(url)) return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const text = await fetch(url, { credentials: "omit", signal: ctrl.signal }).then((r) => r.text());
      if (isPlaceholderPlaylist(text, url)) return true;
      if (/#EXTINF:/i.test(text)) return false;
      const next = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && l.charAt(0) !== "#");
      if (!next) return false;
      const abs = new URL(next, url).href;
      const nested = await fetch(abs, { credentials: "omit", signal: ctrl.signal }).then((r) => r.text());
      return isPlaceholderPlaylist(nested, abs);
    } catch (e) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  function blockOfflineRoom() {
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    if (video) {
      try { video.pause(); } catch (e) {}
      video.removeAttribute("src");
      try { video.load(); } catch (e) {}
    }
    showError(OFFLINE_ROOM);
    paintChrome();
  }

  // Video e audio di Chaturbate sono due playlist. Il lettore le riunisce in un
  // master locale e blocca la qualità più alta. LL-HLS (i pezzi da una frazione
  // di secondo) sulla TV si pianta: si usano i segmenti interi, stessa risoluzione.
  function sourceFor(chosen) {
    const raw = chosen && chosen.url || "";
    const audio = chosen && chosen.audios && chosen.audios[0] && (chosen.audios[0].file || chosen.audios[0].url);
    if (!audio || !/\.m3u8(\?|$)/i.test(raw)) return { url: raw, hls: /\.m3u8(\?|$)/i.test(raw) };
    const master = [
      "#EXTM3U",
      "#EXT-X-VERSION:6",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="' + String(audio).replace(/"/g, "%22") + '"',
      '#EXT-X-STREAM-INF:BANDWIDTH=10000000,AUDIO="a"',
      raw,
    ].join("\n");
    const blob = URL.createObjectURL(new Blob([master], { type: "application/vnd.apple.mpegurl" }));
    return { url: blob, hls: true, blob: true };
  }

  async function playUrl(target, startMs) {
    const chosen = target && typeof target === "object" ? target : { url: target };
    const url = chosen.url;
    if (await isPlaceholderStream(url)) { blockOfflineRoom(); return; }
    const src = sourceFor(chosen);
    if (hlsBlob) { try { URL.revokeObjectURL(hlsBlob); } catch (e) {} hlsBlob = null; }
    if (src.blob) hlsBlob = src.url;
    // Un MP4 che chiede Referer, Origin o Cookie non può partire nel tag video:
    // si apre subito sul lettore Samsung. Se quello rifiuta il file, si torna al tag.
    if (!src.hls && needsNativeHeaders(chosen) && avReady() && !chosen._avTried) {
      playWithAv(chosen, startMs, () => playInBrowser(chosen, src, startMs));
      return;
    }
    playInBrowser(chosen, src, startMs);
  }

  function playInBrowser(chosen, src, startMs) {
    const url = chosen.url;
    const useAv = !chosen._avTried && Mly.memory.settings.useAvPlay && window.webapis && window.webapis.avplay && !/\.m3u8(\?|$)/i.test(url);
    if (useAv) {
      // Con Referer, Origin o Cookie si usa lo stesso invio header della diretta.
      if (hasStreamHeaders(chosen)) {
        playWithAv(chosen, startMs);
        return;
      }
      usingAv = true;
      const av = window.webapis.avplay;
      try {
        av.open(url);
        av.setDisplayRect(0, 0, 1920, 1080);
        av.setListener({
          onstreamcompleted: () => onEnded(),
          onerror: () => showError("Samsung AVPlay non riesce ad aprire questo flusso e per questo indirizzo non c'è alternativa."),
        });
        av.prepareAsync(() => {
          if (startMs > 3000) { try { av.seekTo(startMs); } catch (e) {} }
          av.play();
          startAvClock();
          armSkip();
        }, () => showError("Samsung AVPlay non riesce a preparare questo flusso."));
        return;
      } catch (e) {
        usingAv = false;
      }
    }
    if (src.hls && pandaFirst(chosen) && avReady() && !chosen._avTried) {
      playWithAv(chosen, startMs);
      return;
    }
    if (src.hls && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({
        autoStartLoad: false,
        capLevelToPlayerSize: false,
        startLevel: -1,
        testBandwidth: false,
        lowLatencyMode: false,
        liveDurationInfinity: true,
        enableWorker: true,
        maxBufferLength: 12,
        maxMaxBufferLength: 20,
        backBufferLength: 10,
        manifestLoadingTimeOut: 8000,
        levelLoadingTimeOut: 8000,
        fragLoadingTimeOut: 8000,
        fragLoadingMaxRetry: 2,
        levelLoadingMaxRetry: 2,
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        const locked = lockHighest(hls);
        if (locked.height > 1) lockedHeight = locked.height;
        paintChrome();
        hls.startLoad(startMs > 3000 ? startMs / 1000 : -1);
        video.play().catch(() => {});
      });
      hls.on(window.Hls.Events.LEVEL_LOADED, (_, data) => {
        const details = data && data.details;
        if (!details || !stripchatContext(url) || details.live) return;
        const dur = details.totalduration || 0;
        if (dur >= 8 && dur <= 16) blockOfflineRoom();
      });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (!data || !data.fatal) return;
        // Errore di rete (anche status 0, senza CORS): se il video ha chiesto
        // Referer, Origin o User-Agent si passa subito al lettore Samsung.
        // Chaturbate e SOOP restano su hls.js finché la playlist si apre.
        if (hlsNetFatal(data) && hasStreamHeaders(chosen) && !usingAv && !chosen._avTried) {
          chosen._avTried = true;
          if (avReady()) {
            playWithAv(chosen, startMs);
            return;
          }
          showError("Riproduzione HLS non riuscita (" + data.type + "). Manca webapis, quindi il lettore Samsung non parte. " + headerNote() + "\n" + appDiag("hls.js", hlsStatus(data) + " · webapis assente"));
          return;
        }
        showError("Riproduzione HLS non riuscita (" + data.type + "). " + headerNote() + "\n" + appDiag("hls.js", hlsStatus(data)));
      });
      hls.attachMedia(video);
      hls.loadSource(src.url);
      return;
    }
    if (src.hls) {
      showError("Questo flusso è HLS e hls.js non è disponibile, quindi non si può scegliere la variante più alta.");
      return;
    }
    video.src = url;
    const start = () => {
      if (stripchatContext(url) && isFinite(video.duration) && video.duration >= 8 && video.duration <= 16) {
        blockOfflineRoom();
        return;
      }
      if (startMs > 3000 && startMs < (video.duration || 1e12) * 1000 * 0.9) {
        try { video.currentTime = startMs / 1000; } catch (e) {}
      }
      video.play().catch(() => {});
    };
    if (video.readyState >= 1) start();
    else video.addEventListener("loadedmetadata", start, { once: true });
  }

  function headerNote() {
    return "Se il file richiede Cookie, Referer o User-Agent, questa TV non può inviarli. L'app non aggira questo limite.";
  }

  function setWaiting(on) {
    const el = document.getElementById("player-wait");
    if (el) el.hidden = !on;
  }
  function clearError() {
    const el = document.getElementById("player-error");
    if (!el) return;
    el.hidden = true;
    el.textContent = "";
  }
  function showError(msg) {
    setWaiting(false);
    if (locked) { locked = false; show(); }
    const el = document.getElementById("player-error");
    if (el) { el.hidden = false; el.textContent = msg; }
  }

  function prevOf() {
    return frame && Mly.ui && Mly.ui.prevIndex ? Mly.ui.prevIndex(frame.episodes, frame.episodeIndex) : -1;
  }
  function nextOf() {
    return frame && Mly.ui && Mly.ui.nextIndex ? Mly.ui.nextIndex(frame.episodes, frame.episodeIndex) : -1;
  }
  // Fine episodio: solo alla fine vera del file (quindi dopo eventuali scene
  // dopo la sigla finale) parte un conto alla rovescia di 10 s per il prossimo
  // episodio. OK lo fa partire subito, Indietro lo annulla.
  let nextTimer = null;
  let nextLeft = 0;
  function cancelNext() {
    clearInterval(nextTimer);
    nextTimer = null;
    nextLeft = 0;
    const el = document.getElementById("player-next");
    if (el) el.hidden = true;
  }
  function paintNext() {
    const el = document.getElementById("player-next");
    if (!el) return;
    el.hidden = !nextTimer;
    const n = el.querySelector(".next-count");
    if (n) n.textContent = String(nextLeft);
  }
  function startNextCountdown() {
    cancelNext();
    nextLeft = 10;
    nextTimer = setInterval(() => {
      nextLeft--;
      if (nextLeft <= 0) { cancelNext(); nextEpisode(true); return; }
      paintNext();
    }, 1000);
    paintNext();
    show();
  }
  function onEnded() {
    // An empty video element fires "ended" while the real file is still loading.
    if (!played) return;
    remember(true);
    if (nextOf() >= 0) startNextCountdown();
  }

  function attach(next) {
    stop(true);
    frame = next;
    // Diretta con audio separato: si tiene solo la qualità più alta, senza scelta.
    if ((frame.videos || []).some((v) => v && v.audios && v.audios.length)) {
      frame.videos = [frame.videos[bestIndex(frame.videos)]];
    }
    frame.videoIndex = bestIndex(frame.videos);
    video = document.getElementById("player-video");
    const chosen = frame.videos[frame.videoIndex];
    paintChrome();
    if (!chosen || !chosen.url) {
      showError("Nessun flusso da riprodurre.");
      return;
    }
    // Rotella all'avvio e anche durante il buffering; sparisce appena ci sono fotogrammi.
    bindVideo(video);
    const start = frame.startAt || 0;
    frame.startAt = 0;
    frame.resumeFrom = start > 3000 ? start : 0;
    clearError();
    setWaiting(true);
    // The key that opened the player (OK, or Giù on some remotes) must not
    // also hit "episodio successivo" once this screen exists.
    ignoreKeysUntil = Date.now() + 450;
    playUrl(chosen, start);
    loadSubtitles();
    show();
    remember(false);
  }

  function seek(delta) {
    if (!video && !usingAv) return;
    if (usingAv && window.webapis) {
      try { window.webapis.avplay.seekTo(Math.max(0, currentMs() + delta)); } catch (e) {}
      return;
    }
    video.currentTime = Math.max(0, Math.min(video.duration || 1e9, video.currentTime + delta / 1000));
  }

  function toggle() {
    if (usingAv && window.webapis) {
      const av = window.webapis.avplay;
      try {
        if (av.getState() === "PLAYING") av.pause();
        else av.play();
      } catch (e) {}
      return;
    }
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function chooseQuality(i) {
    if (!frame || !frame.videos[i]) return;
    const at = currentMs();
    frame.videoIndex = i;
    qualityOpen = false;
    if (hls) { try { hls.destroy(); } catch (e) {} hls = null; }
    if (video) {
      video.pause();
      video.removeAttribute("src");
    }
    lockedHeight = 0;
    playUrl(frame.videos[i], at);
    subIndex = -1;
    loadSubtitles();
    paintChrome();
  }

  function prevEpisode() {
    if (!frame) return false;
    const n = prevOf();
    if (n < 0) return false;
    remember(false);
    Mly.ui.playEpisode(frame, n, 0);
    return true;
  }

  function nextEpisode(ended) {
    if (!frame) return false;
    const n = nextOf();
    if (n < 0) return false;
    if (!ended) remember(false);
    Mly.ui.playEpisode(frame, n, 0);
    return true;
  }

  function isBackKey(e) {
    return e.key === "Escape" || e.key === "BrowserBack" || e.key === "GoBack" || e.keyCode === 10009 || e.keyCode === 461 || e.keyCode === 8 && !e.key;
  }

  function openQuality() {
    qualityOpen = true;
    qualityIndex = frame.videoIndex;
  }

  let locked = false;
  let lastLockOk = 0;
  let lockTimer = null;
  // Issue #14: con il blocco attivo si vede solo un lucchetto grande al centro, per 2 s.
  function lockHint(text, ms, open) {
    const el = document.getElementById("player-lock");
    if (!el) return;
    const icon = el.querySelector(".lock-icon");
    const label = el.querySelector(".lock-text");
    if (icon) icon.innerHTML = open ? UNLOCK_SVG : LOCK_SVG;
    if (label) label.textContent = text;
    el.hidden = false;
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => { el.hidden = true; }, ms || 2000);
  }
  function press(id) {
    if (id === "lock") {
      locked = true;
      lastLockOk = 0;
      ctl = -1;
      qualityOpen = false;
      lockHint("OK due volte per sbloccare", 2000);
      paintChrome();
      return;
    }
    if (id === "prev") { if (!prevEpisode()) showError("Non c'è un episodio precedente."); }
    else if (id === "next") { if (!nextEpisode()) showError("Non c'è un episodio successivo."); }
    else if (id === "back10") seek(-10000);
    else if (id === "fwd10") seek(10000);
    else if (id === "play") toggle();
    else if (id === "skip") seek(SKIP_INTRO_MS);
    else if (id === "quality") { if (frame.videos.length > 1) openQuality(); }
    else if (id === "subs") {
      const subs = subtitleList();
      if (subs.length) { subIndex = subIndex + 1 >= subs.length ? -1 : subIndex + 1; applySubtitles(); }
    }
  }

  function moveCtl(step) {
    const btns = controls();
    for (let i = ctl + step; i >= 0 && i < btns.length; i += step) {
      if (usable(btns[i])) { ctl = i; return; }
    }
  }

  function openBar() {
    const btns = controls();
    // Issue #8: Giù apre i comandi con il focus sulla fila dei pulsanti in basso
    // (Salta intro, poi Qualità), non su Play né direttamente su Qualità.
    ctl = btns.findIndex((b) => b.dataset.pc === "skip" && usable(b));
    if (ctl < 0) ctl = btns.findIndex((b) => b.dataset.pc === "quality" && usable(b));
    if (ctl < 0) ctl = btns.findIndex(usable);
  }

  // Keys. Left/Right ±10 s, OK pause. Down opens the bottom bar on Salta intro
  // (issue #8). In the bar: Left/Right move, OK presses, Up or Back
  // leave it. Media keys work everywhere.
  function handleKey(e) {
    if (!frame) return false;
    if (Date.now() < ignoreKeysUntil) return true;
    // Lucchetto: i tasti non fanno niente (niente avanti/indietro per sbaglio).
    // Si sblocca premendo OK due volte; Play/Pausa del telecomando funziona ancora.
    if (locked) {
      const kk = e.key, kc = e.keyCode;
      if (kk === "MediaPlayPause" || kc === 10252) { toggle(); paintChrome(); return true; }
      if (kk === "Enter") {
        const now = Date.now();
        if (now - lastLockOk < 1500) { locked = false; lockHint("Sbloccato", 1500, true); return true; }
        lastLockOk = now;
        lockHint("Premi ancora OK per sbloccare", 1600);
        return true;
      }
      lockHint("OK due volte per sbloccare", 2000);
      return true;
    }
    const key = e.key;
    const code = e.keyCode;
    show();
    if (nextTimer) {
      if (key === "Enter") { cancelNext(); nextEpisode(true); return true; }
      if (isBackKey(e) || key.indexOf("Arrow") === 0) { cancelNext(); paintChrome(); return true; }
    }
    if (qualityOpen) {
      const n = frame.videos.length;
      if (key === "ArrowDown") qualityIndex = Math.min(n - 1, qualityIndex + 1);
      else if (key === "ArrowUp") qualityIndex = Math.max(0, qualityIndex - 1);
      else if (key === "Enter") chooseQuality(qualityIndex);
      else if (isBackKey(e)) qualityOpen = false;
      else return true;
      paintChrome();
      return true;
    }
    if (key === "MediaPlayPause" || code === 10252) { toggle(); paintChrome(); return true; }
    if (key === "MediaPlay" || code === 415) { if (isPaused()) toggle(); paintChrome(); return true; }
    if (key === "MediaPause" || code === 19) { if (!isPaused()) toggle(); paintChrome(); return true; }
    if (key === "MediaFastForward" || code === 417) { seek(10000); paintChrome(); return true; }
    if (key === "MediaRewind" || code === 412) { seek(-10000); paintChrome(); return true; }
    if (key === "MediaTrackNext" || code === 10233) { press("next"); paintChrome(); return true; }
    if (key === "MediaTrackPrevious" || code === 10232) { press("prev"); paintChrome(); return true; }
    if (ctl >= 0) {
      if (key === "ArrowLeft") moveCtl(-1);
      else if (key === "ArrowRight") moveCtl(1);
      else if (key === "Enter") press(controls()[ctl].dataset.pc);
      else if (key === "ArrowUp" || isBackKey(e)) ctl = -1;
      else if (key === "ArrowDown") { /* already on the bottom bar */ }
      else return false;
      paintChrome();
      return true;
    }
    if (key === "ArrowLeft") seek(-10000);
    else if (key === "ArrowRight") seek(10000);
    else if ((key === "Enter" || key === " ") && doSkip()) { /* OK durante la sigla: la salta */ }
    else if (key === "Enter" || key === " ") toggle();
    else if (key === "ArrowDown") openBar();
    else if (key === "ArrowUp") { /* reveals the overlay; does not jump to Qualità */ }
    else return false;
    paintChrome();
    return true;
  }

  function probeHls(url) {
    return new Promise((resolve, reject) => {
      const el = document.createElement("video");
      const engine = new window.Hls({ autoStartLoad: false, capLevelToPlayerSize: false, startLevel: 0 });
      const timer = setTimeout(() => { engine.destroy(); reject(new Error("HLS manifest timed out")); }, 8000);
      engine.on(window.Hls.Events.MANIFEST_PARSED, () => {
        const locked = lockHighest(engine);
        clearTimeout(timer);
        const info = { index: locked.index, height: locked.height, auto: engine.autoLevelEnabled, levels: engine.levels.map((l) => l.height) };
        engine.destroy();
        resolve(info);
      });
      engine.on(window.Hls.Events.ERROR, (_, data) => {
        if (data && data.fatal) { clearTimeout(timer); engine.destroy(); reject(new Error(data.type || "hls")); }
      });
      engine.attachMedia(el);
      engine.loadSource(url);
    });
  }

  Mly.player = {
    heightOf, bestIndex, lockHighest, attach, stop, isOpen, handleKey, probeHls, paintChrome, isPlaceholderStream,
    chooseQuality, nextEpisode, prevEpisode, save, press, SKIP_INTRO_MS, isPlaceholderPlaylist, OFFLINE_ROOM,
    isLocked: () => locked,
    cleanTitle, activeSkip, doSkip, loadSkipTimes, startNextCountdown, cancelNext, nextCountdown: () => (nextTimer ? nextLeft : 0),
    _frame: () => frame,
    state: () => ({ ctl, qualityOpen, subIndex, focused: (controls()[ctl] || {}).dataset ? controls()[ctl].dataset.pc : null }),
  };
})();
