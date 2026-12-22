/*
 * Glass Home - camera decoding worker: reads one camera's live stream (HTTP-FLV relayed by the
 * TV's own service), decodes the H.264 video in software (Jessibuca's FFmpeg decoder, compiled to
 * WebAssembly and converted to the WebAssembly this TV understands) and sends each picture (I420)
 * to the page, which draws it with WebGL. Video only - sound plays through the TV's real player.
 *
 * Why: this TV gives a web app one hardware video decoder, so a second <video> pauses the first.
 * Software decoding gets every camera live at once.
 *
 * In:  { type: 'start', url, wasmUrl, maxFps } | { type: 'drawn' }
 * Out: { type: 'ready' } | { type: 'info', width, height } | { type: 'frame', w, h, data }
 *      | { type: 'ended', why } | { type: 'stats', frames, decodeMs }
 */
/* global importScripts, JessibucaVideoDec */
'use strict';
importScripts('vendor/jessibuca/videodec.js');

var M = null;
var dec = null;
var width = 0;
var height = 0;
var inFlight = 0;                 // pictures sent and not yet drawn: never queue up behind the page
var minGap = 0;                   // ms between pictures sent (frame-rate cap)
var lastSent = 0;
var frames = 0;
var decodeMs = 0;
var ended = false;

function post(o, transfer) { self.postMessage(o, transfer || []); }
function end(why) { if (ended) return; ended = true; post({ type: 'ended', why: String(why).slice(0, 160) }); }

function loadWasm(url) {
  return new Promise(function (resolve, reject) {
    var x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.responseType = 'arraybuffer';
    x.onload = function () { if (x.response && x.response.byteLength) resolve(x.response); else reject(new Error('decoder load ' + x.status)); };
    x.onerror = function () { reject(new Error('decoder load error')); };
    x.send();
  });
}

function startDecoder(wasm) {
  return new Promise(function (resolve, reject) {
    var mod = {
      wasmBinary: wasm,
      print: function () {},
      printErr: function () {},
      onAbort: function (w) { reject(new Error('decoder aborted ' + w)); }
    };
    mod.postRun = function () {
      dec = new mod.VideoDecoder({
        videoInfo: function (w, h) { width = w; height = h; post({ type: 'info', width: w, height: h }); },
        yuvData: function (ptr) {
          if (ended || width <= 0 || height <= 0) return;
          frames++;
          var now = Date.now();
          if (inFlight > 1 || now - lastSent < minGap) return;     // page busy, or above the cap
          lastSent = now;
          var size = width * height;
          var q = size >> 2;
          var y = M.HEAPU32[ptr >> 2];
          var u = M.HEAPU32[(ptr >> 2) + 1];
          var v = M.HEAPU32[(ptr >> 2) + 2];
          var buf = new Uint8Array(size + 2 * q);
          buf.set(M.HEAPU8.subarray(y, y + size), 0);
          buf.set(M.HEAPU8.subarray(u, u + q), size);
          buf.set(M.HEAPU8.subarray(v, v + q), size + q);
          inFlight++;
          post({ type: 'frame', w: width, h: height, data: buf.buffer }, [buf.buffer]);
        },
        errorInfo: function (s) { end('decoder: ' + s); }
      });
      resolve();
    };
    M = mod;                      // Emscripten fills in mod (HEAPU8, VideoDecoder) and calls postRun
    try {
      var ready = JessibucaVideoDec(mod);
      if (ready && ready.catch) ready.catch(reject);
    } catch (e) { reject(e); }
  });
}

// ---------- FLV: video tags only ----------
var pending = null;
var headerDone = false;

function concat(a, b) {
  if (!a || !a.length) return b;
  var c = new Uint8Array(a.length + b.length);
  c.set(a, 0);
  c.set(b, a.length);
  return c;
}

function feed(chunk) {
  pending = concat(pending, chunk);
  var p = 0;
  if (!headerDone) {
    if (pending.length < 13) return;
    if (pending[0] !== 0x46 || pending[1] !== 0x4c || pending[2] !== 0x56) { end('not a video stream'); return; }
    p = (pending[5] << 24 | pending[6] << 16 | pending[7] << 8 | pending[8]) + 4;
    headerDone = true;
  }
  while (pending.length - p >= 11) {
    var type = pending[p] & 0x1f;
    var size = (pending[p + 1] << 16) | (pending[p + 2] << 8) | pending[p + 3];
    if (size > 4 * 1024 * 1024) { end('bad tag size'); return; }
    if (pending.length - p < 11 + size + 4) break;
    var ts = ((pending[p + 7] << 24) | (pending[p + 4] << 16) | (pending[p + 5] << 8) | pending[p + 6]) >>> 0;
    var d = p + 11;
    if (type === 9 && size > 5 && (pending[d] & 15) === 7) {
      var pkt = pending[d + 1];
      var payload = pending.subarray(d + 5, d + size);
      if (pkt === 0) dec.setCodec('avc', 'avcc', payload.slice(0));          // AVC configuration
      else if (pkt === 1) {
        var t0 = Date.now();
        dec.decode(payload.slice(0), (pending[d] >> 4) === 1 ? 1 : 0, ts);
        decodeMs += Date.now() - t0;
      }
    }
    p = d + size + 4;
  }
  pending = pending.subarray(p);
}

var activeReader = null;
var abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;

function stream(url) {
  var opts = { cache: 'no-store' };
  if (abortCtrl) opts.signal = abortCtrl.signal;
  return fetch(url, opts).then(function (r) {
    if (!r.ok || !r.body) throw new Error('camera answered HTTP ' + r.status);
    var reader = r.body.getReader();
    activeReader = reader;
    function pump() {
      return reader.read().then(function (x) {
        if (x.done) { end('stream ended'); return; }
        if (ended) { try { reader.cancel(); } catch (e) { /* closing */ } return; }
        try { feed(x.value); } catch (e) { end('decode: ' + e.message); return; }
        return pump();
      });
    }
    return pump();
  });
}

var statsTimer = setInterval(function () {
  post({ type: 'stats', frames: frames, decodeMs: decodeMs });
  frames = 0;
  decodeMs = 0;
}, 10000);

self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'drawn') { inFlight = Math.max(0, inFlight - 1); return; }
  if (m.type === 'stop') {
    ended = true;
    clearInterval(statsTimer);
    if (activeReader) { try { activeReader.cancel(); } catch (err) { /* ignore */ } activeReader = null; }
    if (abortCtrl) { try { abortCtrl.abort(); } catch (err) { /* ignore */ } abortCtrl = null; }
    if (dec && dec.clear) { try { dec.clear(); } catch (err) { /* ignore */ } }
    pending = null;
    try { self.close(); } catch (err) { /* ignore */ }
    return;
  }
  if (m.type !== 'start') return;
  minGap = m.maxFps ? Math.floor(1000 / m.maxFps) - 5 : 0;
  loadWasm(m.wasmUrl).then(startDecoder).then(function () {
    if (ended) return;
    post({ type: 'ready' });
    return stream(m.url);
  }).catch(function (err) { if (!ended) end((err && err.message) || err); });
};
