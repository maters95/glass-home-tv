/*
 * Glass Home - home screen.
 *
 * Remote keys (no registration needed): Left/Right move along the dock (no
 * wrap), OK opens, holding OK for 0.7 s opens a small menu (Move left, Move
 * right, Remove or Hide, Cancel), Back closes menus and does nothing at the
 * top level. While the app is hidden (another app in front) every timer and
 * animation is paused.
 */
(function () {
  'use strict';
  var GH = window.GH;
  var cfg = GH.config;
  var P = GH.platform;
  var D = GH.data;
  var Q = GH.query;
  var ls = GH.ls;
  var $ = function (id) { return document.getElementById(id); };

  // Dock geometry. Tiles are 156 px; with more than 9 items they shrink to no
  // less than 140 px, and past that the row scrolls (edges fade).
  var TILE_MAX = 156;
  var TILE_MIN = 140;
  var PADX = 28;                     // visual glass padding left/right
  var PADY = 26;
  var EDGE = 16;                     // room inside the clip for the enlarged tile
  var MAX_ROW = 1920 - 2 * (92 + PADX);
  var DOCK_BOTTOM = 120;
  var TILE = TILE_MAX;
  var GAP = 28;
  var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, ESC: 27, BACKSPACE: 8 };
  var YT_MODES = ['payload', 'uri', 'both'];
  var YT_MODE_NAMES = { payload: 'Smart Hub payload', uri: 'watch URL', both: 'payload + URL' };

  var stage = $('stage');
  var dock = $('dock');
  var viewport = $('dock-viewport');
  var row = $('dock-row');
  var label = $('label');
  var menu = $('menu');
  var panel = $('panel');
  var scrim = $('scrim');

  // Older-TV switches (config.js). ?photoService=0 tries the first in preview.
  var photoService = cfg.photoService !== false && Q.photoService !== '0';
  var smartHubLaunch = cfg.smartHubLaunch === true;

  var defs = cfg.apps;
  var defByKey = {};
  defs.forEach(function (d) { defByKey[d.key] = d; });

  var apps = {};
  var shortcuts = [];
  var items = [];
  var tileEls = {};
  var focus = 0;
  var bandMode = false;
  var liveSourcePending = false;
  var liveSourceShown = false;
  var focusKey = null;              // the tile the viewer chose; survives dock rebuilds
  var offset = 0;
  var mode = 'dock';
  var menuItems = [];
  var menuFocus = 0;
  var panelButtons = [];
  var panelFocus = 0;
  var panelRowFocus = 0;
  var confirmNewPw = 0;
  var waitEnterRelease = false;
  var releaseTimer = null;
  var enterDown = false;
  var longTimer = null;
  var longFired = false;
  var backdrop = null;
  var bundled = [];
  var serviceUp = null;
  var serviceError = null;
  var ensuring = false;
  var clockTimer = null;
  var pollTimer = null;
  var retryTimer = null;
  var storage = null;
  var hidden = ls.get('gh.hidden') || [];
  var appOrder = ls.get('gh.appOrder') || [];
  var inputOrder = ls.get('gh.inputOrder') || [];
  var ytMode = ls.get('gh.ytMode') || cfg.youtubeMode;
  if (YT_MODES.indexOf(ytMode) < 0) ytMode = 'payload';
  var LITE_MODES = ['auto', 'on', 'off'];
  var LITE_MODE_NAMES = { auto: 'Auto', on: 'Lite', off: 'Full' };
  var defaultLite = cfg.performanceLite === true ? 'on' : (cfg.performanceLite === false ? 'off' : 'auto');
  var liteMode = ls.get('gh.liteMode') || defaultLite;
  if (LITE_MODES.indexOf(liteMode) < 0) liteMode = 'auto';
  var probeForcedLite = false;

  function applyLiteMode() {
    var on = liteMode === 'on' || (liteMode === 'auto' && (probeForcedLite || (P.isTV && cfg.cameras && cfg.cameras.enabled && cfg.cameras.soft)));
    document.documentElement.classList.toggle('lite', !!on);
    if (backdrop) backdrop.opts.still = (Q.still === '1') || !!on;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function div(cls, text) {
    var e = document.createElement('div');
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---------- desktop preview: fit the 1920x1080 stage to the window ----------
  function fitStage() {
    var w = window.innerWidth;
    var h = window.innerHeight;
    if (w === 1920 && h === 1080) { stage.style.transform = ''; return; }
    var s = Math.min(w / 1920, h / 1080);
    stage.style.transform = 'translate(' + Math.round((w - 1920 * s) / 2) + 'px, ' + Math.round((h - 1080 * s) / 2) + 'px) scale(' + s + ')';
  }

  // ---------- toast ----------
  var toastTimer = null;
  function toast(text, ms) {
    var t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, ms || 3200);
  }
  GH.toast = toast;                  // for spotify.js (media-button messages)
  // Deferred modules (cams loads after first paint) call this when they
  // register, so their dock tile appears without waiting for a poll. cams
  // registers (and calls this) BEFORE it starts its streams, so re-assert
  // the current band state here: if we cold-started in band mode the camera
  // engine was not loaded yet when setBandMode(true) ran, so it would
  // otherwise start streaming hidden behind Live TV. setBand is idempotent
  // (a no-op when band is off), so this is safe on every rebuild.
  GH.rebuildDock = function () { try { if (GH.cams && GH.cams.setBand) GH.cams.setBand(bandMode); rebuildDock(); } catch (e) {} };

  // ---------- clock: "3:45 pm" and "Tuesday 21 October" ----------
  var timeFmt = null;
  var dateFmt = null;
  try {
    timeFmt = new Intl.DateTimeFormat(cfg.locale || undefined, { hour: 'numeric', minute: '2-digit' });
    dateFmt = new Intl.DateTimeFormat(cfg.locale || undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  } catch (e) { /* very old engine: fallback below */ }

  function renderClock() {
    var now = new Date();
    var main = '';
    var period = '';
    var dateText = '';
    if (timeFmt && timeFmt.formatToParts) {
      timeFmt.formatToParts(now).forEach(function (p) {
        if (p.type === 'dayPeriod') period = p.value.replace(/\./g, '').toLowerCase();
        else if (p.type === 'hour' || p.type === 'minute' || (p.type === 'literal' && p.value.indexOf(':') >= 0)) main += p.value;
      });
      var parts = {};
      dateFmt.formatToParts(now).forEach(function (p) { parts[p.type] = p.value; });
      dateText = [parts.weekday, parts.day, parts.month].join(' ');
    } else {
      var h = now.getHours();
      main = ((h % 12) || 12) + ':' + ('0' + now.getMinutes()).slice(-2);
      period = h < 12 ? 'am' : 'pm';
      dateText = now.toDateString();
    }
    var t = $('time');
    t.textContent = main.trim();
    if (period) { var s = document.createElement('span'); s.className = 'ampm'; s.textContent = period; t.appendChild(s); }
    $('date').textContent = dateText;
  }

  // ---------- dock model ----------
  function orderedAppKeys() {
    var keys = [];
    var keyById = {};
    Object.keys(apps).forEach(function (k) { keyById[apps[k].id] = k; });
    appOrder.forEach(function (k) {
      if (typeof k !== 'string') return;
      if (k.indexOf('ext:') === 0 && !apps[k]) k = keyById[k.slice(4)];
      if ((defByKey[k] || apps[k]) && keys.indexOf(k) < 0) keys.push(k);
    });
    defs.forEach(function (d) { if (keys.indexOf(d.key) < 0) keys.push(d.key); });
    Object.keys(apps || {}).forEach(function (k) { if (!defByKey[k] && keys.indexOf(k) < 0) keys.push(k); });
    return keys;
  }

  // HDMI inputs from config.js, in the order chosen with Move left/right;
  // inputs not moved yet follow, in config order. (?inputs=1 shows two sample
  // HDMI inputs and Live TV in preview.)
  var inputDefs = cfg.preview && Q.inputs === '1'
    ? [{ hdmi: 2, label: 'Games console' }, { hdmi: 3, label: 'Blu-ray' }, { tv: true, label: 'Live TV' }]
    : (cfg.inputs || []);
  var liveInputs = null;
  function inputKey(inp) { return inp.tv ? 'in:tv' : inp.av ? 'in:av' : 'in:' + inp.hdmi; }
  function orderedInputs() {
    // Ranked from the unsorted list: older engines sort in place, so indexOf
    // on the array being sorted can move under the comparator.
    function rank(inp) {
      var i = inputOrder.indexOf(inputKey(inp));
      return i < 0 ? inputOrder.length + inputDefs.indexOf(inp) : i;
    }
    return inputDefs.slice().sort(function (a, b) { return rank(a) - rank(b); });
  }

  function buildItems() {
    var list = [];
    var appItems = [];
    var seenApps = Object.create(null);
    orderedAppKeys().forEach(function (k) {
      var a = apps[k];
      // Hidden apps come back from +, so without the photo service (no +)
      // nothing stays hidden.
      if (!a || seenApps[a.id] || (a.discovered && P.isAppService(a.name)) || (cfg.excludedAppIds || []).indexOf(a.id) >= 0 ||
        (photoService && (hidden.indexOf(k) >= 0 || hidden.indexOf('ext:' + a.id) >= 0))) return;
      seenApps[a.id] = true;
      var def = defByKey[k];
      appItems.push({ kind: 'app', key: 'app:' + k, appKey: k, label: def ? def.label : (a.name || k), id: a.id,
        storeId: def ? def.storeId : null, icons: P.appIcons(a, def) });
    });
    var inputItems = [];
    orderedInputs().forEach(function (inp) {
      var k = inputKey(inp);
      if (photoService && hidden.indexOf(k) >= 0) return;
      if (!inp.tv && cfg.preview && Q.inputs !== '1') return;
      if (inp.hdmi && !inp.alwaysShow && liveInputs && !liveInputs.connected[inp.hdmi]) return;
      inputItems.push({ kind: 'input', key: k, appKey: k, label: inp.label, hdmi: inp.hdmi,
        source: inp.tv ? 'TV' : inp.av ? 'AV' : inp.hdmi, icon: inp.icon || null });
    });
    // Cameras need the service (it holds the hub login), so they only appear with it.
    var camItems = photoService && GH.cams ? [{ kind: 'cams', key: 'cams', label: 'Cameras', icon: 'img/tiles/cameras.svg' }] : [];
    list = cfg.inputsFirst ? inputItems.concat(camItems, appItems) : appItems.concat(inputItems, camItems);
    if (!photoService) return list;
    shortcuts.forEach(function (s) {
      list.push({
        kind: s.type === 'youtube' ? 'youtube' : 'web', key: 'sc:' + s.id, scId: s.id, label: s.name, url: s.url,
        videoId: s.videoId, playlistId: s.playlistId, start: s.start,
        icon: s.icon ? D.media(s.icon) : null, iconW: s.iconW || 0
      });
    });
    list.push({ kind: 'add', key: 'add', label: 'Add photos and shortcuts' });
    return list;
  }

  function signature(it) {
    return [it.kind, it.label, it.icon || '', (it.icons || []).join('|'), it.videoId || '', it.iconW || 0].join('|');
  }

  function hueFor(seed) {
    var h = 0;
    for (var i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    var hues = [196, 172, 214, 252, 328, 18, 38, 146];
    return hues[h % hues.length];
  }

  function hostOf(url) {
    var m = /^[a-z]+:\/\/(?:www\.)?([^\/?#:]+)/i.exec(url || '');
    return m ? m[1].toLowerCase() : '';
  }

  function monogram(face, it) {
    face.textContent = '';
    var hue = hueFor(hostOf(it.url) || it.label || '');
    face.style.background = 'linear-gradient(150deg, hsl(' + hue + ', 52%, 44%) 0%, hsl(' + ((hue + 28) % 360) + ', 58%, 22%) 100%)';
    var letter = String(it.label || hostOf(it.url) || '?').trim().charAt(0).toUpperCase();
    face.appendChild(div('monogram', letter));
  }

  // Looks at a site icon's corners and brightness so a transparent dark logo
  // gets a light plate and a transparent light logo stays on glass.
  function plateFor(img, face) {
    try {
      var c = document.createElement('canvas');
      c.width = 24; c.height = 24;
      var x = c.getContext('2d');
      x.drawImage(img, 0, 0, 24, 24);
      var d = x.getImageData(0, 0, 24, 24).data;
      var corners = [0, 23 * 4, 23 * 24 * 4, (23 * 24 + 23) * 4];
      var transparent = corners.some(function (i) { return d[i + 3] < 200; });
      if (!transparent) return;
      var sum = 0;
      var n = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        n += 1;
      }
      face.classList.add(n && sum / n < 110 ? 'plate-light' : 'plate-glass');
    } catch (e) { /* cross-origin or decode issue: leave as is */ }
  }

  function youTubeThumb(img, videoId, onFail) {
    var sizes = ['maxresdefault', 'hq720', 'sddefault', 'hqdefault'];
    var i = 0;
    function next() {
      if (i >= sizes.length) { onFail(); return; }
      img.src = 'https://i.ytimg.com/vi/' + videoId + '/' + sizes[i++] + '.jpg';
    }
    img.onerror = next;
    img.onload = function () { if (img.naturalWidth <= 120) next(); };
    next();
  }

  function plusGlyph() {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 48 48');
    s.setAttribute('class', 'plus');
    var p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M24 10v28M10 24h28');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '3.2');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('fill', 'none');
    s.appendChild(p);
    return s;
  }

  function makeTile(it) {
    var el = div('tile tile-' + it.kind);
    el.appendChild(div('glow'));
    var face = div('face');
    el.appendChild(face);
    var img;
    if (it.kind === 'app') {
      if (it.icons.length) {
        img = new Image();
        img.className = 'app-icon';
        img.alt = '';
        var iconIndex = 0;
        img.onload = function () {
          if (photoService) D.event('dock-icon', { app: it.label, loaded: true,
            source: /^file:\/\/\/opt\/share\/webappservice\//.test(img.src) ? 'Samsung Apps' :
              /-native\.(?:png|jpg)$/.test(img.src) ? 'published artwork' :
              /\/img\/tiles\//.test(img.src) ? 'Glass Home icon' : 'app package' });
        };
        img.onerror = function () {
          iconIndex += 1;
          if (iconIndex < it.icons.length) { img.src = it.icons[iconIndex]; return; }
          if (photoService) D.event('dock-icon', { app: it.label, loaded: false });
          face.textContent = ''; face.appendChild(div('name-fallback', it.label));
        };
        img.src = it.icons[0];
        face.appendChild(img);
      } else {
        face.appendChild(div('name-fallback', it.label));
      }
    } else if (it.kind === 'web') {
      if (it.icon) {
        img = new Image();
        img.alt = '';
        img.crossOrigin = 'anonymous';
        img.className = it.iconW && it.iconW < 120 ? 'site-icon small' : 'site-icon';
        img.onload = function () { plateFor(img, face); };
        img.onerror = function () { monogram(face, it); };
        img.src = it.icon;
        face.appendChild(img);
      } else {
        monogram(face, it);
      }
    } else if (it.kind === 'youtube') {
      img = new Image();
      img.alt = '';
      img.className = 'thumb';
      face.appendChild(img);
      var fail = function () { face.classList.add('no-thumb'); img.remove(); face.insertBefore(div('name-fallback', it.label), face.firstChild); };
      if (it.icon) {
        img.onerror = function () { if (it.videoId) youTubeThumb(img, it.videoId, fail); else fail(); };
        img.src = it.icon;
      } else if (it.videoId) {
        youTubeThumb(img, it.videoId, fail);
      } else {
        fail();
      }
      face.appendChild(div('play'));
    } else if (it.kind === 'input') {
      if (it.icon) {
        img = new Image();
        img.className = it.hdmi ? 'input-icon' : 'app-icon';
        img.alt = '';
        img.onload = function () {
          if (photoService) D.event('dock-icon', { app: it.label, loaded: true, source: 'Glass Home icon' });
        };
        img.onerror = function () {
          if (photoService) D.event('dock-icon', { app: it.label, loaded: false });
          img.remove(); face.insertBefore(div('name-fallback', it.label), face.firstChild);
        };
        img.src = it.icon;
        face.appendChild(img);
      } else {
        face.appendChild(div('name-fallback', it.label));
      }
      if (it.hdmi) face.appendChild(div('input-port', 'HDMI ' + it.hdmi));
    } else if (it.kind === 'cams') {
      img = new Image();
      img.className = 'app-icon';
      img.alt = '';
      img.src = it.icon;
      face.appendChild(img);
    } else {
      face.appendChild(plusGlyph());
    }
    face.appendChild(div('sheen'));
    return el;
  }

  function rebuildDock(keepKey) {
    var wanted = keepKey || focusKey;
    items = buildItems();
    var seen = {};
    var els = items.map(function (it) {
      var sig = signature(it);
      var cur = tileEls[it.key];
      if (!cur || cur.sig !== sig) {
        cur = { el: makeTile(it), sig: sig };
        tileEls[it.key] = cur;
      }
      seen[it.key] = true;
      return cur.el;
    });
    Object.keys(tileEls).forEach(function (k) { if (!seen[k]) delete tileEls[k]; });
    // Touch the DOM only when the row really changed: moving an element
    // restarts its CSS animations (the focus sheen would replay on every sync).
    var same = row.children.length === els.length;
    for (var c = 0; same && c < els.length; c++) same = row.children[c] === els[c];
    if (!same) {
      var frag = document.createDocumentFragment();
      els.forEach(function (el) { frag.appendChild(el); });
      row.textContent = '';
      row.appendChild(frag);
    }
    var idx = -1;
    for (var i = 0; i < items.length; i++) if (items[i].key === wanted) { idx = i; break; }
    setFocus(idx >= 0 ? idx : clamp(focus, 0, items.length - 1), true);
  }

  // ---------- room for the dock ----------
  // The dock keeps clear of the cameras and the Spotify card: it sits centred in the free space
  // between them at its own height, and its tiles shrink (then scroll) to fit that space.
  var dockCenter = 960;
  var maxRow = MAX_ROW;
  var tileMin = TILE_MIN;
  function freeSpace() {
    var h = dockHeight();
    var top = 1080 - DOCK_BOTTOM - h;
    var bottom = 1080 - DOCK_BOTTOM;
    var MIN_L = 92;
    var MAX_R = 1920 - 92;
    if (bandMode) return { L: MIN_L, R: MAX_R };
    var GAP_OUT = 24;
    var blocks = [];
    function avoid(x, y, w, hh) {
      if (!w || !hh || y >= bottom || y + hh <= top) return;           // not at the dock's height
      blocks.push([x - GAP_OUT, x + w + GAP_OUT]);
    }
    var cams = document.getElementById('cams');
    if (cams && cams.classList.contains('on')) {
      avoid(parseFloat(cams.style.left) || 0, parseFloat(cams.style.top) || 0, parseFloat(cams.style.width) || 0, parseFloat(cams.style.height) || 0);
    }
    var sp = document.getElementById('spotify');
    if (sp && sp.classList.contains('on')) avoid(sp.offsetLeft, sp.offsetTop, sp.offsetWidth, sp.offsetHeight);
    // The free gaps along the dock's line, between screen margins and the things in the way: widest wins.
    blocks.sort(function (a, b) { return a[0] - b[0]; });
    var best = null;
    var cursor = MIN_L;
    blocks.concat([[MAX_R, MAX_R]]).forEach(function (b) {
      var end = Math.min(b[0], MAX_R);
      if (end - cursor > (best ? best.R - best.L : 0)) best = { L: cursor, R: end };
      cursor = Math.max(cursor, b[1]);
    });
    if (!best || best.R - best.L < 400) return { L: MIN_L, R: MAX_R };   // no usable gap: the usual place
    return best;
  }
  function fitDock() {
    var f = freeSpace();
    var c = Math.round((f.L + f.R) / 2);
    var mr = Math.round(f.R - f.L - 2 * PADX);
    var tm = mr < MAX_ROW ? 96 : TILE_MIN;                            // squeezed: tiles may get smaller
    if (c === dockCenter && mr === maxRow && tm === tileMin) return false;
    dockCenter = c;
    maxRow = mr;
    tileMin = tm;
    dock.style.left = c + 'px';
    return true;
  }
  setInterval(function () { if (!document.hidden && items.length && fitDock()) layoutDock(); }, 1000);

  function sizeFor(n) {
    if (n * TILE_MAX + (n - 1) * 28 <= maxRow) return { tile: TILE_MAX, gap: 28 };
    var tile = Math.floor((maxRow - (n - 1) * 24) / n);
    return { tile: Math.max(tileMin, Math.min(TILE_MAX, tile)), gap: 24 };
  }

  function applySize(n) {
    var sz = sizeFor(n);
    if (sz.tile === TILE && sz.gap === GAP && dock.style.getPropertyValue('--tile')) return;
    TILE = sz.tile;
    GAP = sz.gap;
    dock.style.setProperty('--tile', TILE + 'px');
    dock.style.setProperty('--gap', GAP + 'px');
    dock.style.setProperty('--tile-radius', Math.round(TILE * 0.192) + 'px');
  }

  function dockHeight() { return TILE + 2 * PADY; }

  function layoutDock() {
    var n = items.length;
    fitDock();
    applySize(n);
    var rowW = n * TILE + (n - 1) * GAP;
    var viewW = Math.min(rowW, maxRow);
    viewport.style.width = (viewW + 2 * EDGE) + 'px';
    var x = focus * (TILE + GAP);
    var scrolling = rowW > maxRow;
    if (!scrolling) offset = 0;
    else {
      var margin = TILE * 0.75;
      if (x - offset < margin) offset = x - margin;
      if (x + TILE - offset > viewW - margin) offset = x + TILE - viewW + margin;
      offset = clamp(offset, 0, rowW - viewW);
    }
    row.style.transform = 'translate3d(' + (-offset) + 'px, 0, 0)';
    dock.classList.toggle('scrolling', scrolling);
    dock.classList.toggle('fade-left', scrolling && offset > 1);
    dock.classList.toggle('fade-right', scrolling && offset < rowW - viewW - 1);
    var dockW = viewW + 2 * PADX;
    var cx = dockCenter - dockW / 2 + PADX + x - offset + TILE / 2;
    // centred under the tile, but never off the screen (long video titles)
    var lw = label.offsetWidth || 0;
    var left = clamp(cx - lw / 2, 72, 1920 - 72 - lw);
    label.style.transform = 'translate3d(' + Math.round(left) + 'px, 0, 0)';
    return cx;
  }

  function setFocus(i, quiet) {
    if (!items.length) return;
    i = clamp(i, 0, items.length - 1);
    focus = i;
    items.forEach(function (it, idx) {
      var t = tileEls[it.key];
      if (t) t.el.classList.toggle('focused', idx === focus);
    });
    var text = items[focus].label;
    if (label.textContent !== text) label.textContent = text;
    if (mode === 'dock') label.classList.add('on');
    layoutDock();
    if (!quiet) {
      focusKey = items[focus].key;
      ls.set('gh.focus', focusKey);
    }
  }

  // ---------- opening things ----------
  // smartHubLaunch (older TVs): the photos, cameras and dock are hidden while an app
  // starts, to free graphics memory (on 2018-2020 TVs Netflix, Prime Video and Remote Access
  // start faster and reliably while #toast remains visible). They come back when Glass Home is
  // on screen again, if the launch fails, or after 8 s if the app never appears.
  var launchGuard = null;
  var launchingKey = null;
  var launchingAt = 0;
  var lastUserLaunch = null;
  function setLaunching(on) {
    clearTimeout(launchGuard);
    document.documentElement.classList.toggle('launching', on);
    if (GH.cams && GH.cams.setLaunching) GH.cams.setLaunching(!!on);
    if (!on) {
      launchingKey = null;
      launchingAt = 0;
      return;
    }
    if (backdrop) backdrop.pause();
    launchGuard = setTimeout(function () {
      if (!document.hidden) { setLaunching(false); if (backdrop) backdrop.resume(); }
    }, 8000);
  }

  function activate(it) {
    if (!it || document.hidden) return;
    if (it.kind === 'add') { openPanel(); return; }
    if (it.kind === 'cams') {
      if (!GH.cams.count()) { toast('Cameras aren’t set up yet: see Settings → Cameras on your phone'); return; }
      if (bandMode) setBandMode(false);
      if (photoService) D.event('cams', { panel: true });
      openCamPanel();
      return;
    }
    var now = Date.now();
    if (!cfg.preview && launchingKey === it.key && now - launchingAt < 3000) {
      toast((it.kind === 'input' ? 'Switching to ' : 'Opening ') + it.label + '…', 2200);
      return;
    }
    launchingKey = it.key;
    launchingAt = now;
    lastUserLaunch = {
      kind: it.kind, id: it.id || null, storeId: it.storeId || null,
      source: it.source || null, label: it.label, at: now, leftGlassHome: false, yields: 0
    };
    if (!cfg.preview) toast((it.kind === 'input' ? 'Switching to ' : 'Opening ') + it.label + '…', 2500);
    var p;
    var viaSmartHub = it.kind === 'app' && smartHubLaunch;
    if (viaSmartHub && !cfg.preview) setLaunching(true);
    if (photoService) D.event(it.kind === 'input' ? 'input' : 'launch', { kind: it.kind, id: it.kind === 'input' ? (it.hdmi ? 'HDMI' + it.hdmi : it.source) : (it.id || it.label) });
    if (it.kind === 'app') p = P.launchApp(it.id, viaSmartHub ? it.storeId : null);
    else if (it.kind === 'input') p = P.switchInput(it.source);
    else if (it.kind === 'web') p = P.openUrl(it.url);
    else p = P.openYouTube(it, ytMode);
    p.then(function (how) {
      if (String(how).indexOf('preview:') === 0) toast('Preview: would open ' + it.label);
      else if (how === 'youtube-home') toast('YouTube opened, but not at this video');
      else if (how === 'browser-home') toast('The browser opened without the address');
    }, function (e) {
      launchingKey = null;
      launchingAt = 0;
      if (lastUserLaunch && lastUserLaunch.at === now) lastUserLaunch = null;
      if (viaSmartHub) { setLaunching(false); if (backdrop && !document.hidden) backdrop.resume(); }
      if (it.kind === 'app') resolveApps();      // the saved app list may be out of date
      toast('Couldn’t open ' + it.label + (e && e.message ? ' (' + e.message + ')' : ''), 4500);
    });
  }

  // ---------- long-press menu ----------
  function groupOf(it) {
    if (it.kind === 'app' || it.kind === 'input') return items.filter(function (x) { return x.kind === it.kind; });
    return items.filter(function (x) { return x.kind === 'web' || x.kind === 'youtube'; });
  }

  function camsMenu() {
    var C = GH.cams;
    var many = C.count() > 1;
    return [
      { label: C.isOn() ? 'Hide cameras' : 'Show cameras', run: function () { C.toggle(); } },
      many ? { label: 'Layout: ' + { grid: 'grid', column: 'vertical row', single: 'one camera' }[C.layout()] + ' (change)',
        run: function () {
          var next = { grid: 'column', column: 'single', single: 'grid' }[C.layout()] || 'grid';
          C.setLayout(next);
          toast({ grid: 'All cameras in a grid', column: 'All cameras in a vertical row', single: 'One camera' }[next], 1500);
        } } : null,
      many ? { label: 'Next camera', run: function () { var n = C.next(); if (n) toast(n, 1500); } } : null,
      { label: C.soundOn() ? 'Sound off' : 'Sound on (live video)', run: function () {
        if (!C.isOn()) C.set(true);
        var from = C.setSound(!C.soundOn());
        toast(C.soundOn() ? 'Live video and sound' + (from ? ': ' + from : '') : 'Sound off', 1800);
      } },
      many && C.soundOn() && C.layout() !== 'single' ? { label: 'Sound from next camera', run: function () {
        toast('Sound: ' + C.nextSound(), 1800);
      } } : null,
      { label: 'Change size', run: function () { if (!C.isOn()) C.set(true); toast('Size: ' + C.cycleSize(), 1500); } },
      { label: 'Move picture', run: function () {
        C.startMove();
        mode = 'move';
        toast('Use the arrows to move the cameras. OK when done.', 4000);
      } },
      { label: 'Cancel', run: function () {} }
    ].filter(Boolean);
  }

  function openMenu() {
    var it = items[focus];
    if (!it || it.kind === 'add') return;
    if (it.kind === 'cams') {
      if (GH.camPanel && GH.cams.count()) return openCamPanel();     // the settings panel replaces the old menu
      menuItems = camsMenu();
      return showMenu(it);
    }
    var group = groupOf(it);
    var gi = group.indexOf(it);
    var S = GH.spotify;
    // The Spotify tile: player controls first, when Spotify is connected (Glass Home website → Settings).
    var spotItems = it.kind === 'app' && S && S.isConnected() && /spotify/i.test(it.label + ' ' + (it.id || '')) ? [
      { label: S.isPlaying() ? 'Pause' : 'Play', run: function () { spotCmd(S.isPlaying() ? 'pause' : 'play'); } },
      { label: 'Next track', run: function () { spotCmd('next'); } },
      { label: 'Previous track', run: function () { spotCmd('previous'); } },
      { label: S.isShown() ? 'Hide now-playing card' : 'Show now-playing card', run: function () {
        toast(S.setShown(!S.isShown()) ? 'Now-playing card on' : 'Now-playing card off', 1500);
      } }
    ] : [];
    menuItems = spotItems.concat([
      { label: 'Move left', disabled: gi <= 0, run: function () { moveItem(it, -1); } },
      { label: 'Move right', disabled: gi >= group.length - 1, run: function () { moveItem(it, 1); } },
      it.kind === 'web' || it.kind === 'youtube' ? { label: 'Remove', run: function () { removeShortcut(it); } }
        : photoService ? { label: 'Hide', run: function () { hideApp(it); } }
        : null,                           // apps and inputs: no + to bring them back
      { label: 'Cancel', run: function () {} }
    ]).filter(Boolean);
    showMenu(it);
  }

  // ---------- camera settings panel (campanel.js) ----------
  var moveFromPanel = false;
  function openCamPanel() {
    if (!GH.camPanel) return;
    GH.camPanel.onClose = function () {
      dock.classList.remove('dimmed');
      if (mode === 'campanel') mode = 'dock';
    };
    GH.camPanel.open(function () {
      GH.cams.startMove();
      mode = 'move';
      moveFromPanel = true;
      toast('Use the arrows to move the cameras. OK when done.', 3500);
    });
    mode = 'campanel';
    dock.classList.add('dimmed');
  }

  function leaveSpotify() {
    if (GH.spotify) GH.spotify.blur();
    dock.classList.remove('sp-away');
    mode = 'dock';
  }

  function spotCmd(c) {
    GH.spotify.cmd(c).then(function (r) { if (r.message) toast(r.message, 2500); });
  }

  function showMenu(it) {
    menuFocus = 0;
    while (menuItems[menuFocus].disabled) menuFocus += 1;
    menu.textContent = '';
    menu.appendChild(div('menu-title', it.label));
    menuItems.forEach(function (m) {
      var e = div('menu-item' + (m.disabled ? ' disabled' : ''), m.label);
      m.el = e;
      menu.appendChild(e);
    });
    renderMenuFocus();
    var cx = layoutDock();
    var w = menu.offsetWidth || 340;
    menu.style.left = Math.round(clamp(cx - w / 2, 48, 1920 - 48 - w)) + 'px';
    menu.style.bottom = (DOCK_BOTTOM + dockHeight() + 18) + 'px';
    mode = 'menu';
    menu.classList.add('open');
    dock.classList.add('dimmed');
  }

  function renderMenuFocus() {
    menuItems.forEach(function (m, i) { m.el.classList.toggle('focused', i === menuFocus); });
  }

  function closeMenu() {
    menu.classList.remove('open');
    dock.classList.remove('dimmed');
    mode = 'dock';
  }

  function moveItem(it, dir) {
    var group = groupOf(it);
    var gi = group.indexOf(it);
    var gj = gi + dir;
    if (gj < 0 || gj >= group.length) return;
    if (it.kind === 'app') {
      var keys = group.map(function (x) { return x.appKey; });
      var t = keys[gi]; keys[gi] = keys[gj]; keys[gj] = t;
      var full = orderedAppKeys().filter(function (k) { return keys.indexOf(k) < 0; });
      appOrder = keys.concat(full);
      ls.set('gh.appOrder', appOrder);
      rebuildDock(it.key);
      return;
    }
    if (it.kind === 'input') {
      var ins = group.map(function (x) { return x.key; });
      var u = ins[gi]; ins[gi] = ins[gj]; ins[gj] = u;
      // Keep the saved position of inputs not currently in the dock (hidden, or an HDMI port whose
      // device is asleep), as the app branch does — otherwise moving one input forgets the others.
      var fullIn = orderedInputs().map(inputKey).filter(function (k) { return ins.indexOf(k) < 0; });
      inputOrder = ins.concat(fullIn);
      ls.set('gh.inputOrder', inputOrder);
      rebuildDock(it.key);
      return;
    }
    var ids = shortcuts.map(function (s) { return s.id; });
    var a = ids.indexOf(it.scId);
    var b = a + dir;
    var before = shortcuts.slice();
    var tmp = shortcuts[a]; shortcuts[a] = shortcuts[b]; shortcuts[b] = tmp;
    rebuildDock(it.key);
    D.orderShortcuts(shortcuts.map(function (s) { return s.id; })).catch(function () {
      shortcuts = before;
      rebuildDock(it.key);
      toast('Couldn’t save the new order. Is the photo service running?');
    });
  }

  function hideApp(it) {
    if (hidden.indexOf(it.appKey) < 0) hidden.push(it.appKey);
    ls.set('gh.hidden', hidden);
    rebuildDock();
    toast(it.label + ' hidden. Show it again from + on the dock.');
  }

  function removeShortcut(it) {
    D.removeShortcut(it.scId).then(function () {
      shortcuts = shortcuts.filter(function (s) { return s.id !== it.scId; });
      rebuildDock();
      toast(it.label + ' removed');
    }, function () { toast('Couldn’t remove it. Is the photo service running?'); });
  }

  // ---------- + panel ----------
  function storageText() {
    if (!storage || !storage.available) return '';
    return (storage.available / 1e9).toFixed(1) + ' GB free on the TV';
  }

  function renderPanel() {
    var st = D.cached();
    var lan = st && st.lan;
    var url = lan && lan.url;
    $('panel-url').textContent = url || (serviceUp === false ? 'Not running yet' : 'Starting…');
    var pw = D.passwordView();
    $('panel-pw').textContent = pw.text || '—';
    $('panel-pw-note').textContent = pw.note || '';
    var users = (st && st.photos ? st.photos.length : 0);
    var scs = shortcuts.length;
    var bits = [bundled.length + ' nature photos', users + (users === 1 ? ' of your photos' : ' of yours'), scs + (scs === 1 ? ' shortcut' : ' shortcuts')];
    var free = storageText();
    if (free) bits.push(free);
    $('panel-stats').textContent = bits.join('  ·  ');

    panelButtons = [];
    panelButtons.push({ id: 'newpw', label: confirmNewPw ? 'Press OK again to confirm' : 'New password', cls: confirmNewPw ? 'armed' : '' });
    if (hidden.length) panelButtons.push({ id: 'unhide', label: 'Show hidden apps (' + hidden.length + ')' });
    panelButtons.push({ id: 'samsunghome', label: 'Samsung Home' });
    panelButtons.push({ id: 'close', label: 'Done' });
    if (cfg.preview || canShowLiveSource()) {
      panelButtons.push({ id: 'band', label: bandMode ? 'Full Glass Home' : 'Glass Home dock view', small: true });
    }
    panelButtons.push({ id: 'ytmode', label: 'YouTube links: ' + YT_MODE_NAMES[ytMode], small: true });
    panelButtons.push({ id: 'litemode', label: 'Effects: ' + LITE_MODE_NAMES[liteMode], small: true });
    panelButtons.push({ id: 'refreshapps', label: 'Refresh apps', small: true });
    panelFocus = clamp(panelFocus, 0, panelButtons.length - 1);
    panelRowFocus = clamp(panelRowFocus, 0, panelButtons.findIndex(function (b) { return b.small; }) - 1);

    var wrap = $('panel-buttons');
    wrap.textContent = '';
    var diag = $('panel-diag');
    diag.textContent = '';
    var svc = st && st.service;
    var line;
    if (serviceUp && svc) {
      line = 'Photo website running · ' + svc.node + ' (' + svc.engine + ') · port ' + svc.port +
        ' · data: ' + (svc.dataKind === 'app-data' ? 'app storage' : svc.dataKind) +
        (svc.pbkdf2 ? ' · sign-in check ' + svc.pbkdf2.ms + ' ms' : '');
    } else if (serviceUp === false) {
      line = 'Photo website not running' + (serviceError ? ' (' + serviceError + ')' : '') + ' · retrying';
    } else {
      line = 'Checking the photo website…';
    }
    panelButtons.forEach(function (b, i) {
      var e = div('pbtn' + (b.small ? ' small' : '') + (b.cls ? ' ' + b.cls : '') + (i === panelFocus ? ' focused' : ''), b.label);
      b.el = e;
      if (b.small) diag.appendChild(e);
      else wrap.appendChild(e);
    });
    diag.appendChild(div('diag-text', line));
  }

  function renderPanelFocus() {
    panelButtons.forEach(function (b, i) { if (b.el) b.el.classList.toggle('focused', i === panelFocus); });
  }

  function openPanel() {
    mode = 'panel';
    clearTimeout(confirmNewPw);
    confirmNewPw = 0;
    panelFocus = 0;
    renderPanel();
    scrim.classList.add('open');
    panel.classList.add('open');
    dock.classList.add('away');
    label.classList.remove('on');
    refresh().then(function () { if (mode === 'panel') renderPanel(); });
    P.storage().then(function (s) { storage = s; if (mode === 'panel') renderPanel(); });
  }

  function closePanel() {
    scrim.classList.remove('open');
    panel.classList.remove('open');
    dock.classList.remove('away');
    label.classList.add('on');
    mode = 'dock';
    clearTimeout(confirmNewPw);
    confirmNewPw = 0;
  }

  function panelAction(b) {
    if (!b) return;
    if (b.id === 'close') { closePanel(); return; }
    if (b.id === 'refreshapps') {
      closePanel();
      toast('Checking installed apps…', 20000);
      resolveApps().then(function (ok) { toast(ok ? 'App list refreshed' : 'Couldn’t refresh the app list', 2500); });
      return;
    }
    if (b.id === 'band') { closePanel(); setBandMode(!bandMode); return; }
    if (b.id === 'samsunghome') {
      closePanel();
      toast('Opening Samsung Home…', 1500);
      var launchCsfs = function () {
        P.launchApp('com.samsung.tv.csfs').catch(function () { toast('Could not open Samsung Home', 2500); });
      };
      if (photoService && D.allowCsfs) D.allowCsfs().then(launchCsfs, launchCsfs);
      else launchCsfs();
      return;
    }
    if (b.id === 'unhide') {
      hidden = [];
      ls.set('gh.hidden', hidden);
      rebuildDock();
      panelFocus = 0;
      renderPanel();
      toast('All apps are back on the dock');
      return;
    }
    if (b.id === 'ytmode') {
      ytMode = YT_MODES[(YT_MODES.indexOf(ytMode) + 1) % YT_MODES.length];
      ls.set('gh.ytMode', ytMode);
      renderPanel();
      return;
    }
    if (b.id === 'litemode') {
      liteMode = LITE_MODES[(LITE_MODES.indexOf(liteMode) + 1) % LITE_MODES.length];
      ls.set('gh.liteMode', liteMode);
      applyLiteMode();
      renderPanel();
      return;
    }
    if (b.id === 'newpw') {
      if (!confirmNewPw) {
        confirmNewPw = setTimeout(function () { confirmNewPw = 0; if (mode === 'panel') renderPanel(); }, 4000);
        renderPanel();
        return;
      }
      clearTimeout(confirmNewPw);
      confirmNewPw = 0;
      D.newPassword().then(function () {
        renderPanel();
        toast('New password made. Phones and computers need to sign in again.', 4500);
      }, function () {
        renderPanel();
        toast('Couldn’t change the password: the photo website isn’t running.', 4500);
      });
    }
  }

  // ---------- keys ----------
  function onKeyDown(e) {
    if (document.hidden) return;
    var k = e.keyCode;
    lastKeyAt = Date.now();
    if (lastUserLaunch && lastUserLaunch.leftGlassHome) lastUserLaunch = null;
    if (photoService && D.activity) D.activity();
    if (k === KEY.BACK || k === KEY.ESC || (k === KEY.BACKSPACE && cfg.preview)) {
      e.preventDefault();
      if (mode === 'menu') closeMenu();
      else if (mode === 'panel') closePanel();
      else if (mode === 'move') { GH.cams.endMove(); mode = 'dock'; if (moveFromPanel) { moveFromPanel = false; openCamPanel(); } }
      else if (mode === 'campanel') GH.camPanel.close();
      else if (mode === 'spotify') {
        if (GH.spotify && GH.spotify.listOpen()) GH.spotify.listClose();    // Back closes the device list first
        else leaveSpotify();
      }
      else if (bandMode) {
        var dismiss = liveSourceShown;
        setBandMode(false);
        if (dismiss && window.tizen && tizen.application) {
          try { tizen.application.getCurrentApplication().hide(); } catch (err) { /* ignore */ }
        }
      }
      return;                                   // at the top level Back does nothing
    }
    if ([KEY.LEFT, KEY.RIGHT, KEY.UP, KEY.DOWN, KEY.ENTER].indexOf(k) < 0) return;
    e.preventDefault();
    if (mode === 'move') {
      if (k === KEY.ENTER) {
        if (waitEnterRelease || e.repeat) return;   // OK still held from choosing "Move picture"
        GH.cams.endMove();
        mode = 'dock';
        toast('Cameras placed', 1200);
        if (moveFromPanel) { moveFromPanel = false; openCamPanel(); }   // back to the settings
        return;
      }
      var step = e.repeat ? 60 : 30;                // holding an arrow moves faster
      if (k === KEY.LEFT) GH.cams.move(-step, 0);
      else if (k === KEY.RIGHT) GH.cams.move(step, 0);
      else if (k === KEY.UP) GH.cams.move(0, -step);
      else if (k === KEY.DOWN) GH.cams.move(0, step);
      return;
    }
    if (mode === 'campanel') {
      if (k === KEY.ENTER && waitEnterRelease) return;   // OK still held from opening it
      GH.camPanel.key({ 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok' }[k], e.repeat);
      if (!GH.camPanel.isOpen() && mode === 'campanel') mode = 'dock';
      return;
    }
    if (mode === 'menu') {
      if (k === KEY.ENTER) {
        if (waitEnterRelease || e.repeat) return;   // OK still held from the long press
        var m = menuItems[menuFocus];
        closeMenu();
        if (m && !m.disabled) m.run();
        return;
      }
      if (k === KEY.UP || k === KEY.DOWN) {
        var d = k === KEY.UP ? -1 : 1;
        var j = menuFocus + d;
        while (j >= 0 && j < menuItems.length && menuItems[j].disabled) j += d;
        if (j >= 0 && j < menuItems.length) { menuFocus = j; renderMenuFocus(); }
      }
      return;
    }
    if (mode === 'panel') {
      if (k === KEY.ENTER) { if (!e.repeat) panelAction(panelButtons[panelFocus]); return; }
      // Main buttons sit in one row; small switches sit in a second row below.
      var smallStart = 0;
      while (smallStart < panelButtons.length && !panelButtons[smallStart].small) smallStart++;
      if (panelFocus >= smallStart) {
        if (k === KEY.UP) panelFocus = panelRowFocus;
        else if (k === KEY.LEFT) panelFocus = Math.max(smallStart, panelFocus - 1);
        else if (k === KEY.RIGHT) panelFocus = Math.min(panelButtons.length - 1, panelFocus + 1);
      } else if (k === KEY.DOWN) {
        if (smallStart < panelButtons.length) {
          panelRowFocus = panelFocus;
          panelFocus = smallStart;
        }
      } else if (k === KEY.LEFT) {
        panelFocus = Math.max(0, panelFocus - 1);
      } else if (k === KEY.RIGHT) {
        panelFocus = Math.min(smallStart - 1, panelFocus + 1);
      }
      renderPanelFocus();
      return;
    }
    // The Spotify card's buttons: Down from the dock; Left/Right choose, OK presses, Up goes back.
    if (mode === 'spotify') {
      var S = GH.spotify;
      if (S && S.listOpen()) {                   // the device list: Up/Down choose, OK moves the music
        if (k === KEY.UP) S.listMove(-1);
        else if (k === KEY.DOWN) S.listMove(1);
        else if (k === KEY.LEFT) S.listClose();
        else if (k === KEY.ENTER && !e.repeat) S.listPick().then(function (r) { if (r.message) toast(r.message, 2800); });
        return;
      }
      if (!S || !S.canControl() || k === KEY.UP) { leaveSpotify(); return; }
      if (k === KEY.LEFT) S.move(-1);
      else if (k === KEY.RIGHT) S.move(1);
      else if (k === KEY.ENTER && !e.repeat) S.press().then(function (r) { if (r.message) toast(r.message, 2500); });
      return;
    }
    if (k === KEY.UP && !e.repeat && (bandMode || cfg.preview || canShowLiveSource())) {
      setBandMode(!bandMode);
      return;
    }
    if (k === KEY.DOWN) {
      if (bandMode) return;
      // On the Spotify tile, Down brings the card up even when nothing is playing.
      var cur = items[focus];
      if (GH.spotify && cur && cur.kind === 'app' && /spotify/i.test(cur.label + ' ' + (cur.id || '')) && !GH.spotify.summon()) {
        GH.spotify.refresh();
        toast('Connect Spotify in Settings on the Glass Home website', 3500);
      }
      if (GH.spotify && GH.spotify.canControl()) {
        GH.spotify.focus();
        mode = 'spotify';
        dock.classList.add('sp-away');          // the dock steps aside until Up brings it back
      }
      return;
    }
    if (k === KEY.LEFT) setFocus(focus - 1);
    else if (k === KEY.RIGHT) setFocus(focus + 1);
    else if (k === KEY.ENTER) {
      if (enterDown) return;                    // auto-repeat while held
      enterDown = true;
      longFired = false;
      clearTimeout(longTimer);
      longTimer = setTimeout(function () {
        longTimer = null;
        if (!enterDown || mode !== 'dock') return;
        longFired = true;
        waitEnterRelease = true;
        openMenu();
        // Normally the key-up clears this; the timer only covers a lost key-up.
        clearTimeout(releaseTimer);
        releaseTimer = setTimeout(function () { waitEnterRelease = false; }, 2500);
      }, cfg.longPressMs);
    }
  }

  function onKeyUp(e) {
    if (e.keyCode !== KEY.ENTER) return;
    waitEnterRelease = false;
    clearTimeout(releaseTimer);
    if (!enterDown) return;
    enterDown = false;
    if (longTimer) {
      clearTimeout(longTimer);
      longTimer = null;
      if (!document.hidden && !longFired && mode === 'dock') activate(items[focus]);
    }
    longFired = false;
  }

  // ---------- photos ----------
  function shortLicence(l) {
    var s = String(l || '');
    if (/^CC0/i.test(s) || /public domain dedication/i.test(s)) return 'CC0';
    var m = /(CC BY(?:-[A-Z]{2})*\s*\d\.\d)/i.exec(s);
    if (m) return m[1].toUpperCase();
    if (/public domain/i.test(s)) return 'Public domain';
    return s;
  }

  function loadManifest() {
    function parse(r, base) {
      var list = r.data;
      if (list && !Array.isArray(list)) list = list.photos || list.items || list.wallpapers || null;
      if (!Array.isArray(list)) return null;
      return list.map(function (w) {
        var file = w.file || w.src || w.path;
        if (!file) return null;
        return {
          key: 'w:' + file,
          url: base + file,
          credit: [w.title, w.author, w.licence_short || shortLicence(w.licence || w.license)].filter(Boolean).join(' · '),
          user: false
        };
      }).filter(Boolean);
    }
    return GH.request('GET', 'wallpapers/manifest.json', undefined, 4000).then(function (r) {
      var list = parse(r, 'wallpapers/');
      if (list && list.length) return list;
      return GH.request('GET', '/preview-assets/manifest.json', undefined, 3000).then(function (r2) {
        return parse(r2, '/preview-assets/') || [];
      });
    }).then(function (list) { bundled = list; });
  }

  // Photos uploaded since the TV last looked are shown next ("fresh"); the
  // first sync after install only records what exists.
  function updatePhotos() {
    var st = photoService ? D.cached() : null;
    var list = st && st.photos ? st.photos : [];
    var known = ls.get('gh.bg.known');
    var knownSet = {};
    (known || []).forEach(function (id) { knownSet[id] = true; });
    var user = list.map(function (p) {
      return { key: 'u:' + p.id, url: D.media(p.url), credit: '', date: p.date || '', user: true, fresh: !!known && !knownSet[p.id] };
    });
    if (st && st.photos) ls.set('gh.bg.known', list.map(function (p) { return p.id; }));
    backdrop.setPhotos(cfg.builtInPhotos === false && user.length ? user : bundled.concat(user));
  }

  // The photo frame's date ('YYYY-MM-DD') as Frameo writes it, e.g. "July 1, 2024".
  var pdCfg = cfg.photoDate || {};
  var pdFmt = null;
  try { pdFmt = new Intl.DateTimeFormat(pdCfg.locale || cfg.locale || undefined, pdCfg.format || { month: 'long', day: 'numeric', year: 'numeric' }); } catch (e) { /* plain fallback below */ }
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function photoDateText(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
    if (!m || pdCfg.enabled === false) return '';
    var dt = new Date(+m[1], +m[2] - 1, +m[3], 12);
    try { if (pdFmt) return pdFmt.format(dt); } catch (e) { /* fall through */ }
    return MONTHS[dt.getMonth()] + ' ' + dt.getDate() + ', ' + dt.getFullYear();
  }

  var creditTimer = null;
  function showCredit(it) {
    if (photoService && backdrop) D.event('shown', { source: (backdrop.followUntil || 0) > Date.now() ? 'frame' : 'random' });
    var c = $('credit');
    var pd = $('photo-date');
    c.classList.remove('on');
    pd.classList.remove('on');
    clearTimeout(creditTimer);
    creditTimer = setTimeout(function () {
      var when = photoDateText(it.date);
      c.textContent = when ? '' : (it.credit || '');
      if (c.textContent) c.classList.add('on');
      pd.textContent = when;
      if (when) pd.classList.add('on');
    }, 500);
  }

  // ---------- service ----------
  function refresh() {
    if (!photoService) return Promise.resolve({ online: false });
    return D.refresh().then(function (r) {
      serviceUp = r.online;
      if (r.changed) {
        shortcuts = (r.state && r.state.shortcuts) || [];
        rebuildDock();
        if (backdrop) updatePhotos();
      }
      if (mode === 'panel') renderPanel();
      return r;
    });
  }

  function waitHealthy(tries) {
    return D.health(2000).then(function (ok) {
      if (ok || tries <= 1) return ok;
      return new Promise(function (resolve) { setTimeout(resolve, 1500); }).then(function () { return waitHealthy(tries - 1); });
    });
  }

  // Makes sure the photo service runs (it does not survive a reboot under a
  // public certificate, and the platform may reclaim it), then syncs.
  function ensureService() {
    if (ensuring || !photoService) return;
    ensuring = true;
    clearTimeout(retryTimer);
    D.health(2000).then(function (ok) {
      if (ok || !P.isTV) return ok;
      return P.startService().then(function () { serviceError = null; }, function (e) {
        serviceError = (e && (e.message || e.name)) || 'launch failed';
      }).then(function () { return waitHealthy(40); });
    }).then(function (ok) {
      ensuring = false;
      serviceUp = !!ok;
      if (ok) return refresh().then(function (r) { pollTick(true); return r; });
      if (mode === 'panel') renderPanel();
      if (!document.hidden) retryTimer = setTimeout(ensureService, 30000);
    });
  }

  // The photo frame's sync app reports each slide change; follow it within a second.
  var tickTimer = null;
  var lastTick = null;
  var appsTimer = null;

  // Listing installed apps blocks the page for ~4 s on a 2020 TV, and apps rarely change: the dock
  // uses the saved list, refreshed at most daily (and when an app fails to open), never on arrival.
  var APPS_MAX_AGE = 24 * 60 * 60 * 1000;
  var APP_CATALOG_VERSION = 9;
  var discoverApps = cfg.autoDiscoverApps !== false;
  function hasCurrentAppCatalog(cache) {
    return cache && cache.catalogVersion === APP_CATALOG_VERSION && cache.discoverApps === discoverApps &&
      cache.apps && Object.keys(cache.apps).length;
  }
  function scheduleAppsRefresh(force) {
    clearTimeout(appsTimer);
    var c = ls.get('gh.apps.v1');
    if (!force && hasCurrentAppCatalog(c) && Date.now() - (c.at || 0) < APPS_MAX_AGE) return;
    appsTimer = setTimeout(function () { if (!document.hidden) resolveApps(); }, 8000);
  }
  var tickSeen = false;                  // set by the first answer from the photo service
  var lastHomeN = 0;
  var lastHomeTapAt = 0;
  var lastHomeAt = 0;
  function dismissOverlays() {
    if (GH.wakeAmbient) GH.wakeAmbient();
    if (mode === 'menu') closeMenu();
    else if (mode === 'panel') closePanel();
    else if (mode === 'move') { GH.cams.endMove(); mode = 'dock'; moveFromPanel = false; }
    else if (mode === 'campanel' && GH.camPanel) GH.camPanel.close();
    else if (mode === 'spotify') {
      if (GH.spotify && GH.spotify.listOpen()) GH.spotify.listClose();
      leaveSpotify();
    }
  }

  function handleHomeIntent(t) {
    if (!t || !t.homeN) return;
    // Ignore a tick for an OLDER press that resolved late. During a double-press two
    // pollTicks race; without this an earlier 'band' tick can land after the later 'full'
    // one. homeAt is the service's press time: it climbs with each press and across a
    // service restart, so the newest press always wins and a stale one is dropped.
    if (t.homeAt && lastHomeAt && t.homeAt < lastHomeAt) return;
    if (t.now && t.homeAt && Math.abs(t.now - t.homeAt) > 25000) { lastHomeN = t.homeN; lastHomeAt = t.homeAt; return; }
    var fresh = (t.homeN !== lastHomeN);
    // The service's arbiter is the source of truth for band (single) vs full (double);
    // the client-side timer only catches a double faster than the arbiter's 400 ms echo
    // window (same-source taps the service can't tell from a cross-channel echo).
    var wantFull = (t.homeMode === 'full') || (fresh && lastHomeTapAt > 0 && Date.now() - lastHomeTapAt < 1500);
    // Re-assert the authoritative mode even on a REPEAT tick: onAppControl/onVisibility force
    // band on every smarthub_key launch, which can clobber a double-press 'full' after we have
    // already counted that homeN. Only skip when the UI is already in the right mode.
    if (!fresh && bandMode === !wantFull) return;
    lastHomeN = t.homeN;
    lastHomeAt = t.homeAt || lastHomeAt;
    if (fresh) {
      lastKeyAt = Date.now();
      lastUserLaunch = null;
      stepGen += 1;
      clearInterval(stepTimer);
      dismissOverlays();
      lastHomeTapAt = wantFull ? 0 : Date.now();
    }
    if (photoService) D.event('home-apply', { n: t.homeN, want: wantFull ? 'full' : 'band', mode: t.homeMode, re: fresh ? 0 : 1 });
    setBandMode(!wantFull);
  }
  function pollTick(acceptRecent) {
    if (!photoService || document.hidden) return;
    D.tick().then(function (t) {
      if (!t) return;
      handleHomeIntent(t);
      if (!backdrop) return;
      // Until the service has answered once (it starts with the app, so the very first ask can
      // fail), treat every poll as a fresh start: take the frame's photo as soon as it's known.
      if (!tickSeen) { tickSeen = true; acceptRecent = true; }
      if (lastTick !== null && t.n !== lastTick && t.id && t.at > 0 && t.now - t.at < 5000) {
        backdrop.follow('u:' + t.id);
        D.event('tick-follow', { lagMs: t.now - t.at, id: t.id });
      } else if (acceptRecent === true && t.id && t.at > 0 && t.now - t.at < RECENT_TICK_MS) {
        // Coming back on screen: take the frame's photo straight away if it reported one recently
        // (the frame changes slides about every 31 s and resends when the TV comes on).
        backdrop.follow('u:' + t.id);
        D.event('tick-follow', { lagMs: t.now - t.at, id: t.id, startup: true });
      } else if (lastTick !== null && t.n !== lastTick && t.id && t.at > 0) {
        D.event('tick-ignored', { ageMs: t.now - t.at, id: t.id });
      }
      lastTick = t.n;
    });
  }
  var RECENT_TICK_MS = 2 * 60 * 1000;

  function resolveApps() {
    return P.resolveApps(defs).then(function (found) {
      // An empty answer means the TV's app list timed out, not that every app was removed.
      if (!Object.keys(found).length && P.isTV) return false;
      apps = found;
      if (found.youtube) P.setYouTubeId(found.youtube.id);
      ls.set('gh.apps.v1', { at: Date.now(), apps: found, catalogVersion: APP_CATALOG_VERSION, discoverApps: discoverApps });
      rebuildDock();
      if (photoService) D.event('dock-apps', {
        available: Object.keys(found).length,
        configured: Object.keys(found).filter(function (k) { return !found[k].discovered; }).join(','),
        discovered: Object.keys(found).filter(function (k) { return found[k].discovered; }).length,
        shown: items.filter(function (it) { return it.kind === 'app'; }).length
      });
      return true;
    });
  }

  // ---------- multitasking ----------
  // On a Home-triggered (re)launch, let the service's authoritative homeMode decide band vs
  // full, instead of forcing band and then correcting. Forcing band synchronously starts the
  // live-TV window (tizen.tvwindow.show), so on a double-press the dock/live-TV can flash before
  // the photos. Here a RECENT press drives the mode straight (band or full); a stale or absent
  // press (a blind relaunch, or a cold home screen) falls back to band. Read failure → band.
  function applyHomeModeOrBand() {
    if (!photoService) { setBandMode(true); return; }
    D.tick().then(function (t) {
      var recent = t && t.homeN && t.homeAt && t.now && (t.now - t.homeAt) < 25000;
      if (recent) handleHomeIntent(t);
      else setBandMode(true);
    }, function () { setBandMode(true); });
  }

  function onVisibility() {
    if (document.hidden) {
      if (photoService) D.event('hidden', {});
      document.documentElement.classList.add('paused');
      if (mode === 'spotify') leaveSpotify();   // else the dock stays hidden (sp-away) behind the Spotify strip on return
      setBandMode(false);
      clearInterval(clockTimer);
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      clearTimeout(retryTimer);
      clearTimeout(longTimer);
      enterDown = false;
      launchingKey = null;
      launchingAt = 0;
      if (lastUserLaunch && Date.now() - lastUserLaunch.at < 30000) lastUserLaunch.leftGlassHome = true;
      $('toast').classList.remove('on');
      if (backdrop) backdrop.pause();
      return;
    }
    document.documentElement.classList.remove('paused');
    if (photoService) { D.event('visible', { caller: launchCaller() }); stepAsideWatch('visible'); }
    if (isSmartHubLaunch() || bandRequested()) applyHomeModeOrBand();
    setLaunching(false);
    renderClock();
    clearInterval(clockTimer);
    clearInterval(pollTimer);
    clockTimer = setInterval(renderClock, cfg.clockEveryMs);
    pollTimer = setInterval(refresh, cfg.pollEveryMs);
    clearInterval(tickTimer);
    tickTimer = setInterval(pollTick, 1000);
    if (backdrop) backdrop.resume();
    pollTick(true);
    ensureService();
    scheduleAppsRefresh();
  }

  function onAppControl() {
    if (document.hidden) return;
    var smartOrBand = isSmartHubLaunch() || bandRequested();
    var byRule = !smartOrBand && launchCaller().indexOf('litewebappservice') >= 0;
    if (byRule) {
      stepAsideWatch('appcontrol');
    } else {
      lastKeyAt = Date.now();
      lastUserLaunch = null;
      stepGen += 1;
      clearInterval(stepTimer);
    }
    if (smartOrBand) {
      dismissOverlays();
      applyHomeModeOrBand();
    } else if (photoService) {
      pollTick(false);
    }
  }

  // ---------- performance guard ----------
  // If the TV cannot keep the slow drift smooth, keep the photos still.
  function frameProbe() {
    applyLiteMode();
    if (!window.requestAnimationFrame || Q.still === '1' || cfg.preview || liteMode !== 'auto') return;
    var times = [];
    var last = 0;
    var end = Date.now() + 3000;
    function tick(t) {
      if (last) times.push(t - last);
      last = t;
      if (Date.now() < end && !document.hidden) { requestAnimationFrame(tick); return; }
      if (times.length < 20) return;
      times.sort(function (a, b) { return a - b; });
      var median = times[Math.floor(times.length / 2)];
      if (median > 20) {
        probeForcedLite = true;
        applyLiteMode();
      }
    }
    setTimeout(function () { requestAnimationFrame(tick); }, 4000);
  }

  // ---------- start ----------
  function loadMock() {
    if (!cfg.preview) return Promise.resolve();
    return new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = '/dev/mock.js';
      s.onload = resolve;
      s.onerror = resolve;
      document.head.appendChild(s);
      setTimeout(resolve, 2000);
    });
  }

  // Who asked Tizen to open Glass Home (for the behaviour log): the launcher, a remote/REST call,
  // SmartThings, the TV restoring its last app... Reported as-is so causes can be told apart.
  function launchCaller() {
    try {
      var ac = tizen.application.getCurrentApplication().getRequestedAppControl();
      if (!ac) return 'none';
      var op = ac.appControl && ac.appControl.operation ? String(ac.appControl.operation).replace(/^.*\//, '') : '';
      return (ac.callerAppId || 'unknown') + (op ? ' op=' + op : '');
    } catch (e) {
      return 'n/a';
    }
  }

  function isSmartHubLaunch() {
    try {
      var ac = window.tizen && tizen.application && tizen.application.getCurrentApplication().getRequestedAppControl();
      var data = ac && ac.appControl && ac.appControl.data;
      if (!Array.isArray(data)) return false;
      for (var i = 0; i < data.length; i++) {
        if (data[i] && data[i].key === 'entry_point' && Array.isArray(data[i].value) && data[i].value[0] === 'smarthub_key') {
          return true;
        }
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function bandRequested() {
    return Q.band === '1' || /(^|[#&])band\b/.test(location.hash || '');
  }

  function hideLiveSource() {
    liveSourceShown = false;
    try {
      tizen.tvwindow.hide(function () {}, function () {}, 'MAIN');
    } catch (e) { /* ignore */ }
  }

  function canShowLiveSource() {
    return window.tizen && tizen.tvwindow && typeof tizen.tvwindow.show === 'function' &&
      typeof tizen.tvwindow.hide === 'function';
  }

  var liveSourceGen = 0;
  var liveSourceTimer = null;

  function bandUnavailable(err) {
    clearTimeout(liveSourceTimer);
    liveSourcePending = false;
    if (!bandMode) return;
    setBandMode(false);
    toast('Live TV picture unavailable', 2500);
    if (photoService) D.event('band-live-tv', { ok: false, error: String(err && (err.message || err.name) || err || '').slice(0, 80) });
  }

  function setBandMode(on) {
    bandMode = on;
    if (GH.cams && GH.cams.setBand) GH.cams.setBand(!!on);
    if (!on) {
      liveSourceGen += 1;
      clearTimeout(liveSourceTimer);
      liveSourcePending = false;
      document.documentElement.classList.remove('band');
      if (liveSourceShown) hideLiveSource();
      if (items.length && fitDock()) layoutDock();
      return;
    }
    if (cfg.preview) {
      document.documentElement.classList.add('band');
      if (items.length && fitDock()) layoutDock();
      return;
    }
    if (!canShowLiveSource()) { bandUnavailable('TVWindow unavailable'); return; }
    if (liveSourceShown || liveSourcePending) return;
    var myGen = ++liveSourceGen;
    liveSourcePending = true;
    clearTimeout(liveSourceTimer);
    liveSourceTimer = setTimeout(function () {
      if (myGen === liveSourceGen && liveSourcePending) bandUnavailable('TVWindow timed out');
    }, 4000);
    try {
      tizen.tvwindow.show(function () {
        if (myGen !== liveSourceGen) { if (!bandMode || document.hidden) hideLiveSource(); return; }
        clearTimeout(liveSourceTimer);
        liveSourcePending = false;
        if (!bandMode || document.hidden) { hideLiveSource(); return; }
        liveSourceShown = true;
        document.documentElement.classList.add('band');
        if (items.length && fitDock()) layoutDock();
        if (photoService) D.event('band-live-tv', { ok: true });
      }, function (err) {
        if (myGen !== liveSourceGen) return;
        bandUnavailable(err);
      }, ['0px', '0px', '100%', '100%'], 'MAIN', 'BEHIND');
    } catch (e) {
      bandUnavailable(e);
    }
  }

  // ---------- step aside ----------
  // Something launched Glass Home blindly (the SmartThings rule, or the frame) on top of an app
  // the user had just chosen at power-on. The frame reports that app (/sync/bootapp); if this
  // launch came through the remote-launch channel, nobody has pressed a key here since the
  // report, and the report is recent, Glass Home hides itself so the user's app comes back.
  // Never when the user opened Glass Home; never relaunches anything; at most 3 per report.
  var lastKeyAt = 0;
  var STEP_ASIDE_MS = 90000;
  var MAX_YIELDS = 3;
  var stepTimer = null;
  // Hiding alone reveals Live TV, not the user's app (it stays paused behind). So: if that app
  // is still running, bring the same instance back to the front (tizen launch of a running app
  // resumes it where it was: same profile, same place); only if it isn't running, just hide.
  // Never starts an app that wasn't already running.
  function tizenIdForStore(storeId) {
    for (var k in defByKey) {
      if (defByKey[k].storeId === storeId && apps && apps[k] && apps[k].id) return apps[k].id;
    }
    return null;
  }
  function yieldTo(storeId, tizenId) {
    var tid = tizenId || (storeId ? tizenIdForStore(storeId) : null);
    if (!tid) { D.event('yield-hide', { app: storeId || 'input', why: tizenId === false ? 'input' : 'unknown-app' }); yieldNow(0); return; }
    try {
      tizen.application.getAppsContext(function (ctxs) {
        var running = ctxs.some(function (c) { return c.appId === tid; });
        if (!running) { D.event('yield-hide', { app: tid, why: 'not-running' }); yieldNow(0); return; }
        tizen.application.launch(tid, function () { D.event('yield-resumed', { app: tid }); },
          function (e) { D.event('yield-failed', { how: 'resume', msg: String(e && e.message || e).slice(0, 80) }); yieldNow(0); });
      }, function () { yieldNow(0); });
    } catch (e) {
      yieldNow(0);
    }
  }

  // hide() is ignored while the window is still coming up, so retry; if it never takes, exit.
  // Every step is logged so the behaviour log shows which one actually worked.
  function yieldNow(attempt) {
    if (document.hidden) { D.event('yield-done', { attempt: attempt }); return; }
    if (attempt < 3) {
      try { tizen.application.getCurrentApplication().hide(); } catch (e) { D.event('yield-failed', { how: 'hide', msg: String(e && e.message || e).slice(0, 80) }); }
      setTimeout(function () { yieldNow(attempt + 1); }, 1200);
      return;
    }
    D.event('yield-exit', {});
    try { tizen.application.getCurrentApplication().exit(); } catch (e) { D.event('yield-failed', { how: 'exit', msg: String(e && e.message || e).slice(0, 80) }); }
  }

  var coldCaller = '', coldAt = 0, lastRuleAt = 0, yieldedAt = 0, stepGen = 0;
  function stepAsideWatch(reason) {
    var myGen = ++stepGen;
    clearInterval(stepTimer);
    if (cfg.stepAside === false || !photoService || cfg.preview || !window.tizen) return;
    var caller = launchCaller();
    var now = Date.now();
    if (reason === 'cold') { coldCaller = caller; coldAt = now; }
    var directRule = caller.indexOf('litewebappservice') >= 0;
    if (directRule) lastRuleAt = now;
    var byRule = directRule;
    // The SmartThings power-on rule launches twice, ~8-14 s apart. Its second launch can re-show
    // an already running Glass Home with caller "none", so after a yield triggered by the rule,
    // a re-show within 25 s also counts as the rule unless a Home-key signal arrived.
    var followUpNone = !byRule && reason === 'visible' && caller.indexOf('none') === 0 &&
      yieldedAt > 0 && lastRuleAt > 0 && yieldedAt >= lastRuleAt && now - yieldedAt < 25000;
    if (followUpNone) byRule = true;
    if (!byRule) return;                                       // opened by the user: stay
    var openedAt = now;
    var tries = 0;
    function yieldRecentDockLaunch() {
      var u = lastUserLaunch;
      if (!u || !u.leftGlassHome || document.hidden) return false;
      if (Date.now() - u.at > STEP_ASIDE_MS || u.yields >= MAX_YIELDS) return false;
      u.yields += 1;
      stepGen += 1;
      clearInterval(stepTimer);
      yieldedAt = Date.now();
      var targetId = u.kind === 'input' ? 'org.tizen.tv-viewer' : (u.kind === 'web' ? 'org.tizen.browser' : u.id);
      D.event('yield', { app: targetId || u.storeId || u.label, n: u.yields, reason: reason, caller: caller, source: 'dock-launch', sinceLaunchMs: yieldedAt - u.at });
      yieldTo(u.storeId, targetId || null);
      return true;
    }
    function check() {
      if (myGen !== stepGen || document.hidden || lastKeyAt > openedAt || ++tries > 8) { clearInterval(stepTimer); return; }
      // Poll /local/tick first so a physical Home-key press (even if surfaced via :8001) always wins.
      D.tick().then(function (t) {
        if (t) handleHomeIntent(t);
        return lastKeyAt <= openedAt;
      }).then(function (proceed) {
        if (myGen !== stepGen || !proceed || document.hidden || lastKeyAt > openedAt) { clearInterval(stepTimer); return; }
        if (yieldRecentDockLaunch()) return;
        D.bootApp().then(function (b) {
          if (myGen !== stepGen || !b || !b.id || document.hidden || lastKeyAt > openedAt) return;
          if (b.now - b.at > STEP_ASIDE_MS) return;                 // old report
          if (lastKeyAt > b.at - 120000) return;                   // the user has used Glass Home since
          var k = 'gh.yield.' + b.at;
          var n = ls.get(k) || 0;
          if (n >= MAX_YIELDS) return;
          ls.set(k, n + 1);
          stepGen += 1;
          clearInterval(stepTimer);
          yieldedAt = Date.now();
          D.event('yield', { app: b.id, n: n + 1, reason: reason, caller: caller, sinceReportMs: b.now - b.at });
          yieldTo(b.id, null);
        });
      });
    }
    check();
    stepTimer = setInterval(check, 1500);       // the report can arrive just after the launch
  }

  function init() {
    if (photoService) {
      D.event('start', { cold: true, caller: launchCaller(), version: (window.tizen && tizen.application && (function () { try { return tizen.application.getAppInfo().version; } catch (e) { return ''; } }())) || '' });
      if (window.tizen && tizen.tvinputdevice && tizen.tvinputdevice.getSupportedKeys) {
        try {
          var supportedKeys = tizen.tvinputdevice.getSupportedKeys();
          D.event('home-key-support', { exposed: supportedKeys.some(function (key) {
            return /^(home|key_home)$/i.test(key.name);
          }), keys: supportedKeys.length });
        } catch (err) {
          D.event('home-key-support', { error: String(err && err.name || err).slice(0, 80) });
        }
      }
      window.addEventListener('error', function (e) {
        D.event('js-error', { msg: String(e.message || '').slice(0, 160), src: String(e.filename || '').replace(/^.*\//, ''), line: e.lineno || 0 });
      });
      stepAsideWatch('cold');
    }
    if (Q.still === '1') document.documentElement.classList.add('still');
    if (isSmartHubLaunch() || bandRequested()) setBandMode(true);
    else if (photoService) D.tick().then(handleHomeIntent);
    fitStage();
    window.addEventListener('resize', fitStage);
    renderClock();
    clockTimer = setInterval(renderClock, cfg.clockEveryMs);

    var cachedApps = ls.get('gh.apps.v1');
    if (cachedApps && cachedApps.apps) apps = cachedApps.apps;
    var st = photoService ? D.cached() : null;
    shortcuts = (st && st.shortcuts) || [];
    focusKey = ls.get('gh.focus');
    rebuildDock();

    function refreshInputs() {
      if (document.hidden) return;
      P.getConnectedInputs().then(function (info) {
        if (!info) return;
        var changed = !liveInputs;
        if (liveInputs) {
          for (var n = 1; n <= 4; n++) {
            if (!!liveInputs.connected[n] !== !!info.connected[n]) { changed = true; break; }
          }
        }
        liveInputs = info;
        if (changed) rebuildDock();
      });
    }
    if (P.isTV) {
      refreshInputs();
      setInterval(refreshInputs, 30000);
    }

    backdrop = new GH.Backdrop($('bg-a'), $('bg-b'), {
      interval: cfg.photoIntervalMs, fade: cfg.fadeMs, scale: cfg.kenBurnsScale,
      still: Q.still === '1', onShow: showCredit
    });
    loadManifest().then(function () {
      updatePhotos();
      var first = Q.bg ? (/^\d+$/.test(Q.bg) && bundled[+Q.bg] ? bundled[+Q.bg].key : 'w:' + Q.bg) : null;
      if (first || !photoService) { backdrop.start(first); return; }
      // Open on the photo the frame is showing, not a random one that gets swapped a moment
      // later -- but never hold the screen blank waiting for it. If the frame state is slow
      // (cold start while the relay is still syncing) start on a photo now, then follow the
      // frame's photo once the tick finally arrives. The fast path (tick within 1.8s) still
      // opens directly on the frame's photo with no swap.
      var started = false;
      function startOnce(key, source, tickAgeMs) {
        if (started) return;
        started = true;
        if (key) backdrop.follow(key);       // before start: only sets the follow window
        backdrop.start(key || null);
        D.event('start-photo', { source: source, tickAgeMs: tickAgeMs == null ? null : tickAgeMs });
      }
      var waitTimer = setTimeout(function () { startOnce(null, 'waited', null); }, 1800);
      D.tick().then(function (t) {
        clearTimeout(waitTimer);
        var key = t && t.id && t.now - t.at < RECENT_TICK_MS ? 'u:' + t.id : null;
        if (t) { lastTick = t.n; tickSeen = true; }
        if (started) { if (key) backdrop.follow(key); return; }   // already on a placeholder; just follow
        startOnce(key, key ? 'frame' : 'random', t ? t.now - t.at : null);
      }, function () { clearTimeout(waitTimer); startOnce(null, 'random', null); });
    });

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('appcontrol', onAppControl);

    ensureService();                    // photos are served by it: start it before anything slow
    loadMock().then(function () {
      if (cfg.preview || !hasCurrentAppCatalog(cachedApps)) return resolveApps();
      scheduleAppsRefresh(true);
    }).then(function () {
      if (Q.focus && /^\d+$/.test(Q.focus)) setFocus(+Q.focus);
      if (Q.panel === '1' && photoService) setTimeout(openPanel, 300);
      if (Q.menu === '1') setTimeout(openMenu, 300);
    });
    pollTimer = setInterval(refresh, cfg.pollEveryMs);
    tickTimer = setInterval(pollTick, 1000);
    frameProbe();
    var brandEl = $('brand');
    if (brandEl) setTimeout(function () { brandEl.classList.add('idle'); }, 6000);
  }

  init();
}());
