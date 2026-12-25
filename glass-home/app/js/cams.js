/*
 * Glass Home - Reolink cameras in a picture-in-picture over the photo gallery.
 *
 * One camera or all of them in a grid; three sizes; the user moves it with the arrows.
 * Pictures come from the app's own service (/local/cam/N/snap), which holds the hub login.
 * Each camera refreshes as fast as the hub answers (one request in flight per camera), into a
 * hidden image that is swapped in only once loaded, so nothing flickers. Everything stops while
 * Glass Home is hidden (another app on screen) and starts again when it comes back.
 *
 * Remembered per TV (localStorage): on/off, layout, which camera, size and position.
 * Preview (desktop browser): ?cams=mock shows sample pictures instead of a hub.
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var cfg = GH.config || {};
  var ccfg = cfg.cameras || {};
  var D = GH.data;
  var ls = GH.ls || { get: function () { return null; }, set: function () {} };
  var stage = document.getElementById('stage');
  if (!stage || ccfg.enabled === false || !D) { GH.cams = null; return; }
  var mock = !!(cfg.preview && GH.query && GH.query.cams === 'mock');

  var KEY = 'gh.cams.v1';
  var W = 1920;
  var H = 1080;
  var MARGIN = 24;
  // Width of the whole picture-in-picture per size; height follows 16:9 per camera.
  var SIZES = ['xs', 's', 'm', 'l', 'xl'];
  var SIZE_NAMES = { xs: 'Extra small', s: 'Small', m: 'Medium', l: 'Large', xl: 'Extra large' };
  var WIDTHS = { xs: 400, s: 520, m: 720, l: 1000, xl: 1300 };
  // Vertical row: each tile this wide (capped so the row always fits the screen's height).
  var COL_WIDTHS = { xs: 240, s: 300, m: 380, l: 450, xl: 560 };
  var SINGLE_MS = ccfg.singleIntervalMs || 350;   // aim: about 3 pictures a second for one camera
  var GRID_MS = ccfg.gridIntervalMs || 900;       // per camera when showing them all

  var LAYOUTS = { grid: 1, column: 1, single: 1 };
  var saved = ls.get(KEY) || {};
  var st = {
    on: saved.on != null ? !!saved.on : !!ccfg.startOn,
    layout: LAYOUTS[saved.layout] ? saved.layout : (LAYOUTS[ccfg.layout] ? ccfg.layout : 'grid'),
    ch: typeof saved.ch === 'number' ? saved.ch : 0,
    size: WIDTHS[saved.size] ? saved.size : (WIDTHS[ccfg.size] ? ccfg.size : 'm'),
    sound: !!saved.sound,
    hide: Array.isArray(saved.hide) ? saved.hide.filter(function (n) { return typeof n === 'number'; }) : [],   // cameras left out
    x: typeof saved.x === 'number' ? saved.x : null,
    y: typeof saved.y === 'number' ? saved.y : null
  };
  var channels = [];
  var configured = false;
  var moving = false;
  var asked = false;           // the user opened the cameras in this session
  var tiles = [];
  var running = false;
  var gen = 0;                 // bumps on every rebuild, so old picture loops stop
  var retryMs = 0;
  var retryTimer = null;

  var root = document.createElement('div');
  root.id = 'cams';
  root.setAttribute('aria-hidden', 'true');
  // Before the dock in the page, so the dock (and menus, toasts) always paint over the cameras.
  var dockEl = document.getElementById('dock');
  if (dockEl && dockEl.parentNode === stage) stage.insertBefore(root, dockEl); else stage.appendChild(root);

  function save() {
    ls.set(KEY, { on: st.on, layout: st.layout, ch: st.ch, size: st.size, sound: st.sound, hide: st.hide, x: st.x, y: st.y });
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // The hub gives no name for an offline camera ("Camera 1"); config.cameras.names fills it in.
  function nameOf(c) {
    var names = ccfg.names || {};
    return names[c.n] && (!c.name || /^Camera\s?\d+$/i.test(c.name)) ? names[c.n] : c.name;
  }

  // ---------- geometry ----------
  // The cameras the user chose to show (settings panel), all of them if none are chosen.
  function picked() {
    var p = channels.filter(function (c) { return st.hide.indexOf(c.n) < 0; });
    return p.length ? p : channels;
  }

  function shown() {
    var p = picked();
    if (st.layout === 'single' || p.length <= 1) {
      var one = p.filter(function (c) { return c.n === st.ch; })[0] || p[0];
      return one ? [one] : [];
    }
    return p.slice(0, 4);
  }

  function box() {
    var n = shown().length;
    if (st.layout === 'column' && n > 1) {
      // One above the other: as wide as the size allows, but always fitting the screen's height.
      var fit = Math.floor(((H - 2 * MARGIN - (n - 1) * 6) / n) * 16 / 9);
      var wc = Math.min(COL_WIDTHS[st.size], fit);
      var hc = Math.round(wc * 9 / 16);
      return { w: wc, h: n * hc + (n - 1) * 6, cols: 1 };
    }
    var cols = n > 1 ? 2 : 1;
    var rows = n > 2 ? 2 : 1;
    var w = WIDTHS[st.size];
    var cw = (w - (cols - 1) * 6) / cols;
    var ch = Math.round(cw * 9 / 16);
    return { w: w, h: rows * ch + (rows - 1) * 6, cols: cols };
  }

  function place() {
    var b = box();
    if (st.x == null || st.y == null) { st.x = 78; st.y = 180; }        // under the Glass Home name
    st.x = Math.max(MARGIN, Math.min(W - MARGIN - b.w, st.x));
    st.y = Math.max(MARGIN, Math.min(H - MARGIN - b.h, st.y));
    root.style.left = st.x + 'px';
    root.style.top = st.y + 'px';
    root.style.width = b.w + 'px';
    root.style.height = b.h + 'px';
    root.style.gridTemplateColumns = b.cols > 1 ? '1fr 1fr' : '1fr';
  }

  // ---------- tiles ----------
  function build() {
    gen++;
    tiles.forEach(function (t) { killLive(t); killSoft(t); });   // close old streams first (the hub has a limit)
    tiles = [];
    root.textContent = '';
    root.classList.toggle('on', st.on);
    root.classList.toggle('moving', moving);
    if (!st.on) return;
    if (!configured || !channels.length) {
      // Not set up: say so only when the user asked for the cameras, not on every start.
      if (!asked) { root.classList.remove('on'); return; }
      var msg = el('div', 'cam-empty');
      msg.appendChild(el('div', 't', 'Cameras aren’t set up yet'));
      msg.appendChild(el('div', 's', 'On your phone, open this TV’s Glass Home page → Settings → Cameras.'));
      root.appendChild(msg);
      root.style.gridTemplateColumns = '1fr';
      place();
      return;
    }
    shown().forEach(function (c) {
      var t = { c: c, el: el('div', 'cam-tile waiting'), imgs: [new Image(), new Image()], front: 0, fails: 0 };
      t.imgs.forEach(function (im) { im.alt = ''; t.el.appendChild(im); });
      if (SOFT) { t.canvas = el('canvas', 'cam-canvas'); t.el.appendChild(t.canvas); }
      t.status = el('div', 'cam-status', 'Waking camera…');
      t.el.appendChild(t.status);
      t.el.appendChild(el('div', 'cam-name', nameOf(c)));
      t.el.appendChild(el('div', 'cam-speaker', '🔊'));
      root.appendChild(t.el);
      tiles.push(t);
    });
    place();
    applySound();
    start();
  }

  var mockCanvas = null;
  function mockFrame(n) {
    if (!mockCanvas) { mockCanvas = document.createElement('canvas'); mockCanvas.width = 640; mockCanvas.height = 360; }
    var g = mockCanvas.getContext('2d');
    var hues = [200, 30, 120, 280];
    var grad = g.createLinearGradient(0, 0, 640, 360);
    grad.addColorStop(0, 'hsl(' + hues[n % 4] + ',35%,38%)');
    grad.addColorStop(1, 'hsl(' + hues[n % 4] + ',40%,14%)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 640, 360);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.font = '600 28px sans-serif';
    g.fillText('Sample camera ' + (n + 1), 24, 52);
    g.font = '22px monospace';
    g.fillText(new Date().toLocaleTimeString(), 24, 330);
    return mockCanvas.toDataURL('image/jpeg', 0.7);
  }

  function snapUrl(n) {
    if (mock) return mockFrame(n);
    // Ask for a picture about as wide as the tile (640 or 1280), not the camera's full 4K/5MP.
    var tw = box().w / (tiles.length > 1 && st.layout === 'grid' ? 2 : 1);
    return D.media('/local/cam/' + n + '/snap') + '&w=' + (tw > 700 ? 1280 : 640) + '&t=' + Date.now();
  }

  function pump(t, g) {
    if (!running || g !== gen || t.playing || t.softPlaying) { t.pumping = false; return; }   // live video has taken over
    t.pumping = true;
    var back = t.imgs[1 - t.front];
    var t0 = Date.now();
    var baseTarget = tiles.length > 1 ? GRID_MS : SINGLE_MS;
    var target = quiet ? Math.max(2000, baseTarget) : baseTarget;
    back.onload = function () {
      if (g !== gen) return;
      // New picture goes on top of the old one, which stays visible underneath until the new one
      // has painted: no gap where the black tile shows through (that was the once-a-second flash).
      var old = t.imgs[t.front];
      back.style.zIndex = '2';
      old.style.zIndex = '1';
      back.classList.add('show');
      t.front = 1 - t.front;
      setTimeout(function () { if (t.imgs[t.front] !== old) old.classList.remove('show'); }, 150);
      t.fails = 0;
      t.shots = (t.shots || 0) + 1;
      t.el.classList.remove('waiting', 'offline');
      setTimeout(function () { pump(t, g); }, Math.max(0, target - (Date.now() - t0)));
    };
    back.onerror = function () {
      if (g !== gen) return;
      t.fails++;
      // The hub says it's offline (flat battery, out of Wi-Fi): say so, and only check now and then.
      if (t.c.online === false) {
        t.status.textContent = 'Offline - check it in the Reolink app';
        t.el.classList.add('offline');
        setTimeout(function () { pump(t, g); }, 30000);
        return;
      }
      // A battery camera can take a few seconds to wake; after several failures say so plainly.
      t.status.textContent = t.fails >= 4 ? 'Camera not answering' : 'Waking camera…';
      t.el.classList.toggle('offline', t.fails >= 4);
      setTimeout(function () { pump(t, g); }, t.fails >= 4 ? 5000 : 1500);
    };
    back.src = snapUrl(t.c.n);
  }

  // ---------- live video ----------
  // Each tile plays the hub's live stream (HTTP-FLV, relayed by the service) with flv.js. Until the
  // video is actually moving the tile shows snapshots, and if the stream fails or stalls it goes
  // back to snapshots and tries live again later - so a tile is never left blank.
  var flv = window.flvjs;
  var LIVE = !mock && ccfg.live !== false && !!(flv && flv.isSupported && flv.isSupported());
  var LIVE_RETRY_MS = [3000, 10000, 30000, 120000];

  // This TV keeps only one video player running (a second one pauses the first, sound or not).
  // So every camera is decoded in software (softcam.js: WebAssembly in a worker, drawn with WebGL),
  // and the TV's real player is used for just one: the camera being listened to, with its sound.
  // Snapshots fill in while a stream starts or reconnects, and if software decoding isn't possible.
  var SOFT = !mock && ccfg.soft !== false && !!GH.softcam;

  // quiet: something else needs the TV's processor (Glass Home's Spotify player is playing), so no
  // software decoding - fast stills instead - until it's over.
  var quiet = false;
  var banded = false;
  var launching = false;

  function wantsSoft(t) {
    return SOFT && !quiet && t.c.online !== false && !wantsLive(t);
  }

  function killSoft(t) {
    if (t.soft) { t.soft.stop(); t.soft = null; }
    clearTimeout(t.softRetry);
    if (t.canvas) t.canvas.classList.remove('show');
    t.softPlaying = false;
  }

  function startSoft(t, g) {
    if (!running || g !== gen || !wantsSoft(t) || t.soft) return;
    // A previous soft session on this tile disposed its WebGL context
    // (softcam stop -> WEBGL_lose_context.loseContext). getContext('webgl')
    // on that same canvas returns the still-lost context forever, so soft
    // decode would never resume (retries fail with 'no WebGL'). Give each new
    // session a fresh canvas so it gets a working context; the old one is
    // dropped and GC'd (freeing its GL objects too).
    if (t.canvas && t.canvas.parentNode) {
      var c2 = el('canvas', 'cam-canvas');
      t.canvas.parentNode.replaceChild(c2, t.canvas);
      t.canvas = c2;
    }
    var url = D.media('/local/cam/' + t.c.n + '/live') + '&q=' + liveQ() + '&t=' + Date.now();
    var began = 0;
    function onSoftEnded(why) {
      if (g !== gen) return;
      // Ended or stalled (battery cameras' live sessions end after about 5 minutes): stills while
      // it reconnects - straight away if it had been playing a while, waiting longer if it keeps failing.
      var ranLong = began && Date.now() - began > 60000;
      t.soft = null;
      t.softPlaying = false;
      if (t.canvas) t.canvas.classList.remove('show');
      t.softFails = ranLong ? 0 : (t.softFails || 0) + 1;
      if (t.softFails <= 2 || ranLong) liveLog(t, 'soft-ended', { why: why, ranS: began ? Math.round((Date.now() - began) / 1000) : 0, fails: t.softFails });
      if (!t.pumping) pump(t, g);
      var wait = ranLong ? 1000 : LIVE_RETRY_MS[Math.min(LIVE_RETRY_MS.length - 1, Math.max(0, t.softFails - 1))];
      t.softRetry = setTimeout(function () { startSoft(t, g); }, wait);
    }
    try {
      t.soft = GH.softcam.start(t.canvas, url, function (state, why) {
        if (g !== gen) return;
        if (state === 'playing') {
          began = Date.now();
          t.softPlaying = true;
          t.softFails = 0;
          if (t.canvas) t.canvas.classList.add('show');
          t.el.classList.remove('waiting', 'offline');
          return;
        }
        onSoftEnded(why);
      }, { maxFps: ccfg.softMaxFps || 15 });
    } catch (e) {
      onSoftEnded('start-exception');
    }
  }

  function liveCh() {
    var s = shown();
    var up = s.filter(function (c) { return c.online !== false; });
    var pick = up.filter(function (c) { return c.n === st.ch; })[0] || up[0];
    return pick ? pick.n : -1;
  }

  function wantsLive(t) {
    return LIVE && !quiet && t.c.online !== false && t.c.n === soundCh();
  }

  function wantsAudio(t) {
    return wantsLive(t) && !t.noAudio;
  }

  // After the sound is switched on/off or moved: live video goes to (or leaves) that camera.
  function retarget() {
    if (!running) return;
    var g = gen;
    tiles.forEach(function (t) {
      if (wantsLive(t)) {
        killSoft(t);                                 // the real player takes this one (with sound)
        if (!t.player) startLive(t, g);
      } else {
        if (t.player || t.playing) {
          killLive(t);
          t.liveFails = 0;
          if (!t.pumping) pump(t, g);               // stills until software decoding is running
        }
        if (wantsSoft(t) && !t.soft) startSoft(t, g);
      }
    });
  }

  function soundCh() {
    if (!st.sound) return -1;
    return liveCh();
  }

  function liveQ() {
    // One camera big: the clearer stream. Several small ones: the light stream each.
    return tiles.length > 1 ? (ccfg.gridQuality || 'sub') : (ccfg.singleQuality || 'ext');
  }

  function applySound() {
    var sc = soundCh();
    tiles.forEach(function (t) {
      var on = t.c.n === sc;
      t.el.classList.toggle('sound', on);
      if (t.video && t.video.muted !== !on) {
        t.video.muted = !on;
        if (on) {
          t.video.volume = 1;
          // Browsers may pause a video that is unmuted while playing: start it again.
          var pr = t.video.play();
          if (pr && pr.catch) pr.catch(function () { /* resumed by the watchdog */ });
        }
      }
    });
  }

  function killLive(t) {
    if (t.retryTimer) { clearTimeout(t.retryTimer); t.retryTimer = null; }
    if (t.chase) { clearInterval(t.chase); t.chase = null; }
    if (t.player) {
      var p = t.player;
      var onErr = t.onFlvError;
      t.player = null;
      t.onFlvError = null;
      if (onErr && p.off) { try { p.off(flv.Events.ERROR, onErr); } catch (e) { /* ignore */ } }
      try { p.pause(); } catch (e) { /* ignore */ }
      try { p.unload(); } catch (e) { /* ignore */ }
      try { p.detachMediaElement(); } catch (e) { /* ignore */ }
      // Defer destroy() so flv.js never sets its internal EventEmitter to null mid-emit.
      setTimeout(function () { try { p.destroy(); } catch (e) { /* already gone */ } }, 0);
    }
    if (t.video) {
      t.video.onplaying = null;
      t.video.onerror = null;
      t.video.classList.remove('show');
    }
    if (t.el) t.el.classList.remove('live');
    t.playing = false;
  }

  function startLive(t, g) {
    if (!running || g !== gen || !wantsLive(t)) return;      // sound moved or off meanwhile
    killLive(t);
    if (!t.video) {
      t.video = document.createElement('video');
      t.video.setAttribute('playsinline', '');
      t.video.muted = true;
      t.el.insertBefore(t.video, t.status);
    }
    var url = D.media('/local/cam/' + t.c.n + '/live') + '&q=' + liveQ() + '&t=' + Date.now();
    var p;
    try {
      // Reolink's FLV header says "no audio, no video" even when both are there, and flv.js
      // believes the header - so say what's in it. A camera found to have no sound (it never
      // started with audio expected) is retried without.
      t.withAudio = wantsAudio(t);
      p = flv.createPlayer({ type: 'flv', isLive: true, url: url, hasVideo: true, hasAudio: t.withAudio }, {
        enableWorker: false, enableStashBuffer: false, stashInitialSize: 128 * 1024,
        lazyLoad: false, autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 6, autoCleanupMinBackwardDuration: 3
      });
    } catch (e) { return liveFailed(t, g, 'create'); }
    t.player = p;
    var lastT = -1;
    var still = 0;
    var lastDecoded = -1;    // webkitDecodedFrameCount last tick: the real frame-progress signal
    var frozen = 0;          // consecutive ticks playing but with no newly decoded frame
    var started = Date.now();
    t.onFlvError = function (type, detail, info) {
      if (g !== gen || t.player !== p) return;
      liveLog(t, 'error', { type: String(type), detail: String(detail), info: String((info && (info.msg || info.code)) || '').slice(0, 120) });
      liveFailed(t, g, 'error ' + detail);
    };
    p.on(flv.Events.ERROR, t.onFlvError);
    t.video.onerror = function () {
      var e = t.video.error;
      liveLog(t, 'video-error', { code: e && e.code, msg: String((e && e.message) || '').slice(0, 120) });
    };
    t.video.onplaying = function () {
      if (g !== gen || t.player !== p) return;
      t.playing = true;
      t.liveFails = 0;
      t.video.classList.add('show');
      t.el.classList.remove('waiting', 'offline');
      t.el.classList.add('live');
      applySound();
      liveLog(t, 'playing', { q: liveQ(), afterMs: Date.now() - started, size: t.video.videoWidth + 'x' + t.video.videoHeight });
      // A few seconds in: is sound actually being decoded, and is this tile the one meant to be heard?
      setTimeout(function () {
        if (t.player !== p) return;
        var v = t.video;
        liveLog(t, 'check', { muted: v.muted, volume: v.volume, paused: v.paused,
          audioBytes: v.webkitAudioDecodedByteCount, videoBytes: v.webkitVideoDecodedByteCount,
          dropped: v.webkitDroppedFrameCount, decoded: v.webkitDecodedFrameCount,
          mse: p.mediaInfo ? { hasAudio: p.mediaInfo.hasAudio, audio: p.mediaInfo.audioCodec, video: p.mediaInfo.videoCodec } : null });
      }, 6000);
    };
    // Stay close to "now": a live picture that drifts seconds behind is worse than a dropped frame.
    // And notice a frozen stream (the hub ends battery-camera sessions after a few minutes).
    t.chase = setInterval(function () {
      if (g !== gen || t.player !== p) return;
      var v = t.video;
      var b = v.buffered;
      if (b && b.length) {
        var end = b.end(b.length - 1);
        if (end - v.currentTime > 1.2) v.currentTime = Math.max(0, end - 0.25);
      }
      // Paused by the TV (another video, an unmute): play again rather than sit frozen.
      if (t.playing && v.paused) {
        var rp = v.play();
        if (rp && rp.catch) rp.catch(function () { /* try again next second */ });
        if (!t.resumes) liveLog(t, 'resumed', { muted: v.muted });
        t.resumes = (t.resumes || 0) + 1;
      }
      if (v.currentTime === lastT) still++; else still = 0;
      lastT = v.currentTime;
      // A wedged decoder that is still being fed keeps currentTime moving (the
      // chase seek above changes it every tick), so 'still' never trips. Track
      // decoded-frame progress too: no new frame while playing for 6 s is a freeze.
      var dec = v.webkitDecodedFrameCount;
      if (t.playing && !v.paused && typeof dec === 'number' && dec === lastDecoded) frozen++; else frozen = 0;
      if (typeof dec === 'number') lastDecoded = dec;
      // Never started within 25 s (battery cameras wake slowly), or frozen for 6 s: try again.
      // Video arriving but never playing usually means a camera without sound: drop audio next time.
      if (!t.playing && Date.now() - started > 25000) {
        // Expected sound but never started twice: this camera has none; play it video-only.
        if (t.withAudio && (t.liveFails || 0) >= 1) t.noAudio = true;
        liveFailed(t, g, 'stall');
      } else if (t.playing && (still >= 6 || frozen >= 6)) liveFailed(t, g, 'stall');
    }, 1000);
    p.attachMediaElement(t.video);
    p.load();
    var pr = p.play();
    if (pr && pr.catch) pr.catch(function () { /* autoplay refused: stays muted below */ });
  }

  // What each tile's player did, into the TV's event log (a few per tile, so it never floods).
  function liveLog(t, what, data) {
    t.logged = (t.logged || 0) + 1;
    if (t.logged > 12 || !D.event) return;
    data = data || {};
    data.n = t.c.n;
    data.what = what;
    data.tiles = tiles.length;
    D.event('cam-live', data);
  }

  function liveFailed(t, g, why) {
    var v = t.video;
    liveLog(t, 'failed', { why: why, fails: (t.liveFails || 0) + 1, noAudio: !!t.noAudio,
      buffered: v && v.buffered && v.buffered.length ? Math.round((v.buffered.end(v.buffered.length - 1) - v.buffered.start(0)) * 10) / 10 : 0,
      ready: v && v.readyState, decoded: v && v.webkitDecodedFrameCount });
    killLive(t);
    if (g !== gen || !running) return;
    t.liveFails = (t.liveFails || 0) + 1;
    t.lastLiveError = why;
    // Back to snapshots meanwhile, then try live again, waiting longer each time.
    if (!t.pumping) pump(t, g);
    var wait = LIVE_RETRY_MS[Math.min(LIVE_RETRY_MS.length - 1, t.liveFails - 1)];
    t.retryTimer = setTimeout(function () { t.retryTimer = null; startLive(t, g); }, wait);
  }

  // Once a minute while showing: pictures per second each camera actually showed (snapshots or
  // live frames), for checking speed from the PC.
  setInterval(function () {
    if (!running || !D.event) return;
    var out = {};
    tiles.forEach(function (t) {
      var v = t.video;
      var d = t.playing && v && v.webkitDecodedFrameCount != null ? v.webkitDecodedFrameCount : null;
      var live = d != null && t.lastDecoded != null && d >= t.lastDecoded ? (d - t.lastDecoded) / 60 : null;
      t.lastDecoded = d;
      var snaps = ((t.shots || 0) / 60);
      t.shots = 0;
      var sf = t.soft ? t.soft.frames : 0;
      var soft = t.softPlaying && t.lastSoft != null && sf >= t.lastSoft ? (sf - t.lastSoft) / 60 : null;
      t.lastSoft = t.soft ? sf : null;
      out['c' + t.c.n] = (t.playing ? 'live+sound ' + (live == null ? '?' : live.toFixed(1)) :
        t.softPlaying ? 'live ' + (soft == null ? '?' : soft.toFixed(1)) : 'stills ' + snaps.toFixed(2)) + '/s';
    });
    D.event('cam-rate', out);
  }, 60000);

  function start() {
    if (!st.on || banded || launching || document.hidden || !tiles.length) return;
    running = true;
    var g = gen;
    // Stagger the cameras so the hub isn't asked for all of them at the same instant.
    tiles.forEach(function (t, i) {
      setTimeout(function () {
        pump(t, g);                                  // a picture straight away while live starts
        if (wantsLive(t)) setTimeout(function () { startLive(t, g); }, 400);
        else if (wantsSoft(t)) setTimeout(function () { startSoft(t, g); }, 400);
      }, i * 500);                                   // one new stream at a time: easier on the hub and the TV
    });
  }

  function stop() {
    running = false;
    gen++;
    tiles.forEach(function (t) { killLive(t); killSoft(t); });
  }

  // ---------- data ----------
  function load(refresh) {
    if (mock) {
      configured = true;
      channels = [0, 1, 2, 3].map(function (n) { return { n: n, name: ['Front door', 'Driveway', 'Backyard', 'Side gate'][n], online: true }; });
      build();
      return;
    }
    if (!D.cams) return;
    D.cams(refresh).then(function (r) {
      if (!r) {
        // The service may still be starting (it starts with the TV, alongside this app), or the
        // hub was slow: try again soon, backing off, and use the saved list if the hub is away.
        if (refresh) return load(false);
        retryMs = Math.min(60000, (retryMs || 2500) * 2);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(function () { load(true); }, retryMs);
        return;
      }
      retryMs = 0;
      configured = !!r.configured;
      channels = r.channels || [];        // asleep or offline cameras stay: the tile says so
      if (!channels.some(function (c) { return c.n === st.ch; }) && channels.length) st.ch = channels[0].n;
      build();
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stop(); return; }
    if (st.on && !banded && !launching) { gen++; build(); }
  });

  // ---------- public ----------
  var api = {
    isOn: function () { return st.on; },
    layout: function () { return st.layout; },
    count: function () { return channels.length; },
    toggle: function () { return api.set(!st.on); },
    set: function (on) {
      st.on = !!on;
      asked = true;
      save();
      if (!st.on) stop();
      if (st.on && !channels.length) load(true); else build();
      return st.on;
    },
    setLayout: function (l) { st.layout = LAYOUTS[l] ? l : 'grid'; st.on = true; asked = true; save(); build(); },
    next: function () {
      if (!channels.length) return '';
      var i = 0;
      for (var k = 0; k < channels.length; k++) if (channels[k].n === st.ch) i = k;
      st.ch = channels[(i + 1) % channels.length].n;
      st.layout = 'single';
      st.on = true;
      asked = true;
      save();
      build();
      // Use nameOf() (config override), like every other name path, so the
      // 'Next camera' toast matches the tile label instead of the hub's name.
      var sel = channels.filter(function (c) { return c.n === st.ch; })[0];
      return sel ? nameOf(sel) : '';
    },
    cycleSize: function () {
      return api.stepSize(1, true);
    },
    // ---- for the settings panel (campanel.js) ----
    info: function () {
      var sc = soundCh();
      return {
        on: st.on, layout: st.layout, size: st.size, sizeName: SIZE_NAMES[st.size], sound: st.sound,
        soundFrom: sc, configured: configured,
        cameras: channels.map(function (c) { return { n: c.n, name: nameOf(c), online: c.online !== false, shown: st.hide.indexOf(c.n) < 0 }; })
      };
    },
    // Show or leave out one camera (at least one always stays).
    setShown: function (n, on) {
      var i = st.hide.indexOf(n);
      if (on && i >= 0) st.hide.splice(i, 1);
      if (!on && i < 0) {
        if (channels.filter(function (c) { return st.hide.indexOf(c.n) < 0 && c.n !== n; }).length === 0) return false;
        st.hide.push(n);
      }
      st.on = true;
      asked = true;
      save();
      build();
      return true;
    },
    // dir -1/+1 through Extra small .. Extra large; wraps only when asked (the old menu's cycle).
    stepSize: function (dir, wrap) {
      var i = SIZES.indexOf(st.size) + dir;
      if (wrap) i = (i + SIZES.length) % SIZES.length;
      i = Math.max(0, Math.min(SIZES.length - 1, i));
      st.size = SIZES[i];
      save();
      place();
      return SIZE_NAMES[st.size];
    },
    // Sound from camera n (or off with n < 0); in one-camera layout that camera is the one shown.
    setSoundFrom: function (n) {
      if (n < 0) return api.setSound(false);
      st.ch = n;
      st.sound = true;
      save();
      if (st.layout === 'single') build(); else { retarget(); applySound(); }
      return api.soundFrom();
    },
    startMove: function () {
      if (!st.on) api.set(true);
      moving = true;
      root.classList.add('moving');
    },
    move: function (dx, dy) {
      st.x = (st.x || 0) + dx;
      st.y = (st.y || 0) + dy;
      place();
    },
    endMove: function () {
      moving = false;
      root.classList.remove('moving');
      save();
    },
    isMoving: function () { return moving; },
    // Pause camera streams while in dock-only band mode over Live TV / HDMI.
    setBand: function (on) {
      on = !!on;
      if (on === banded) return;
      banded = on;
      if (on) stop();
      else if (st.on && !launching && !document.hidden) { gen++; build(); }
    },
    // Pause camera decoders/WebGL while cold-starting an external TV app.
    setLaunching: function (on) {
      on = !!on;
      if (on === launching) return;
      launching = on;
      if (on) stop();
      else if (st.on && !banded && !document.hidden) { gen++; build(); }
    },
    // Stills instead of software-decoded video while on (Glass Home's Spotify player is playing).
    setQuiet: function (on) {
      on = !!on;
      if (on === quiet) return;
      quiet = on;
      if (D.event) D.event('cams-quiet', { on: on });
      if (!running) return;
      var g = gen;
      tiles.forEach(function (t) {
        if (on) {
          killLive(t);
          killSoft(t);
          if (!t.pumping) pump(t, g);
        } else {
          if (wantsLive(t) && !t.player) startLive(t, g);
          else if (wantsSoft(t) && !t.soft) startSoft(t, g);
        }
      });
    },
    isLive: function () { return LIVE; },
    soundOn: function () { return st.sound; },
    // Sound comes from one camera at a time: the one shown, or in a grid/row the chosen one.
    setSound: function (on) {
      st.sound = !!on;
      save();
      retarget();                // the sound camera's player is restarted with (or without) audio
      applySound();
      return api.soundFrom();
    },
    soundFrom: function () {
      var sc = soundCh();
      var c = channels.filter(function (x) { return x.n === sc; })[0];
      return c ? nameOf(c) : '';
    },
    // In a grid or row: move the sound to the next camera, keeping the layout.
    nextSound: function () {
      var s = shown().filter(function (c) { return c.online !== false; });   // skip offline cameras
      if (!s.length) return '';
      var i = 0;
      for (var k = 0; k < s.length; k++) if (s[k].n === soundCh()) i = k;
      st.ch = s[(i + 1) % s.length].n;
      save();
      retarget();                // live video (and sound, if on) moves to that camera
      applySound();
      var c = channels.filter(function (x) { return x.n === st.ch; })[0];
      return c ? nameOf(c) : '';
    },
    reload: function () { load(true); }
  };
  GH.cams = api;
  // cams.js is deferred to load after the home screen has painted, so the
  // camera dock tile wasn't present at first rebuild; ask home to rebuild.
  if (GH.rebuildDock) GH.rebuildDock();

  load(true);                  // ask the hub at start, so a changed camera list shows at once
  // The hub's camera list rarely changes; check again now and then (names, a camera added), and
  // every 2 minutes while one is offline, so it comes back soon after it reconnects.
  var lastListAt = Date.now();
  setInterval(function () {
    if (document.hidden) return;
    var anyOff = channels.some(function (c) { return c.online === false; });
    if (Date.now() - lastListAt >= (anyOff ? 2 : 15) * 60 * 1000) { lastListAt = Date.now(); load(true); }
  }, 60 * 1000);
}());
