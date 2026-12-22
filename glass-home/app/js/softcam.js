/*
 * Glass Home - live camera video decoded in software, drawn into a <canvas> with WebGL.
 * GH.softcam.start(canvas, url, onState) runs one camera in its own worker (camdecode-worker.js)
 * and returns { stop(), frames }. onState('playing') at the first picture, onState('failed', why)
 * when the stream ends, errors or stalls (the caller decides when to try again).
 */
(function () {
  'use strict';
  var GH = window.GH || (window.GH = {});
  var base = location.href.replace(/[^/]*$/, '');
  var ok = !!(window.Worker && window.WebAssembly && window.fetch);
  if (ok) {
    try {
      var c = document.createElement('canvas');
      var probeGl = c.getContext('webgl') || c.getContext('experimental-webgl');
      ok = !!probeGl;
      if (probeGl) { var lose = probeGl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); }
    } catch (e) { ok = false; }
  }
  var STALL_MS = 12000;           // no picture for this long: treat as failed

  function releaseGl(gl) {
    try {
      var lose = gl && gl.getExtension && gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch (e) { /* gone */ }
  }

  // WebGL: three single-channel textures (Y, U, V) and a shader that converts to RGB.
  function renderer(canvas) {
    var gl = null;
    try {
      gl = (canvas && (canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false }) ||
        canvas.getContext('experimental-webgl'))) || null;
      if (!gl || (gl.isContextLost && gl.isContextLost())) return null;
      var sh = function (type, src) {
        var s = gl.createShader(type);
        if (!s) return null;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;   // bad shader: bail so the caller shows stills
        return s;
      };
      var vs = sh(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 t;void main(){t=vec2((p.x+1.0)/2.0,(1.0-p.y)/2.0);gl_Position=vec4(p,0.0,1.0);}');
      var fs = sh(gl.FRAGMENT_SHADER, 'precision mediump float;varying vec2 t;uniform sampler2D Y,U,V;' +
        'void main(){float y=1.1643*(texture2D(Y,t).r-0.0625);float u=texture2D(U,t).r-0.5;float v=texture2D(V,t).r-0.5;' +
        'gl_FragColor=vec4(y+1.5958*v,y-0.39173*u-0.8129*v,y+2.017*u,1.0);}');
      if (!vs || !fs) { releaseGl(gl); return null; }
      var prog = gl.createProgram();
      if (!prog) { releaseGl(gl); return null; }
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { releaseGl(gl); return null; }    // link failed: bail so the caller shows stills
      gl.useProgram(prog);
      var buf = gl.createBuffer();
      if (!buf) { releaseGl(gl); return null; }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, 'p');
      if (loc < 0) { releaseGl(gl); return null; }
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      var tex = ['Y', 'U', 'V'].map(function (name, i) {
        var t = gl.createTexture();
        if (!t) return null;
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.uniform1i(gl.getUniformLocation(prog, name), i);
        return t;
      });
      if (tex.some(function (t) { return !t; })) { releaseGl(gl); return null; }
      var tw = 0;
      var th = 0;
      var draw = function draw(w, h, data) {
        if (gl.isContextLost && gl.isContextLost()) return false;
        try {
          if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
          var a = new Uint8Array(data);
          var size = w * h;
          var q = size >> 2;
          var fresh = tw !== w || th !== h;
          tw = w;
          th = h;
          [[a.subarray(0, size), w, h], [a.subarray(size, size + q), w >> 1, h >> 1], [a.subarray(size + q, size + 2 * q), w >> 1, h >> 1]]
            .forEach(function (pl, i) {
              gl.activeTexture(gl.TEXTURE0 + i);
              gl.bindTexture(gl.TEXTURE_2D, tex[i]);
              if (fresh) gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, pl[1], pl[2], 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, pl[0]);
              else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pl[1], pl[2], gl.LUMINANCE, gl.UNSIGNED_BYTE, pl[0]);
            });
          gl.viewport(0, 0, w, h);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          return true;
        } catch (e) {
          return false;
        }
      };
      draw.dispose = function () { releaseGl(gl); };
      return draw;
    } catch (e) {
      releaseGl(gl);
      return null;
    }
  }

  function start(canvas, url, onState, opts) {
    opts = opts || {};
    var h = { frames: 0, stopped: false, worker: null, stop: function () { h.stopped = true; } };
    var draw = renderer(canvas);
    if (!draw) { setTimeout(function () { onState('failed', 'no WebGL'); }, 0); return h; }
    var playing = false;
    var lastFrame = Date.now();
    var w;
    try {
      w = new Worker('js/camdecode-worker.js');
    } catch (e) {
      draw.dispose();
      setTimeout(function () { onState('failed', 'worker-init'); }, 0);
      return h;
    }
    h.worker = w;
    function fail(why) {
      if (h.stopped) return;
      h.stop();
      onState('failed', why);
    }
    // A lost GL context (old-TV GPU under memory pressure) otherwise keeps "playing" with a blank
    // canvas and never trips the stall watchdog, so the tile never falls back to snapshots.
    function onContextLost(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      fail('webgl-context-lost');
    }
    if (canvas && canvas.addEventListener) canvas.addEventListener('webglcontextlost', onContextLost, false);
    var watch = setInterval(function () {
      if (Date.now() - lastFrame > (playing ? STALL_MS : STALL_MS * 2)) fail(playing ? 'stalled' : 'no picture');
    }, 2000);
    w.onmessage = function (e) {
      var m = e.data;
      if (h.stopped) return;
      if (m.type === 'frame') {
        if (draw(m.w, m.h, m.data) === false) { fail('webgl-draw-failed'); return; }
        w.postMessage({ type: 'drawn' });
        h.frames++;
        lastFrame = Date.now();
        if (!playing) { playing = true; onState('playing'); }
      } else if (m.type === 'ended') {
        fail(m.why);
      }
    };
    w.onerror = function (e) { fail('worker: ' + (e && e.message)); };
    w.postMessage({ type: 'start', url: url, wasmUrl: base + 'js/vendor/jessibuca/videodec.wasm', maxFps: opts.maxFps || 15 });
    h.stop = function () {
      if (h.stopped) return;
      h.stopped = true;
      clearInterval(watch);
      if (canvas && canvas.removeEventListener) canvas.removeEventListener('webglcontextlost', onContextLost, false);
      try { w.postMessage({ type: 'stop' }); } catch (e) { /* gone */ }
      setTimeout(function () { try { w.terminate(); } catch (e) { /* gone */ } }, 50);
      try { draw.dispose(); } catch (e) { /* gone */ }
    };
    return h;
  }

  GH.softcam = ok ? { start: start } : null;
}());
