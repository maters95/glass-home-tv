// Offline checks for the TV-side photos and Spotify scripts.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const http = require('node:http');
const { Spotify, REDIRECT } = require('../app/service/spotify.js');
const { createService } = require('../app/service/server.js');

function element() {
  const classes = new Set();
  return {
    style: {}, appendChild() {}, insertBefore() {}, setAttribute() {},
    getAttribute() { return null; },
    querySelector() { return null; },
    classList: {
      contains: value => classes.has(value),
      add: value => classes.add(value),
      remove: value => classes.delete(value),
      toggle: (value, on) => on ? classes.add(value) : classes.delete(value)
    }
  };
}

function load(script, GH, webapis) {
  const timers = new Map();
  const listeners = {};
  let timerId = 0;
  const html = element();
  const stage = element();
  const document = {
    hidden: false, documentElement: html,
    createElement: element, getElementById: id => id === 'stage' ? stage : null,
    addEventListener: (event, listener) => { listeners[event] = listener; }
  };
  const window = { GH, webapis, addEventListener: document.addEventListener };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/js', script), 'utf8'), {
    document, window, Promise, console, Image: element,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout: id => timers.delete(id), setInterval() { return ++timerId; }, clearInterval() {}
  });
  return {
    html, document, listeners,
    expire() {
      const [id, fn] = timers.entries().next().value;
      timers.delete(id);
      fn();
    }
  };
}

async function main() {
  const saver = [];
  const webapis = { appcommon: {
    AppCommonScreenSaverState: { SCREEN_SAVER_ON: 1, SCREEN_SAVER_OFF: 0 },
    setScreenSaver(state, ok) { saver.push(state); ok(); }
  } };
  const ambient = load('ambient.js', { config: {} }, webapis);
  assert.deepEqual(saver, []);
  ambient.expire();
  assert(ambient.html.classList.contains('ambient'));
  assert.deepEqual(saver, [0]);
  let swallowed = 0;
  const key = { keyCode: 13, preventDefault() { swallowed++; }, stopImmediatePropagation() {} };
  ambient.listeners.keydown(key);
  ambient.listeners.keydown(key);
  ambient.listeners.keyup(key);
  assert.equal(swallowed, 3);
  assert.deepEqual(saver, [0, 1]);
  ambient.expire();
  ambient.document.hidden = true;
  ambient.listeners.visibilitychange();
  ambient.listeners.pagehide();
  assert.deepEqual(saver, [0, 1, 0, 1]);
  ambient.document.hidden = false;
  ambient.listeners.visibilitychange();
  assert(!ambient.html.classList.contains('ambient'));
  ambient.expire();
  ambient.listeners.pagehide();
  assert.deepEqual(saver, [0, 1, 0, 1, 0, 1]);
  load('ambient.js', { config: { preview: true } }, webapis).expire();
  load('ambient.js', { config: { ambient: { useTvScreensaver: true } } }, webapis).expire();
  load('ambient.js', {}, undefined).expire();
  assert.deepEqual(saver, [0, 1, 0, 1, 0, 1]);

  const requests = [];
  const events = [];
  webapis.appcommon.setScreenSaver = (state, ok, fail) => requests.push({ state, ok, fail });
  const delayed = load('ambient.js', { data: { event: (_, data) => events.push(data) } }, webapis);
  delayed.expire();
  delayed.listeners.pagehide();
  assert.equal(requests.length, 1);
  requests[0].ok();
  assert.equal(requests[1].state, 1);
  requests[1].fail({ name: 'RestoreDenied' });
  delayed.listeners.pagehide();
  requests[2].ok();
  delayed.listeners.visibilitychange();
  delayed.expire();
  requests[3].fail({ name: 'DisableDenied' });
  delayed.listeners.keydown(key);
  delayed.expire();
  assert.equal(requests[4].state, 0);
  assert.deepEqual(events.map(e => e.error), ['', 'RestoreDenied', '', 'DisableDenied']);
  webapis.appcommon.setScreenSaver = () => { throw Error('unsupported'); };
  load('ambient.js', { data: { event: (_, e) => assert.equal(e.ok, false) } }, webapis).expire();

  const launches = [];
  const transfers = [];
  const commands = [];
  let playback = { connected: true, active: false };
  let commandResult = { ok: true };
  const GH = {
    config: { spotify: { tvAppId: 'confirmed.native.spotify' } },
    platform: { launchApp: id => { launches.push(id); return Promise.resolve(); } },
    data: {
      spotify: () => Promise.resolve(playback),
      spotifyCmd: cmd => { commands.push(cmd); return Promise.resolve(commandResult); },
      spotifyDevices: () => Promise.resolve([
        { id: 'remote-TV-0123456', name: 'Bedroom TV', type: 'TV' },
        { id: 'remote-TV-6543210', name: 'Other TV', type: 'CastVideo' },
        { id: 'embedded-01234567', name: 'Glass Home TV', type: 'Computer' }
      ]),
      spotifyTransfer: id => { transfers.push(id); return Promise.resolve({ ok: true }); }
    }
  };
  load('spotify.js', GH);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await GH.spotify.cmd('pause')).error, 'NO_ACTIVE_DEVICE');
  assert.equal((await GH.spotify.cmd('next')).error, 'NO_ACTIVE_DEVICE');
  assert.deepEqual(launches, []);
  assert((await GH.spotify.cmd('play')).ok);
  assert.deepEqual(launches, ['confirmed.native.spotify']);
  assert.deepEqual(transfers, []);
  await GH.spotify.cmd('devices');
  assert((await GH.spotify.listPick()).ok);
  assert.deepEqual(transfers, ['remote-TV-0123456']);
  await GH.spotify.cmd('devices');
  GH.spotify.listMove(1);
  assert((await GH.spotify.listPick()).ok);
  assert.deepEqual(transfers, ['remote-TV-0123456', 'remote-TV-6543210']);
  await GH.spotify.cmd('devices');
  GH.spotify.listMove(2);
  assert((await GH.spotify.listPick()).ok);
  assert.deepEqual(transfers, ['remote-TV-0123456', 'remote-TV-6543210', 'embedded-01234567']);
  await GH.spotify.cmd('devices');
  GH.spotify.listMove(3);
  assert.match((await GH.spotify.listPick()).message, /Opening Spotify/);
  assert.deepEqual(launches, ['confirmed.native.spotify', 'confirmed.native.spotify']);
  GH.platform.launchApp = () => Promise.reject(new Error('app unavailable'));
  assert.equal((await GH.spotify.cmd('play')).error, 'TV_APP');
  GH.data.spotifyDevices = () => Promise.reject(new Error('offline'));
  await GH.spotify.cmd('devices');
  assert.equal((await GH.spotify.listPick()).error, 'TV_APP');
  playback = { connected: true, active: true, playing: true, progressMs: 20 };
  GH.spotify.refresh();
  await new Promise(resolve => setImmediate(resolve));
  commandResult = { ok: false, error: 'RATE_LIMITED' };
  assert.equal((await GH.spotify.cmd('toggle')).ok, false);
  assert.equal(GH.spotify.isPlaying(), true);
  commandResult = { ok: true };
  assert((await GH.spotify.cmd('toggle')).ok);
  assert.equal(GH.spotify.isPlaying(), false);
  assert((await GH.spotify.cmd('toggle')).ok);
  assert.deepEqual(commands, ['pause', 'pause', 'play']);
  await checkDockCatalog();
  await checkSpotifyService();
  await checkHomePressSignal();
  await checkSoftcamWebGlSafety();
  await checkFlvDestroySafety();
  await checkSpotifyPlayerFallback();
  await checkDockLaunchStepAside();
  console.log('TV lifecycle checks passed');
}

async function checkSoftcamWebGlSafety() {
  let lostCount = 0;
  let probeDone = false;
  let nextCreateShaderNull = true;
  let drawContextLost = false;
  function makeGl(forProbe) {
    return {
      VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
      ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, UNPACK_ALIGNMENT: 8,
      TEXTURE0: 9, TEXTURE_2D: 10, TEXTURE_MIN_FILTER: 11, TEXTURE_MAG_FILTER: 12,
      TEXTURE_WRAP_S: 13, TEXTURE_WRAP_T: 14, LINEAR: 15, CLAMP_TO_EDGE: 16,
      LUMINANCE: 17, UNSIGNED_BYTE: 18, TRIANGLE_STRIP: 19,
      isContextLost: () => !forProbe && drawContextLost,
      getExtension: name => name === 'WEBGL_lose_context' ? { loseContext() { if (!forProbe) lostCount++; } } : null,
      createShader: () => (!forProbe && nextCreateShaderNull) ? null : {},
      shaderSource(s) { if (!s) throw new TypeError('parameter 1 is not of type WebGLShader'); },
      compileShader() {},
      getShaderParameter: () => true,
      createProgram: () => ({}),
      attachShader() {}, linkProgram() {},
      getProgramParameter: () => true,
      useProgram() {},
      createBuffer: () => ({}),
      bindBuffer() {}, bufferData() {},
      getAttribLocation: () => 0,
      enableVertexAttribArray() {}, vertexAttribPointer() {}, pixelStorei() {},
      createTexture: () => ({}),
      activeTexture() {}, bindTexture() {}, texParameteri() {},
      getUniformLocation: () => ({}), uniform1i() {},
      texImage2D() {}, texSubImage2D() {}, viewport() {}, drawArrays() {}
    };
  }
  let lastWorker = null;
  function FakeWorker() {
    this.messages = [];
    this.postMessage = m => { this.messages.push(m); };
    this.terminate = () => { this.terminated = true; };
    lastWorker = this;
  }
  const GH = {};
  const document = {
    createElement: () => ({
      getContext: () => { const p = !probeDone; probeDone = true; return makeGl(p); }
    })
  };
  const window = { GH, Worker: FakeWorker, WebAssembly: {}, fetch: () => {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/js/softcam.js'), 'utf8'), {
    window, document, Worker: FakeWorker, location: { href: 'file:///app/index.html' },
    Float32Array, Uint8Array, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}
  });
  assert(GH.softcam, 'softcam should initialize when probe context succeeds');

  // 1. Regression test for Tizen 5.5 crash: gl.createShader() returning null must not throw TypeError.
  const states1 = [];
  const canvas1 = { width: 0, height: 0, getContext: () => makeGl(false), addEventListener() {}, removeEventListener() {} };
  GH.softcam.start(canvas1, 'http://127.0.0.1:8090/local/cam/0/live', (st, why) => states1.push([st, why]));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(states1, [['failed', 'no WebGL']]);
  assert.equal(lostCount, 1, 'half-initialized WebGL context should be released');

  // 2. Context lost mid-stream during draw() fails cleanly and terminates worker.
  nextCreateShaderNull = false;
  const states2 = [];
  const removed = [];
  const canvas2 = {
    width: 0, height: 0, getContext: () => makeGl(false),
    addEventListener() {}, removeEventListener: ev => removed.push(ev)
  };
  GH.softcam.start(canvas2, 'http://127.0.0.1:8090/local/cam/1/live', (st, why) => states2.push([st, why]));
  lastWorker.onmessage({ data: { type: 'frame', w: 4, h: 4, data: new Uint8Array(24).buffer } });
  assert.deepEqual(states2, [['playing', undefined]]);
  drawContextLost = true;
  lastWorker.onmessage({ data: { type: 'frame', w: 4, h: 4, data: new Uint8Array(24).buffer } });
  assert.deepEqual(states2, [['playing', undefined], ['failed', 'webgl-draw-failed']]);
  assert(lastWorker.messages.some(m => m && m.type === 'stop'), 'worker receives graceful stop message');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(lastWorker.terminated, true);
  assert.deepEqual(removed, ['webglcontextlost']);
}

async function checkFlvDestroySafety() {
  // Regression test for flv.min.js:9 "Cannot read property 'emit' of null" when ERROR fires
  // and killLive() destroys the player while flv.js's EventEmitter stack is still unwinding.
  let createdPlayer = null;
  const flvjs = {
    isSupported: () => true,
    Events: { ERROR: 'error' },
    createPlayer() {
      const p = {
        _emitter: { emit() {} },
        _onErr: null,
        on(ev, fn) { if (ev === 'error') this._onErr = fn; },
        off(ev, fn) { if (ev === 'error' && this._onErr === fn) this._onErr = null; },
        attachMediaElement() {}, load() {}, play: () => Promise.resolve(),
        pause() {}, unload() {}, detachMediaElement() {},
        destroy() { this._emitter = null; },
        triggerError() {
          if (this._onErr) this._onErr('NetworkError', 'HttpStatusCodeInvalid', { code: 502 });
          // flv.js accesses this._emitter right after invoking error listeners:
          this._emitter.emit('post-error');
        }
      };
      createdPlayer = p;
      return p;
    }
  };
  const stage = element();
  const GH = {
    config: { cameras: { enabled: true, startOn: true, sound: true, soft: false, live: true } },
    ls: { get: () => ({ on: true, sound: true, layout: 'single', ch: 0 }), set() {} },
    data: {
      cams: () => Promise.resolve({ configured: true, channels: [{ n: 0, name: 'Front Door', online: true }] }),
      media: u => 'http://127.0.0.1:8090' + u + '?k=test',
      event() {}
    }
  };
  const timers = [];
  const document = {
    hidden: false, documentElement: element(),
    createElement: element,
    getElementById: id => id === 'stage' ? stage : null,
    addEventListener() {}
  };
  const window = { GH, flvjs };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/js/cams.js'), 'utf8'), {
    document, window, Image: element, Promise, console,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {}, setInterval: () => 1, clearInterval() {}
  });
  await new Promise(resolve => setImmediate(resolve));
  while (timers.length && !createdPlayer) timers.shift()();
  assert(createdPlayer, 'live flv player should be created for sound camera');
  assert.doesNotThrow(() => createdPlayer.triggerError());
  assert.notEqual(createdPlayer._emitter, null, 'destroy() must be deferred until emit stack unwinds');
  // Flush deferred destroy() timer
  timers.shift()();
  assert.equal(createdPlayer._emitter, null);
}

async function checkSpotifyPlayerFallback() {
  const quietCalls = [];
  const toasts = [];
  let listeners = {};
  let disconnected = false;
  function FakeSpotifyPlayer() {
    this.addListener = (ev, fn) => { listeners[ev] = fn; };
    this.connect = () => Promise.resolve(true);
    this.disconnect = () => { disconnected = true; };
    this.activateElement = () => Promise.resolve();
  }
  const GH = {
    config: { spotify: { enabled: true, player: true, tvAppId: 'rJeHak5zRg.Spotify' } },
    ls: { get: () => true, set() {} },
    toast: msg => toasts.push(msg),
    cams: { setQuiet: on => quietCalls.push(on) },
    platform: { launchApp: () => Promise.resolve('launch') },
    data: {
      event() {},
      spotifyToken: () => Promise.resolve({ token: 'tok-123' }),
      spotifyTransfer: () => Promise.resolve({ ok: true }),
      spotify: () => Promise.resolve({ connected: true, active: false }),
      spotifyDevices: () => Promise.resolve([
        { id: 'sdk-dev-1', name: 'Glass Home TV', type: 'Computer', active: false },
        { id: 'phone-1', name: 'iPhone', type: 'Smartphone', active: false }
      ])
    }
  };
  const timers = [];
  const stage = element();
  const document = {
    hidden: false, head: element(), documentElement: element(),
    createElement: element,
    getElementById: id => id === 'stage' ? stage : null,
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const window = {
    GH, tizen: {}, Spotify: { Player: FakeSpotifyPlayer },
     navigator: {}, addEventListener() {}
  };
  const ctx = {
    window, document, navigator: {}, Promise, Audio: element, Image: element,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {}, setInterval: () => 1, clearInterval() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/js/spotifyplayer.js'), 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/js/spotify.js'), 'utf8'), ctx);
  timers.shift()(); // run 4000ms start()
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  listeners.ready({ device_id: 'sdk-dev-1' });
  assert.equal(GH.spotifyPlayer.isReady(), true);

  // Simulate Tizen 5.5 transfer: state becomes unpaused at position 0, then playback_error fires.
  listeners.player_state_changed({ paused: false, position: 0, track_window: { current_track: { name: 'Song' } } });
  assert.deepEqual(quietCalls, [true]);
  listeners.playback_error({ message: 'Playback error' });
  assert.equal(GH.spotifyPlayer.isReady(), false);
  assert.equal(GH.spotifyPlayer.isBroken(), true);
  assert.equal(disconnected, true);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Spotify app/);
  // Flush the 5s camsQuiet(false) release timer so cameras resume live video
  timers.pop()();
  assert.deepEqual(quietCalls, [true, false]);
}

async function checkDockLaunchStepAside() {
  const events = [];
  const resumed = [];
  let caller = 'org.tizen.litewebappservice op=default';
  let runningApps = [];
  function domEl() {
    const e = element();
    const props = {};
    e.children = [];
    e.firstChild = null;
    e.offsetWidth = 120;
    e.offsetHeight = 40;
    e.offsetLeft = 0;
    e.offsetTop = 0;
    e.remove = () => {};
    e.style = {
      setProperty: (k, v) => { props[k] = v; },
      getPropertyValue: k => props[k] || ''
    };
    return e;
  }
  const els = new Map();
  const getEl = id => { if (!els.has(id)) els.set(id, domEl()); return els.get(id); };
  const docListeners = {};
  const winListeners = {};
  const timers = [];
  const store = {};
  const tizen = {
    application: {
      getCurrentApplication: () => ({
        appInfo: { packageId: 'GlassHome1' },
        getRequestedAppControl: () => ({ callerAppId: caller.split(' ')[0], appControl: { operation: 'http://tizen.org/appcontrol/operation/default', data: [] } }),
        hide() {}
      }),
      getAppInfo: () => ({ version: '1.0.21' }),
      getAppsInfo: ok => ok([{ id: 'org.tizen.remotepc', name: 'Remote Access', show: false }]),
      getAppsContext: ok => ok(runningApps.map(appId => ({ appId }))),
      launch: (id, ok) => { resumed.push(id); if (ok) ok(); }
    },
    systeminfo: { getPropertyValue: (_, ok) => ok({ connected: [], disconnected: [] }) }
  };
  const document = {
    hidden: false,
    documentElement: domEl(),
    head: domEl(),
    createElement: domEl,
    createElementNS: domEl,
    createDocumentFragment: domEl,
    getElementById: getEl,
    addEventListener: (ev, fn) => { docListeners[ev] = fn; }
  };
  const window = {
    tizen, innerWidth: 1920, innerHeight: 1080,
    GH_LOCAL_KEY: 'a'.repeat(32),
    addEventListener: (ev, fn) => { winListeners[ev] = fn; }
  };
  const ctx = vm.createContext({
    window, document, tizen, location: { search: '', hash: '', href: 'file:///app/index.html' },
    Image: element, Intl, Promise, Math, Date, JSON, RegExp, Array, Object, String, Number, Error,
    localStorage: {
      getItem: k => Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null,
      setItem: (k, v) => { store[k] = v; },
      removeItem: k => { delete store[k]; }
    },
    XMLHttpRequest: function () {
      this.open = (m, u) => { this._u = u; };
      this.setRequestHeader = () => {};
      this.send = body => {
        if (this._u.indexOf('/local/event') >= 0 && body) events.push(JSON.parse(body));
        if (this._u.indexOf('/local/tick') >= 0) {
          this.status = 200;
          this.responseText = JSON.stringify({ n: 0, at: 0, id: null, homeN: 0, homeAt: 0, now: Date.now() });
        } else if (this._u.indexOf('/local/bootapp') >= 0) {
          this.status = 200;
          this.responseText = JSON.stringify({ id: null, at: 0, now: Date.now() });
        } else if (this._u.indexOf('/health') >= 0) {
          this.status = 200;
          this.responseText = JSON.stringify({ ok: true });
        } else if (this._u.indexOf('/local/state') >= 0) {
          this.status = 200;
          this.responseText = JSON.stringify({ rev: 1, photos: [], shortcuts: [] });
        } else {
          this.status = 204;
          this.responseText = '';
        }
        if (this.onload) this.onload();
      };
    },
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {}, setInterval: () => 1, clearInterval() {}
  });
  for (const script of ['config.js', 'ytparse.js', 'platform.js', 'data.js', 'backdrop.js', 'home.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/js', script), 'utf8'), ctx);
  }
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  // Move past the 3 always-shown inputs (Live TV, HDMI 1, AV) to Remote Access and press OK.
  for (let i = 0; i < 3; i++) docListeners.keydown({ keyCode: 39, preventDefault() {} });
  docListeners.keydown({ keyCode: 13, preventDefault() {} });
  docListeners.keyup({ keyCode: 13, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(resumed, ['org.tizen.remotepc'], 'first OK press launches Remote Access');

  // Remote Access takes focus (Glass Home hidden).
  runningApps = ['org.tizen.remotepc'];
  document.hidden = true;
  docListeners.visibilitychange();

  // Delayed SmartThings rule (org.tizen.litewebappservice) re-opens Glass Home + fires appcontrol!
  caller = 'org.tizen.litewebappservice op=default';
  document.hidden = false;
  docListeners.visibilitychange();
  winListeners.appcontrol();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(resumed, ['org.tizen.remotepc', 'org.tizen.remotepc'], 'Glass Home yields back to Remote Access');
  assert(!events.some(e => e.type === 'tick-ignored'), 'service tick n=0 must not log bogus tick-ignored');
}

async function checkDockCatalog() {
  const installed = [
    { id: '3KA0pm7a7V.TubiTV', name: 'Tubi - Free Movies ＆ TV', show: true },
    { id: 'com.samsung.tv.gallery', name: 'Gallery', show: true },
    { id: 'AQKO41xyKP.AmazonAlexa', name: 'Amazon Alexa', show: true },
    { id: 'MART4YixmO.emanual', name: 'e-Manual', show: true },
    { id: 'eYuOiOLYQX.KayoSports', name: 'Kayo', show: true },
    { id: '73iTZRTc34.Stan', name: 'Stan', show: true },
    { id: 'as6cYRgkPy.Binge', name: 'Binge', iconPath: '/apps/binge/icon.png', show: true },
    { id: 'AltBinge12.Binge', name: 'Binge', show: true },
    { id: 'org.tizen.remotepc', name: 'Remote PC launcher', iconPath: '/apps/remote/icon.png', show: false },
    { id: 'AbCdEf1234.Jellyfin', name: 'Jellyfin', show: true },
    { id: 'AltJelly12.Jellyfin', name: 'Jellyfin', show: true },
    { id: 'AbCdEf1234.Helper', name: 'Helper', show: false },
    { id: 'Preview123.Service', name: 'DisneyPlusPreviewService', show: true },
    { id: 'Continue12.TilesService', name: 'TilesService', show: true },
    { id: 'AppService.Recommendations', name: 'SpotifyRecomendationsService', show: true },
    { id: 'GlassHome1.GlassHome', name: 'Glass Home', show: true },
    { id: 'com.samsung.tv.setup', name: 'Setup', show: true }
  ];
  const composite = { type: 'COMP', number: 1 };
  let selectedInput;
  const tizen = {
    application: { getAppsInfo(ok) { ok(installed); }, launch(_, ok) { ok(); } },
    systeminfo: { getPropertyValue(_, ok) { ok({ connected: [], disconnected: [composite] }); } },
    tvwindow: { setSource(source, ok) { selectedInput = source; ok(); } }
  };
  const window = { tizen };
  const context = vm.createContext({ window, location: { search: '' }, setTimeout, clearTimeout });
  for (const script of ['config.js', 'platform.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/js', script), 'utf8'), context);
  }
  const { config, platform } = window.GH;
  const dock = await platform.resolveApps(config.apps.concat({ key: 'tubi', ids: ['3KA0pm7a7V.TubiTV'], names: ['^tubi'] }));
  assert.deepEqual(Object.keys(dock), ['binge', 'remote-access', 'ext:AbCdEf1234.Jellyfin']);
  assert.deepEqual(Array.from(platform.appIcons(dock.binge, config.apps.find(app => app.key === 'binge'))), [
    'file:///opt/share/webappservice/apps_icon/all/3202010022098/icon.png', 'file:///apps/binge/icon.png'
  ]);
  assert.equal(await platform.switchInput('AV'), 'input');
  assert.equal(selectedInput, composite);
  assert.equal(config.apps.find(app => app.key === 'xbox').label, 'Xbox Cloud Gaming');
  assert.equal(config.inputs.find(input => input.hdmi === 1).label, 'Xbox Series X|S');
}

async function checkSpotifyService() {
  let saved = null;
  const service = new Spotify({ get: () => saved, set: value => { saved = value; } });
  const calls = [];
  let rateLimited = false;
  service._req = async (host, method, route, headers, body) => {
    calls.push({ host, method, route, body });
    if (host === 'accounts.spotify.com') return { status: 200, json: { access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 } };
    if (rateLimited) return { status: 429, retryAfter: '45' };
    if (route === '/v1/me') return { status: 200, json: { display_name: 'Test account' } };
    if (route === '/v1/me/player/devices') return { status: 200, json: { devices: [
      { id: 'allowed-device-1234', name: 'Speaker' },
      { id: 'restricted-device-1234', name: 'Restricted', is_restricted: true }
    ] } };
    return { status: 204 };
  };
  const start = await service.start({ clientId: 'a'.repeat(32) });
  const auth = new URL(start.authorizeUrl);
  const code = 'c'.repeat(32);
  const callback = REDIRECT + '?code=' + code;
  assert.equal(auth.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  await assert.rejects(service.finish({ url: callback }), /different sign-in/);
  await assert.rejects(service.finish({ url: 'https://example.com/callback?code=' + code }), /whole Spotify callback/);
  assert.equal(calls.length, 0);
  const url = callback + '&state=' + auth.searchParams.get('state');
  const connected = await service.finish({ url });
  assert.equal(connected.connected, true);
  assert.equal(connected.user, 'Test account');
  assert.equal(new URLSearchParams(calls[0].body).has('client_secret'), false);
  assert.equal((await service.now()).active, false);
  assert.deepEqual((await service.devices()).devices.map(d => d.id), ['allowed-device-1234']);
  await service.transfer('allowed-device-1234', true);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { device_ids: ['allowed-device-1234'], play: true });
  rateLimited = true;
  await assert.rejects(service.command('pause'), /RATE_LIMITED/);
  const count = calls.length;
  await assert.rejects(service.devices(), /RATE_LIMITED/);
  assert.equal(calls.length, count);

  const another = new URL((await service.start({})).authorizeUrl);
  let resolveToken;
  service._tokenCall = () => new Promise(resolve => { resolveToken = resolve; });
  const pending = service.finish({ url: callback + '&state=' + another.searchParams.get('state') });
  service.forget();
  resolveToken({ access_token: 'test-access', refresh_token: 'test-refresh' });
  await assert.rejects(pending, /sign-in was replaced/);
  assert.equal(service.view().connected, false);
}

async function checkHomePressSignal() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-hp-'));
  const hpFile = path.join(tmpDir, 'gh_home_press');
  const staleSec = Math.floor((Date.now() - 120000) / 1000);
  fs.writeFileSync(hpFile, '999:1 ' + staleSec + ' band\n');
  const appDir = path.join(__dirname, '../app');
  const localKeySrc = fs.readFileSync(path.join(appDir, 'js/local-key.js'), 'utf8');
  const localKey = /GH_LOCAL_KEY\s*=\s*['"]([^'"]+)['"]/.exec(localKeySrc)[1];
  // sync-key.txt is gitignored and not created by CI, so it may be absent on a
  // clean checkout. Use the existing key if present; otherwise write a temp one
  // (removed in the finally) so the HTTP /sync assertions have a shared secret.
  const syncKeyPath = path.join(appDir, 'service/sync-key.txt');
  let wroteSyncKey = false;
  if (!fs.existsSync(syncKeyPath)) {
    fs.writeFileSync(syncKeyPath, 'test_only_sync_key_0123456789abcdef');
    wroteSyncKey = true;
  }
  const svc = createService({
    appDir, hosts: ['127.0.0.1'], port: 0, offline: true, homePressFile: hpFile,
    config: { dataDir: path.join(tmpDir, 'data'), pbkdf2Iterations: 200000, fetchIcons: false },
    log() {}
  });
  await new Promise((resolve, reject) => svc.start(err => err ? reject(err) : resolve()));
  try {
    const port = Number(String(svc.info().listening[0]).split(':').pop());
    const getTick = () => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/local/tick', headers: { 'X-GH-Key': svc.localKey() } }, res => {
        let body = '';
        res.on('data', c => { body += c; });
        res.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    // Stale file from an earlier boot/hour is ignored without firing.
    let t = await getTick();
    assert.equal(t.homeN, 0);

    // Single press: increments once, always full mode, stable across polls.
    const nowSec = Math.floor(Date.now() / 1000);
    fs.writeFileSync(hpFile, '1234:1 ' + nowSec + ' band\n');
    t = await getTick();
    assert.equal(t.homeN, 1);
    assert.equal(t.homeMode, 'full');
    t = await getTick();
    assert.equal(t.homeN, 1);

    // Second tap within the exact same Unix second: still detected immediately via sequence token.
    fs.writeFileSync(hpFile, '1234:2 ' + nowSec + ' full\n');
    t = await getTick();
    assert.equal(t.homeN, 2);
    assert.equal(t.homeMode, 'full');

    // HTTP POST with the same token as file does not double-count; new token increments once.
    const syncKey = fs.readFileSync(path.join(appDir, 'service/sync-key.txt'), 'utf8').trim();
    const postPress = (tok, mode) => new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST',
        path: '/sync/home-press?mode=' + mode + '&token=' + encodeURIComponent(tok),
        headers: { 'X-GH-Sync': syncKey }
      }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end();
    });
    await postPress('1234:2', 'full');
    t = await getTick();
    assert.equal(t.homeN, 2);
    await postPress('1234:3', 'band');
    fs.writeFileSync(hpFile, '1234:3 ' + nowSec + ' band\n');
    t = await getTick();
    assert.equal(t.homeN, 3);
    assert.equal(t.homeMode, 'full');

    // The arbiter collapses the SAME physical press echoed by another channel.
    const napMs = ms => new Promise(r => setTimeout(r, ms));
    // Neutralise the stale file channel so manual getTick polls never re-fire an old token.
    fs.writeFileSync(hpFile, '0:0 ' + staleSec + ' band\n');
    await getTick();

    // (A) One press reported by two channels close together (different source, same mode,
    // <400 ms, different token) counts ONCE — the second arm is swallowed as an echo.
    await napMs(1700);                                   // clear of any double-press window
    let baseN = (await getTick()).homeN;
    await postPress('echo:a', 'band');                   // the press, via HTTP
    fs.writeFileSync(hpFile, 'echo:b ' + Math.floor(Date.now() / 1000) + ' band\n');
    t = await getTick();                                 // same press, via the file channel
    assert.equal(t.homeN, baseN + 1, 'cross-channel echo of one press is collapsed to a single count');
    assert.equal(t.homeMode, 'full');

    // (B) Two distinct presses both count, both full (no double-press promotion needed).
    baseN = t.homeN;
    await napMs(1700);
    await postPress('dbl:1', 'band');
    await napMs(650);
    await postPress('dbl:2', 'band');
    t = await getTick();
    assert.equal(t.homeN, baseN + 2, 'two distinct presses both count');
    assert.equal(t.homeMode, 'full', 'every press is full mode');
  } finally {
    svc.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (wroteSyncKey) fs.rmSync(syncKeyPath, { force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
