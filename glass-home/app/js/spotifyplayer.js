/*
 * Glass Home - its own Spotify player (Spotify's Web Playback SDK), so music can play through the
 * TV while Glass Home is on screen. Glass Home appears in Spotify's device list as "Glass Home TV";
 * pick it from the phone, or press the TV button on the Spotify card (GH.spotifyPlayer.playHere()).
 *
 * Needs: Spotify connected with the "streaming" permission (Glass Home website → Settings →
 * Spotify, signed in after this was added), Spotify Premium, and the TV's Widevine support
 * (present on this TV). Every step is logged ("app-sp-player") for checking from the PC.
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var D = GH.data;
  var cfg = (GH.config && GH.config.spotify) || {};
  if (!window.tizen || !D || !D.spotifyToken || cfg.player === false) { GH.spotifyPlayer = null; return; }

  var NAME = cfg.playerName || 'Glass Home TV';
  var player = null;
  var deviceId = null;
  var state = 'off';            // off | loading | ready | error
  var lastErr = '';
  var logged = 0;
  var watchdog = null;
  var starting = false;
  var bootTokenTries = 0;
  var everPlayedAudio = false;
  var playbackBroken = false;
  var lastToastAt = 0;
  var lastToken = null;         // last good access token, so a transient refresh failure doesn't stall the SDK

  function log(what, data) {
    if (logged++ > 40) return;
    data = data || {};
    data.what = what;
    D.event('sp-player', data);
  }

  // While music plays here, the cameras stop software decoding (it starved the player: "Playback
  // error" with speed dropping to 0) and show fast stills; live again a few seconds after it stops.
  var quietOff = null;
  function camsQuiet(on) {
    clearTimeout(quietOff);
    if (!GH.cams || !GH.cams.setQuiet) return;
    if (on) GH.cams.setQuiet(true);
    else quietOff = setTimeout(function () { GH.cams.setQuiet(false); }, 5000);
  }

  var api = {
    isReady: function () { return !playbackBroken && state === 'ready' && !!deviceId; },
    isBroken: function () { return playbackBroken; },
    name: NAME,
    deviceId: function () { return deviceId; },
    error: function () { return lastErr; },
    // Moves whatever is playing on the account to Glass Home and plays it.
    playHere: function () {
      if (!api.isReady()) return Promise.resolve({ ok: false, error: lastErr || 'PLAYER_NOT_READY' });
      var actPromise = Promise.resolve();
      if (player && player.activateElement) {
        try {
          var p = player.activateElement();
          log('activate-elem', { ok: true, isPromise: !!(p && p.then) });
          if (p && p.then) actPromise = p.catch(function (e) { log('activate-elem-err', { msg: String(e && e.message) }); });
        } catch (e) {
          log('activate-elem-throw', { msg: String(e && e.message) });
        }
      } else {
        log('activate-elem-missing', { hasPlayer: !!player });
      }
      camsQuiet(true);                               // free the processor before the music arrives
      return actPromise.then(function () {
        return new Promise(function (resolve) { setTimeout(resolve, 600); });
      }).then(function () {
        return D.spotifyTransfer(deviceId, true).then(function (r) {
          log('transfer', { ok: r.ok, error: r.error });
          if (!r.ok) camsQuiet(false);
          return r;
        });
      });
    },
    pause: function () { if (player) player.pause(); }
  };
  GH.spotifyPlayer = api;

  window.addEventListener('keydown', function () {
    if (!player || !player.activateElement) return;
    try {
      Promise.resolve(player.activateElement()).catch(function (err) {
        log('activate-elem-err', { msg: String(err && err.message).slice(0, 120) });
      });
    } catch (err) {
      log('activate-elem-err', { msg: String(err && err.message).slice(0, 120) });
    }
  });

  function probeMedia() {
    log('env', { ua: String(navigator.userAgent || '').slice(0, 150) });
    if (navigator.requestMediaKeySystemAccess) {
      navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{
        initDataTypes: ['cenc'],
        audioCapabilities: [{ contentType: 'audio/mp4;codecs="mp4a.40.2"' }]
      }]).then(function (acc) {
        log('eme-check', { ok: true, ks: acc.keySystem });
        return acc.createMediaKeys().then(function () {
          log('eme-create-keys', { ok: true });
        }).catch(function (err) {
          log('eme-create-keys', { ok: false, name: err && err.name, msg: String(err && err.message).slice(0, 120) });
        });
      }).catch(function (err) {
        log('eme-check', { ok: false, name: err && err.name, msg: String(err && err.message).slice(0, 120) });
      });
    } else {
      log('eme-check', { ok: false, name: 'no-api' });
    }
  }

  function probeClearAudio() {
    var probeKey = 'gh.audio-probe.aac.v1';
    if (GH.ls.get(probeKey)) return;
    GH.ls.set(probeKey, true);
    var audio = new Audio('probe-aac.m4a');
    audio.volume = 0;             // silent capability probe: 'playing'/'ended' still fire, but nothing is heard
    var deadline = setTimeout(function () { finish(false, 'timeout'); }, 8000);
    function finish(ok, reason) {
      if (!deadline) return;
      clearTimeout(deadline);
      deadline = null;
      log('clear-audio-result', { ok: ok, reason: reason, source: 'packaged-aac', positionMs: Math.round(audio.currentTime * 1000) });
      audio.pause();
    }
    audio.addEventListener('playing', function () { log('clear-audio-playing', {}); });
    audio.addEventListener('ended', function () { finish(true, 'ended'); });
    audio.addEventListener('error', function () { finish(false, 'media-error-' + (audio.error && audio.error.code)); });
    try {
      Promise.resolve(audio.play()).catch(function (err) { finish(false, err && err.name); });
    } catch (err) {
      finish(false, err && err.name);
    }
  }

  function start() {
    if (playbackBroken || starting || (state === 'ready' && player)) return;
    starting = true;
    // Only with a token that allows streaming (otherwise the sign-in needs redoing first).
    D.spotifyToken().then(function (r) {
      if (!r || !r.token) {
        starting = false;
        state = 'off';
        lastErr = (r && r.error) || 'no token';
        var serviceStarting = /^HTTP (0|5\d\d)$/.test(lastErr);
        if (serviceStarting && bootTokenTries < 6) {
          bootTokenTries += 1;
          setTimeout(start, 2500);
          return;
        }
        log('no-token', { error: lastErr, tries: bootTokenTries });
        // The service still starting (it starts alongside this app): soon. Otherwise later - the
        // sign-in may be redone on the website meanwhile.
        setTimeout(start, serviceStarting ? 5000 : 10 * 60 * 1000);
        return;
      }
      bootTokenTries = 0;
      lastToken = r.token;
      state = 'loading';
      var sdkReadyHandled = false;
      window.onSpotifyWebPlaybackSDKReady = function () {
        if (sdkReadyHandled) return;
        sdkReadyHandled = true;
        log('sdk-loaded', {});
        try {
          player = new window.Spotify.Player({
            name: NAME,
            volume: cfg.volume || 0.8,
            getOAuthToken: function (cb) {
              D.spotifyToken().then(function (t) {
                if (t && t.token) { lastToken = t.token; cb(t.token); return; }
                // The service was briefly unreachable/restarting, or the sign-in lapsed. Never drop
                // the SDK's callback: hand back the last good token so playback keeps going (a truly
                // expired one surfaces as authentication_error, which recovers); rebuild if we have none.
                log('token-refresh-failed', { error: t && t.error, haveLast: !!lastToken });
                if (lastToken) cb(lastToken);
                else scheduleRecovery();
              });
            }
          });
        } catch (e) {
          starting = false;
          state = 'error'; lastErr = 'create: ' + e.message; log('create-error', { msg: String(e.message).slice(0, 150) });
          scheduleRecovery();   // match every other error path; a transient construction throw must not kill the player for the session
          return;
        }
        player.addListener('ready', function (e) {
          clearTimeout(watchdog);
          starting = false;
          deviceId = e.device_id; state = 'ready'; lastErr = '';
          log('ready', { device: String(deviceId).slice(0, 8) + '…' });
        });
        player.addListener('not_ready', function () {
          starting = false;
          state = 'loading'; deviceId = null; api.lastState = null;
          camsQuiet(false);
          log('not-ready', {});
          scheduleRecovery();
        });
        ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(function (ev) {
          player.addListener(ev, function (e) {
            lastErr = ev + ': ' + (e && e.message);
            if (ev !== 'playback_error') { state = 'error'; starting = false; }
            var current = api.lastState;
            var pos = current && typeof current.position === 'number' ? current.position : -1;
            log(ev, { msg: String(e && e.message).slice(0, 120), hidden: !!document.hidden,
              positionMs: pos, hasTrack: !!(current && current.track_window && current.track_window.current_track) });
            if (ev === 'playback_error') {
              // Release camera quiet mode when embedded playback halts so cameras never stay stuck in 2 s stills.
              camsQuiet(false);
              if (!everPlayedAudio && pos <= 500) {
                // Tizen 5.5 Widevine CENC audio fails at 0 ms inside sdk.scdn.co: retire the embedded
                // Connect target for this session so Play and the device picker use the working TV app.
                playbackBroken = true;
                state = 'error';
                deviceId = null;
                api.lastState = null;
                clearTimeout(watchdog);
                if (player) { try { player.disconnect(); } catch (err) { /* ignore */ } player = null; }
                if (!document.hidden && GH.toast && Date.now() - lastToastAt > 4000) {
                  lastToastAt = Date.now();
                  GH.toast('Embedded Spotify audio unsupported on Tizen 5.5 — choose "This TV (Spotify app)"', 4800);
                }
              } else if (!document.hidden && GH.toast && Date.now() - lastToastAt > 6000) {
                lastToastAt = Date.now();
                GH.toast('Spotify playback error on TV — try "This TV (Spotify app)"', 3800);
              }
              return;
            }
            camsQuiet(false);
            if (ev === 'authentication_error') scheduleRecovery();
          });
        });
        player.addListener('autoplay_failed', function () { log('autoplay-failed', {}); });
        player.addListener('player_state_changed', function (s) {
          // s is null once the music has moved to another device.
          if (s && !s.paused && typeof s.position === 'number' && s.position > 1500) everPlayedAudio = true;
          camsQuiet(!!(s && !s.paused));
          if (!s) { api.lastState = null; return; }
          if (!api.lastState || api.lastState.paused !== s.paused) log('state', { paused: s.paused, track: s.track_window && s.track_window.current_track ? String(s.track_window.current_track.name).slice(0, 60) : '' });
          api.lastState = s;
        });
        player.connect().then(function (ok) {
          var fr = Array.prototype.slice.call(document.querySelectorAll('iframe')).filter(function (f) { return /scdn|spotify/.test(f.src); })[0];
          if (fr) {
            fr.style.width = '20px';
            fr.style.height = '20px';
            fr.style.position = 'fixed';
            fr.style.bottom = '0';
            fr.style.right = '0';
            fr.style.opacity = '0.01';
            fr.style.zIndex = '9999';
            fr.style.pointerEvents = 'none';
          }
          log('connect', { ok: ok, frame: fr ? String(fr.src).slice(0, 80) : 'none', allow: fr ? String(fr.getAttribute('allow')) : '' });
          if (!ok) { starting = false; scheduleRecovery(); }
          else if (!api.isReady()) {
            clearTimeout(watchdog);
            watchdog = setTimeout(function () {
              if (!api.isReady()) {
                starting = false;
                lastErr = 'player ready timeout';
                log('ready-timeout', {});
                scheduleRecovery();
              }
            }, 15000);
          }
        }).catch(function (err) {
          starting = false;
          state = 'error';
          lastErr = 'connect: ' + String(err && err.message);
          log('connect-error', { msg: lastErr.slice(0, 120) });
          scheduleRecovery();
        });
      };
      if (window.Spotify && window.Spotify.Player) {
        window.onSpotifyWebPlaybackSDKReady();
        return;
      }
      var sc = document.createElement('script');
      sc.src = 'https://sdk.scdn.co/spotify-player.js';
      sc.onerror = function () {
        sc.parentNode.removeChild(sc);
        starting = false;
        state = 'error'; lastErr = 'SDK script failed to load';
        log('sdk-load-error', {}); scheduleRecovery();
      };
      document.head.appendChild(sc);
      // A stalled SDK fetch can neither fire sc.onerror nor the ready callback,
      // which would leave starting=true with no watchdog armed and the embedded
      // player dead for the whole session. Guard the load->ready window: if no
      // player got created in time, treat it as a load failure and recover.
      setTimeout(function () {
        if (!player && starting) {
          if (sc.parentNode) sc.parentNode.removeChild(sc);
          starting = false;
          state = 'error'; lastErr = 'SDK load/ready timeout';
          log('sdk-load-timeout', {}); scheduleRecovery();
        }
      }, 15000);
    });
  }

  function scheduleRecovery() {
    if (playbackBroken) return;
    clearTimeout(watchdog);
    watchdog = setTimeout(function () {
      log('recovering', { fromState: state, err: lastErr });
      starting = false;
      state = 'loading';
      deviceId = null;
      if (player) { try { player.disconnect(); } catch (e) {} player = null; }
      Array.prototype.slice.call(document.querySelectorAll('iframe')).forEach(function (f) { if (/scdn|spotify/.test(f.src)) f.parentNode.removeChild(f); });
      start();
    }, 6000);
  }

  window.addEventListener('error', function (e) {
    if (e && e.filename && /scdn\.co/.test(e.filename)) log('sdk-js-error', { msg: String(e.message).slice(0, 180), line: e.lineno });
  });

  setTimeout(function () {
    probeMedia();
    start();
  }, 4000);
  setTimeout(probeClearAudio, 12000);
}());
