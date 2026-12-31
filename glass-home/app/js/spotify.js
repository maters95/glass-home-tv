/*
 * Glass Home - Spotify "now playing" card (bottom right), with play/pause and skip.
 *
 * What's playing comes from the app's own service (/local/spotify), which holds the Spotify
 * sign-in; it works whatever is playing it - the Spotify app on this TV, a phone, a speaker.
 * The remote's play/pause and next/previous buttons control Spotify while Glass Home is on screen,
 * and the Spotify tile's long-press menu has the same controls plus show/hide for the card.
 *
 * Shown only while something is playing, or paused for less than PAUSED_HIDE_MS.
 * Preview (desktop browser): ?spotify=mock shows a sample track.
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var cfg = GH.config || {};
  var scfg = cfg.spotify || {};
  var D = GH.data;
  var ls = GH.ls || { get: function () { return null; }, set: function () {} };
  var stage = document.getElementById('stage');
  if (!stage || scfg.enabled === false || !D || !D.spotify) { GH.spotify = null; return; }
  var mock = !!(cfg.preview && GH.query && GH.query.spotify === 'mock');

  var KEY = 'gh.spotify.v1';
  var POLL_PLAYING_MS = 5000;
  var POLL_IDLE_MS = 20000;
  var POLL_OFF_MS = 20000;                  // discover sign-in from a phone without reopening the app
  var PAUSED_HIDE_MS = scfg.pausedHideMs || 10 * 60 * 1000;

  var saved = ls.get(KEY) || {};
  var shownPref = saved.shown != null ? !!saved.shown : scfg.startOn !== false;
  var now = null;                            // last answer from the service
  var nowAt = 0;
  var pausedSince = 0;
  var timer = null;
  var tickTimer = null;
  var polling = false;
  var commandPending = false;

  // ---------- the card ----------
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  var card = el('div');
  card.id = 'spotify';
  card.setAttribute('aria-hidden', 'true');
  var art = el('div', 'sp-art');
  var artImg = new Image();
  artImg.alt = '';
  var badArt = {};                 // art URLs that failed to load: show the glyph instead, don't retry
  // Blacklist the URL that actually failed (this image's own src), not whatever
  // now.art happens to be when a late error fires — otherwise a stale error from
  // a previous track permanently suppresses the new track's cover.
  artImg.onerror = function () { var u = artImg.getAttribute('src'); if (u) badArt[u] = true; art.classList.add('none'); };
  art.appendChild(artImg);
  var text = el('div', 'sp-text');
  var title = el('div', 'sp-title');
  var artist = el('div', 'sp-artist');
  var where = el('div', 'sp-where');
  text.appendChild(title);
  text.appendChild(artist);
  text.appendChild(where);

  // Progress, Android-style: a moving wave for the part played, a flat line for the rest, and a
  // small upright marker between. The wave is one long SVG path slid sideways by a CSS animation
  // (cheap: the compositor does it), clipped to the played width; paused, it stills and flattens.
  var WAVE_LEN = 28;            // px per wave
  var prog = el('div', 'sp-prog');
  var rest = el('div', 'sp-rest');
  var played = el('div', 'sp-played');
  var wavePath = 'M0 8';
  for (var wx = 0; wx < 640; wx += WAVE_LEN) {
    wavePath += ' q' + (WAVE_LEN / 4) + ' -5 ' + (WAVE_LEN / 2) + ' 0 t' + (WAVE_LEN / 2) + ' 0';
  }
  played.innerHTML = '<svg class="sp-wave" width="640" height="16" viewBox="0 0 640 16"><path d="' + wavePath +
    '" fill="none" stroke-width="3.2" stroke-linecap="round"/></svg>';
  var knob = el('div', 'sp-knob');
  prog.appendChild(rest);
  prog.appendChild(played);
  prog.appendChild(knob);
  var times = el('div', 'sp-times');
  var tPos = el('span', null, '0:00');
  var tLeft = el('span', null, '');
  times.appendChild(tPos);
  times.appendChild(tLeft);
  var progWrap = el('div', 'sp-progwrap');
  progWrap.appendChild(prog);
  progWrap.appendChild(times);
  // Previous / play-pause / next: reached with Down from the dock (home.js), when Spotify can be controlled.
  var ctrls = el('div', 'sp-ctrls');
  // Icons drawn like Glass Home's own (filled white, rounded), not emoji. The last button opens the
  // device list (Spotify Connect): move the music to the TV (Glass Home's own player), the phone, ...
  var ICON = {
    previous: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="2.6" height="14" rx="1.3"/><path d="M19.2 5.6v12.8a1 1 0 0 1-1.55.83L8.4 13.1a1.3 1.3 0 0 1 0-2.2l9.25-6.13a1 1 0 0 1 1.55.83z"/></svg>',
    next: '<svg viewBox="0 0 24 24"><rect x="17.4" y="5" width="2.6" height="14" rx="1.3"/><path d="M4.8 5.6v12.8a1 1 0 0 0 1.55.83l9.25-6.13a1.3 1.3 0 0 0 0-2.2L6.35 4.77a1 1 0 0 0-1.55.83z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M7 4.9v14.2a1.1 1.1 0 0 0 1.68.93l11.1-7.1a1.1 1.1 0 0 0 0-1.86L8.68 3.97A1.1 1.1 0 0 0 7 4.9z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4.5" width="4.2" height="15" rx="1.5"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.5"/></svg>',
    devices: '<svg viewBox="0 0 24 24"><rect x="2.5" y="4.5" width="14" height="10" rx="1.8" fill="none" stroke-width="2"/><path d="M6.5 18.5h6" fill="none" stroke-width="2" stroke-linecap="round"/>' +
      '<rect x="15.5" y="9" width="6.5" height="11" rx="1.6"/><circle cx="18.75" cy="17.4" r="1" fill="#000" fill-opacity="0.45"/></svg>'
  };
  function btn(cls, icon) { var b = el('div', 'sp-btn ' + cls); b.innerHTML = ICON[icon]; return b; }
  var btns = [btn('', 'previous'), btn('sp-toggle', 'play'), btn('', 'next'), btn('sp-devbtn', 'devices')];
  var BTN_CMD = ['previous', 'toggle', 'next', 'devices'];
  btns.forEach(function (b) { ctrls.appendChild(b); });
  var btnFocus = -1;
  var shownToggle = 'play';

  // ---------- device list (opens above the card) ----------
  var list = el('div', 'sp-devices');
  list.appendChild(el('div', 'sp-dev-title', 'Play on'));
  var listItems = el('div', 'sp-dev-items');
  list.appendChild(listItems);
  var devs = [];
  var devFocus = 0;
  var listOpen = false;
  var listRequest = 0;
  var listStatus = '';
  var TV_ITEM = '__tvapp';
  function isTvDevice(d) { return d.id === TV_ITEM; }
  function isHere(d) { var P = GH.spotifyPlayer; return !!(P && P.isReady() && d.id === P.deviceId()); }
  function devLabel(d) {
    if (isHere(d)) return 'This TV (Glass Home)';
    if (isTvDevice(d)) return 'This TV (Spotify app)';
    return d.name;
  }

  // The native app is an explicit local destination. Connect devices are selected by ID in the list.
  function playOnTv() {
    if (mock) return Promise.resolve({ ok: true, message: 'Opening Spotify on this TV' });
    var P = GH.platform;
    var appId = scfg.tvAppId || 'rJeHak5zRg.Spotify';
    if (!P || !P.launchApp) return Promise.resolve({ ok: false, error: 'TV_APP' });
    return P.launchApp(appId).then(function () {
      return { ok: true, message: 'Opening Spotify on this TV' };
    }, function () { return { ok: false, error: 'TV_APP' }; });
  }
  function renderList() {
    listItems.textContent = '';
    if (listStatus) listItems.appendChild(el('div', 'sp-dev-empty', listStatus));
    devs.forEach(function (d, i) {
      var row = el('div', 'sp-dev' + (i === devFocus ? ' focused' : '') + (d.active ? ' active' : ''));
      row.appendChild(el('span', 'n', devLabel(d)));
      row.appendChild(el('span', 't', d.active ? 'Active' : d.type));
      listItems.appendChild(row);
    });
    var focused = listItems.querySelector('.focused');
    if (focused) {
      if (focused.offsetTop < listItems.scrollTop) listItems.scrollTop = focused.offsetTop;
      else if (focused.offsetTop + focused.offsetHeight > listItems.scrollTop + listItems.clientHeight) {
        listItems.scrollTop = focused.offsetTop + focused.offsetHeight - listItems.clientHeight;
      }
    }
    card.classList.toggle('list-open', listOpen);
  }
  function openList() {
    listOpen = true;
    var request = ++listRequest;
    devs = [];
    listStatus = 'Looking for devices…';
    renderList();
    function loaded(r) {
      if (!listOpen || request !== listRequest) return;
      var brokenName = GH.spotifyPlayer && GH.spotifyPlayer.isBroken && GH.spotifyPlayer.isBroken() ? GH.spotifyPlayer.name : null;
      devs = (r || []).filter(function (d) { return !brokenName || d.name !== brokenName; });
      listStatus = r === null ? 'Spotify Connect is unavailable' : !devs.length ? 'Open Spotify on another device to see it here' : '';
      devs.sort(function (a, b) { return Number(b.active) - Number(a.active) || Number(isHere(b)) - Number(isHere(a)); });
      devs.push({ id: TV_ITEM, name: 'This TV', type: 'TV', active: false });
      devFocus = 0;
      listItems.scrollTop = 0;
      renderList();
    }
    return (mock ? Promise.resolve([{ id: 'phone0000000000000000', name: 'iPhone', type: 'Smartphone', active: true },
      { id: 'tv000000000000000000000', name: 'Glass Home TV', type: 'Computer', active: false },
      { id: 'spk00000000000000000000', name: 'Kitchen speaker', type: 'Speaker', active: false }]) : D.spotifyDevices())
      .then(loaded, function () { loaded(null); });
  }
  function closeList() { listOpen = false; card.classList.remove('list-open'); }
  // Move the music to the chosen device (Glass Home's own player via spotifyplayer.js, so its
  // audio element is unlocked by this key press).
  function pickDevice() {
    var d = devs[devFocus];
    if (!d) return Promise.resolve({ ok: true });
    closeList();
    if (d.active) return Promise.resolve({ ok: true, message: devLabel(d) + ' is already selected' });
    if (isHere(d)) {
      return GH.spotifyPlayer.playHere().then(function (r) {
        schedule(1500);
        return r && r.ok ? { ok: true, message: 'Playing on this TV - sound starts in a few seconds' } : { ok: false, error: r && r.error };
      });
    }
    if (isTvDevice(d)) return playOnTv();
    var go = mock ? Promise.resolve({ ok: true }) : D.spotifyTransfer(d.id, true);
    return go.then(function (r) {
      schedule(1500);
      if (r && r.ok) {
        if (now) now.device = { name: d.name };
        render();
        return { ok: true, message: 'Playing on ' + devLabel(d) };
      }
      return { ok: false, error: r && r.error };
    }, function () {
      return { ok: false };
    });
  }
  // Top to bottom: cover, song details, progress, controls. The device list covers the cover.
  card.appendChild(art);
  card.appendChild(text);
  card.appendChild(progWrap);
  card.appendChild(ctrls);
  card.appendChild(list);
  var dockEl = document.getElementById('dock');
  if (dockEl && dockEl.parentNode === stage) stage.insertBefore(card, dockEl); else stage.appendChild(card);

  function fmt(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  // summoned: brought up on purpose (Down on the Spotify tile), shown even with nothing playing.
  var summoned = false;

  function visible() {
    if (summoned && now && now.connected) return true;
    if (!shownPref || !now || !now.active) return false;
    if (now.playing) return true;
    return pausedSince && Date.now() - pausedSince < PAUSED_HIDE_MS;
  }

  function render() {
    var on = visible();
    card.classList.toggle('on', !!on);
    if (!on) return;
    card.classList.toggle('idle', !now.active);
    if (!now.active) {
      // The idle card opens the TV app or lets the viewer choose a Connect device.
      title.textContent = 'Spotify';
      artist.textContent = 'Nothing playing';
      where.textContent = now.error ? message({ error: now.error }) : 'Press play to open Spotify on this TV';
      art.classList.add('none');
      card.classList.add('no-progress');
      card.classList.remove('paused');
      card.classList.toggle('controls', canControl());
      if (shownToggle !== 'play') { btns[1].innerHTML = ICON.play; shownToggle = 'play'; }
      return;
    }
    if (title.textContent !== now.title) title.textContent = now.title || '';
    if (artist.textContent !== now.artists) artist.textContent = now.artists || '';
    var dev = now.device && now.device.name ? now.device.name : '';
    if (GH.spotifyPlayer && dev === GH.spotifyPlayer.name) dev = 'this TV';
    var w = (now.playing ? '' : 'Paused · ') + 'Spotify' + (dev ? ' · ' + dev : '');
    if (where.textContent !== w) where.textContent = w;
    var hasArt = now.art && !badArt[now.art];
    if (hasArt && artImg.getAttribute('src') !== now.art) artImg.src = now.art;
    art.classList.toggle('none', !hasArt);
    card.classList.toggle('paused', !now.playing);
    card.classList.toggle('controls', canControl());
    card.classList.toggle('no-progress', !now.durationMs);
    var want = now.playing ? 'pause' : 'play';
    if (want !== shownToggle) { btns[1].innerHTML = ICON[want]; shownToggle = want; }
    tick();
  }

  function canControl() {
    return !!(visible() && (source === 'web' || source === 'tv'));
  }

  function lastBtn() { return btns.length - 1; }

  function renderFocus() {
    btns.forEach(function (b, i) { b.classList.toggle('focused', i === btnFocus); });
    card.classList.toggle('focused', btnFocus >= 0);
  }

  // Progress moves smoothly between answers (1 s steps, eased by CSS).
  function tick() {
    if (!now || !now.active || !now.durationMs) return;
    var p = Math.max(0, now.progressMs + (now.playing ? Date.now() - nowAt : 0));
    var pct = Math.min(100, (p / now.durationMs) * 100).toFixed(2) + '%';
    played.style.width = pct;
    knob.style.left = pct;
    rest.style.left = pct;
    tPos.textContent = fmt(Math.min(p, now.durationMs));
    tLeft.textContent = '-' + fmt(Math.max(0, now.durationMs - p));
  }

  // ---------- polling ----------
  var mockT0 = Date.now();
  var mockPlaying = true;
  function fetchNow() {
    if (mock) {
      source = 'web';
      var d = 214000;
      if (GH.query && GH.query.spidle) return Promise.resolve({ connected: true, active: false });   // preview: nothing playing
      return Promise.resolve({ connected: true, active: true, playing: mockPlaying, title: 'Sample Track', artists: 'Sample Artist',
        album: 'Sample Album', art: '', progressMs: (Date.now() - mockT0) % d, durationMs: d, device: { name: 'Living Room TV' } });
    }
    return D.spotify().then(function (r) {
      if (r && r.connected && !r.error) { source = 'web'; return r; }
      // Use the native Spotify app's media info when the Web API is unavailable.
      var t = tvNow();
      if (t) { source = 'tv'; return t; }
      source = r && r.connected ? 'web' : null;
      return r;
    });
  }

  // ---------- the TV's own media controller (Tizen) ----------
  // Apps that play media can publish "now playing" to the system; a client app (us) can read it
  // and send play/pause/next. Works only for media playing on this TV, and only if the app
  // (here: Spotify) publishes it. Everything is guarded: on TVs or apps without it, nothing happens.
  var source = null;              // 'web' (Spotify sign-in) | 'tv' (media controller) | null
  var mc = null;
  var mcLogged = 0;
  var mcSig = '';
  try {
    if (!mock && window.tizen && window.tizen.mediacontroller) mc = window.tizen.mediacontroller.getClient();
  } catch (e) {
    mcLog('client-error', { name: e && e.name, msg: String((e && e.message) || e).slice(0, 120) });
  }
  if (mc === null && !mock && window.tizen) mcLog('no-client', { has: !!(window.tizen && window.tizen.mediacontroller) });

  function mcLog(what, data) {
    if (mcLogged++ > 40 || !D.event) return;
    data = data || {};
    data.what = what;
    D.event('mc', data);
  }

  function mcServers() {
    var list = [];
    try {
      if (mc.getAllServersInfo) list = mc.getAllServersInfo() || [];        // Tizen 5.5+
    } catch (e) { mcLog('all-error', { msg: String(e && e.message).slice(0, 100) }); }
    if (!list.length) {
      try { var one = mc.getLatestServerInfo(); if (one) list = [one]; } catch (e2) { mcLog('latest-error', { msg: String(e2 && e2.message).slice(0, 100) }); }
    }
    return list;
  }

  function pinfo(s) {
    var p = s.playbackInfo || {};
    var m = p.metadata || s.metadata || {};
    return { state: String(p.state || s.state || ''), position: Number(p.position) || 0, m: m };
  }

  function tvNow() {
    if (!mc) return null;
    var list = mcServers();
    // What the TV knows, in the log when it changes (to see what Spotify shares).
    var sig = list.map(function (s) { var i = pinfo(s); return s.name + ':' + i.state + ':' + (i.m.title || ''); }).join('|');
    if (sig !== mcSig) {
      mcSig = sig;
      mcLog('servers', { n: list.length });
      list.slice(0, 5).forEach(function (s) {
        var i = pinfo(s);
        mcLog('server', { name: String(s.name), state: i.state, title: i.m.title, artist: i.m.artist, album: i.m.album,
          pic: String(i.m.picture || '').slice(0, 150), dur: i.m.duration, pos: i.position,
          can: [s.sendPlaybackAction ? 'action' : '', s.sendPlaybackState ? 'state' : ''].join(' ') });
      });
    }
    var pick = list.filter(function (s) { return /spotify/i.test(s.name || ''); })[0];
    if (!pick) return null;
    var i = pinfo(pick);
    var pic = String(i.m.picture || '');
    return {
      // Spotify on this TV stops (and hands playback to the phone) when it leaves the screen, so
      // a STOP entry is only the last song played here: not shown, it would mislead.
      connected: true, active: !!(i.m.title || i.m.artist) && /^(PLAY|PAUSE)/i.test(i.state), playing: /^PLAY/i.test(i.state),
      title: String(i.m.title || ''), artists: String(i.m.artist || ''), album: String(i.m.album || ''),
      art: /^(https:\/\/|file:\/\/|\/)/.test(pic) ? (pic.charAt(0) === '/' ? 'file://' + pic : pic) : '',
      progressMs: i.position, durationMs: Number(i.m.duration) || 0,
      device: { name: 'this TV' }, server: pick.name, at: Date.now()
    };
  }

  function tvCmd(c) {
    var list = mcServers();
    var s = list.filter(function (x) { return /spotify/i.test(x.name || ''); })[0];
    if (!s) return Promise.resolve({ ok: false, error: 'NO_ACTIVE_DEVICE' });
    var playing = /^PLAY/i.test(pinfo(s).state);
    var action = { toggle: playing ? 'PAUSE' : 'PLAY', play: 'PLAY', pause: 'PAUSE', next: 'NEXT', previous: 'PREV' }[c];
    return new Promise(function (resolve) {
      // The native media controller may invoke neither callback (unresponsive
      // or backgrounded media server, dropped IPC). Without a timeout the
      // Promise would never settle, so cmd()'s commandPending flag would stay
      // set and ALL Spotify controls (buttons + remote keys) would silently
      // stop for the rest of the session. settle() fires exactly once.
      var settled = false;
      var to = setTimeout(function () {
        mcLog('cmd-timeout', { action: action });
        settle({ ok: false, error: 'TV' });
      }, 5000);
      function settle(r) { if (settled) return; settled = true; clearTimeout(to); resolve(r); }
      try {
        if (s.sendPlaybackAction) {                                          // Tizen 5.5+
          s.sendPlaybackAction(action, function () { settle({ ok: true }); }, function (e) {
            mcLog('cmd-error', { action: action, msg: String(e && e.message).slice(0, 100) });
            settle({ ok: false, error: 'TV' });
          });
        } else if (s.sendPlaybackState) {
          s.sendPlaybackState(action, function () {
            mcLog('cmd-ok', { action: action, state: pinfo(s).state });
            settle({ ok: true });
          }, function (e) {
            mcLog('cmd-error', { action: action, state: pinfo(s).state, name: e && e.name, msg: String((e && e.message) || e).slice(0, 150) });
            settle({ ok: false, error: 'TV' });
          });
        } else settle({ ok: false, error: 'TV' });
      } catch (e) {
        mcLog('cmd-throw', { action: action, msg: String(e && e.message).slice(0, 100) });
        settle({ ok: false, error: 'TV' });
      }
    });
  }

  function schedule(ms) {
    clearTimeout(timer);
    if (document.hidden) return;
    timer = setTimeout(poll, ms);
  }

  function poll() {
    if (polling || document.hidden) return;
    polling = true;
    fetchNow().then(function (r) {
      polling = false;
      if (r) {
        var wasPlaying = now && now.playing;
        now = r;
        nowAt = Date.now();
        if (r.active && !r.playing) { if (wasPlaying || !pausedSince) pausedSince = Date.now(); }
        else pausedSince = 0;
      }
      render();
      var connected = r && r.connected;
      // The TV's own media info costs nothing to read: check it often.
      schedule(source === 'tv' || (!connected && mc) ? 3000 : !connected ? POLL_OFF_MS : (r.active && r.playing ? POLL_PLAYING_MS : POLL_IDLE_MS));
    }, function () {
      polling = false;
      schedule(POLL_IDLE_MS);
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearTimeout(timer); clearInterval(tickTimer); tickTimer = null; return; }
    poll();
    if (!tickTimer) tickTimer = setInterval(tick, 1000);
  });

  // ---------- controls ----------
  function cmd(c) {
    if (c === 'devices') return openList().then(function () { return { ok: true }; });
    if (commandPending) return Promise.resolve({ ok: true });
    // With no active device, play opens Spotify on this TV.
    if (now && !now.active && !mock) {
      if (c !== 'play' && c !== 'toggle') return Promise.resolve({ ok: false, error: 'NO_ACTIVE_DEVICE' });
      var GP = GH.spotifyPlayer;
      if (GP && GP.isReady()) {                     // in Glass Home itself
        return GP.playHere().then(function (r) {
          schedule(1500);
          return r && r.ok ? { ok: true, message: 'Starting on this TV - sound in a few seconds' } : { ok: false, error: r && r.error };
        });
      }
      return playOnTv();                             // otherwise the TV's Spotify app
    }
    if (!now || !now.connected) return Promise.resolve({ ok: false, error: 'not-connected' });
    if (!source) return Promise.resolve({ ok: false });
    if (c === 'toggle') c = now.playing ? 'pause' : 'play';
    if (mock) {
      if (c === 'play' || c === 'pause') mockPlaying = c === 'play';
      poll();
      return Promise.resolve({ ok: true });
    }
    commandPending = true;
    var snapshot = now;
    return (source === 'tv' ? tvCmd(c) : D.spotifyCmd(c)).then(function (r) {
      commandPending = false;
      if (r && r.ok && now === snapshot && (c === 'play' || c === 'pause')) {
        now.progressMs += now.playing ? Date.now() - nowAt : 0;
        nowAt = Date.now();
        now.playing = c === 'play';
        pausedSince = now.playing ? 0 : nowAt;
        render();
      }
      schedule(c === 'next' || c === 'previous' ? 700 : 1500);
      return r || { ok: false };
    }, function () {
      commandPending = false;
      schedule(1500);
      return { ok: false };
    });
  }

  function message(r) {
    if (!r || r.ok) return '';
    if (r.error === 'TV') return 'Spotify only takes commands while it’s open on the TV';
    if (r.error === 'PLAYER_NOT_READY') return 'The TV’s Spotify player isn’t ready yet';
    if (r.error === 'TV_APP') return 'Couldn’t open Spotify on this TV';
    if (r.error === 'NO_ACTIVE_DEVICE') return 'Spotify isn’t playing anywhere right now';
    if (r.error === 'PREMIUM_REQUIRED_OR_NOT_ALLOWED') return 'Check Spotify Premium and app access';
    if (r.error === 'RATE_LIMITED') return 'Spotify is busy. Try again shortly.';
    if (r.error === 'not-connected') return 'Connect Spotify in Settings on the Glass Home website';
    return 'Spotify didn’t answer';
  }

  // The remote's media buttons, while Glass Home is on screen.
  var MEDIA = { MediaPlayPause: 'toggle', MediaPlay: 'play', MediaPause: 'pause', MediaTrackNext: 'next',
    MediaTrackPrevious: 'previous', MediaFastForward: 'next', MediaRewind: 'previous' };
  var codes = {};
  try {
    var dev = window.tizen && window.tizen.tvinputdevice;
    if (dev) {
      Object.keys(MEDIA).forEach(function (name) {
        try { dev.registerKey(name); codes[dev.getKey(name).code] = MEDIA[name]; } catch (e) { /* key not on this remote */ }
      });
    }
  } catch (e) { /* not a TV */ }
  // Fallbacks for the usual Samsung codes (and keyboards in the preview).
  [[10252, 'toggle'], [415, 'play'], [19, 'pause'], [10233, 'next'], [10232, 'previous'], [417, 'next'], [412, 'previous']]
    .forEach(function (p) { if (!codes[p[0]]) codes[p[0]] = p[1]; });

  document.addEventListener('keydown', function (e) {
    var c = codes[e.keyCode];
    // Only when something is actually playing or paused (nothing to control otherwise).
    if (!c || !source || !now || !now.connected || !now.active) return;
    e.preventDefault();
    if (e.repeat) return;
    cmd(c).then(function (r) {
      var m = message(r);
      if (m && GH.toast) GH.toast(m, 2500);
    });
  });

  // ---------- public ----------
  var api = {
    isConnected: function () { return !!(now && now.connected); },
    isActive: function () { return !!(now && now.active); },
    isPlaying: function () { return !!(now && now.playing); },
    isShown: function () { return shownPref; },
    // Remote navigation into the card's buttons (home.js: Down from the dock).
    canControl: canControl,
    focus: function () { btnFocus = 1; renderFocus(); },
    blur: function () { btnFocus = -1; closeList(); summoned = false; renderFocus(); render(); },
    // Down on the Spotify tile: bring the card up (even with nothing playing) for the remote.
    // false when Spotify isn't connected (nothing to show or control).
    summon: function () {
      if (!now || !now.connected || !source) return false;
      summoned = true;
      render();
      return true;
    },
    // The device list (opened with the last button): Up/Down choose, OK moves the music, Back closes.
    listOpen: function () { return listOpen; },
    listMove: function (d) { if (!devs.length) return; devFocus = Math.max(0, Math.min(devs.length - 1, devFocus + d)); renderList(); },
    listPick: function () { return pickDevice().then(function (r) { if (!r.message) r.message = message(r); return r; }); },
    listClose: closeList,
    move: function (d) { btnFocus = Math.max(0, Math.min(lastBtn(), (btnFocus < 0 ? 1 : btnFocus) + d)); renderFocus(); },
    press: function () {
      var c = BTN_CMD[btnFocus < 0 ? 1 : btnFocus];
      var b = btns[btnFocus < 0 ? 1 : btnFocus];
      b.classList.add('pressed');
      setTimeout(function () { b.classList.remove('pressed'); }, 180);
      return cmd(c).then(function (r) { r.message = r.message || message(r); return r; });
    },
    setShown: function (on) { shownPref = !!on; ls.set(KEY, { shown: shownPref }); render(); return shownPref; },
    cmd: function (c) { return cmd(c).then(function (r) { r.message = r.message || message(r); return r; }); },
    refresh: poll
  };
  GH.spotify = api;

  poll();
  if (!document.hidden) tickTimer = setInterval(tick, 1000);
}());
