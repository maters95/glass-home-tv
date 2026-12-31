// Glass Home service - Reolink cameras (a Home Hub or NVR on the home network).
// Node 12 API only (http/https). Talks to Reolink's HTTP API:
//   POST /cgi-bin/api.cgi?cmd=Login                 -> session token (about an hour)
//   POST /cgi-bin/api.cgi?cmd=GetChannelstatus      -> cameras on the hub
//   GET  /cgi-bin/api.cgi?cmd=Snap&channel=N        -> a JPEG of camera N right now
// The login is kept here on the TV (state.json, mode 0600) and is never sent to the TV app or
// the website; the app only ever asks this service for pictures. Only private (home network)
// addresses are allowed, so the setting can't be used to make the TV fetch from the internet.
'use strict';
var http = require('http');
var https = require('https');
var netu = require('./netutil.js');

var TOKEN_MARGIN_MS = 5 * 60 * 1000;     // renew the token this long before it expires
var SNAP_TIMEOUT_MS = 8000;               // a sleeping battery camera can take a few seconds to wake
var API_TIMEOUT_MS = 8000;
var MAX_JPEG = 4 * 1024 * 1024;

// Node 4 (the TV) has no Buffer.from(string); compat.js does the same check.
function utf8(s) {
  if (typeof Buffer.alloc === 'function') return Buffer.from(String(s), 'utf8');
  return new Buffer(String(s), 'utf8');   // eslint-disable-line no-buffer-constructor
}

function isPrivateHost(h) {
  if (!netu.isIpLiteral(h)) return false;          // IP addresses only: no names to resolve elsewhere
  return !netu.isPublicUnicast(h) && !/^(127\.|0\.|169\.254\.|::1$|fe80)/i.test(h);
}

function Cameras(opts) {
  this.get = opts.get;          // () -> saved config { host, https, user, password, channels } or null
  this.set = opts.set;          // (config) -> saves it
  this.log = opts.log || function () {};
  this.event = opts.event || function () {};
  this.token = null;
  this.tokenUntil = 0;
  this.loggingIn = null;
  this.busy = {};               // channel -> true while a snapshot is in flight
  this.lastError = null;
  this.stats = { snaps: 0, fails: 0, since: Date.now() };
  this.per = {};                // channel -> { ok, fail, avgMs, maxMs, lastOkAt, bytes, lastError }
}

// Read-only diagnostics (sync key): settings without the password, plus per-camera timings.
Cameras.prototype.diag = function () {
  var v = this.view();
  v.per = this.per;
  v.lastRefresh = this.lastRefresh || null;
  v.live = this.liveStats || {};
  v.raw = this.lastRaw || null;          // the hub's own answer at the last refresh (names, online)
  v.liveOpen = this.liveOpen || 0;
  v.now = Date.now();
  return v;
};

// ---------- low-level request ----------
Cameras.prototype._request = function (cfg, method, path, body, timeoutMs, wantBinary) {
  return new Promise(function (resolve, reject) {
    var mod = cfg.https ? https : http;
    var payload = body == null ? null : utf8(JSON.stringify(body));
    var req = mod.request({
      host: cfg.host,
      port: cfg.port || (cfg.https ? 443 : 80),
      path: path,
      method: method,
      rejectUnauthorized: false,           // hubs use a self-signed certificate
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
    }, function (res) {
      var chunks = [];
      var size = 0;
      res.on('data', function (c) {
        size += c.length;
        if (size > MAX_JPEG) { req.abort(); reject(new Error('response too large')); return; }
        chunks.push(c);
      });
      res.on('end', function () {
        var buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: buf });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, function () { req.abort(); reject(new Error('timeout')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
};

function parseApi(r) {
  var text = r.body.toString('utf8');
  var j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('not a Reolink API answer (HTTP ' + r.status + ')'); }
  var first = Array.isArray(j) ? j[0] : j;
  if (!first) throw new Error('empty answer');
  if (first.code !== 0) {
    var err = first.error || {};
    var e2 = new Error(err.detail || ('code ' + first.code));
    e2.rspCode = err.rspCode;
    throw e2;
  }
  return first.value || {};
}

// ---------- session ----------
Cameras.prototype._login = function (cfg) {
  var self = this;
  if (this.loggingIn) return this.loggingIn;
  var body = [{ cmd: 'Login', param: { User: { Version: '0', userName: cfg.user, password: cfg.password } } }];
  this.loggingIn = this._request(cfg, 'POST', '/cgi-bin/api.cgi?cmd=Login', body, API_TIMEOUT_MS).then(function (r) {
    var v = parseApi(r);                 // throws on "wrong password": must still clear loggingIn below
    var t = v.Token || {};
    if (!t.name) throw new Error('no token in the answer');
    self.token = t.name;
    // Refresh TOKEN_MARGIN_MS before expiry, but never put tokenUntil in the
    // past: a lease shorter than the margin would otherwise force a fresh login
    // on every request. For such a short lease, fall back to half its lifetime.
    var leaseMs = Math.max(60, Number(t.leaseTime) || 3600) * 1000;
    self.tokenUntil = Date.now() + Math.max(leaseMs - TOKEN_MARGIN_MS, Math.floor(leaseMs / 2));
    return self.token;
  }).then(function (tok) {
    self.loggingIn = null;
    return tok;
  }, function (e) {
    self.loggingIn = null;               // any failure, network or a refusal, so the next try is fresh
    throw e;
  });
  return this.loggingIn;
};

Cameras.prototype._token = function (cfg) {
  if (this.token && Date.now() < this.tokenUntil) return Promise.resolve(this.token);
  return this._login(cfg);
};

// Calls an API command, logging in again once if the hub has forgotten the token.
Cameras.prototype._api = function (cfg, cmd, param) {
  var self = this;
  function once() {
    return self._token(cfg).then(function (tok) {
      var body = [{ cmd: cmd, action: 0, param: param || {} }];
      return self._request(cfg, 'POST', '/cgi-bin/api.cgi?cmd=' + cmd + '&token=' + encodeURIComponent(tok), body, API_TIMEOUT_MS);
    }).then(parseApi);
  }
  return once().catch(function (e) {
    if (e && (e.rspCode === -6 || /login/i.test(e.message))) { self.token = null; return once(); }
    throw e;
  });
};

// ---------- public ----------
Cameras.prototype.configured = function () {
  var c = this.get();
  return !!(c && c.host && c.user && c.password);
};

// What the website shows: never includes the password.
Cameras.prototype.view = function () {
  var c = this.get() || {};
  return {
    host: c.host ? c.host + (c.port ? ':' + c.port : '') : '', https: !!c.https, user: c.user || '', hasPassword: !!c.password,
    channels: c.channels || [], lastError: this.lastError, stats: this.stats
  };
};

// What the TV app needs: just the cameras.
Cameras.prototype.list = function () {
  var c = this.get() || {};
  return { configured: this.configured(), channels: (c.channels || []).map(function (ch) {
    return { n: ch.n, name: ch.name, online: ch.online };
  }), lastError: this.lastError };
};

// Saves new settings after proving they work. body: { host, user, password? (blank = keep) }
Cameras.prototype.configure = function (body) {
  var self = this;
  var old = this.get() || {};
  var host = String(body.host || '').trim();
  var port = null;
  var hp = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/.exec(host);      // "192.168.0.70:8080"
  if (hp) { host = hp[1]; port = Number(hp[2]); }
  var user = String(body.user || '').trim();
  var password = body.password ? String(body.password) : (old.password || '');
  if (!isPrivateHost(host)) return Promise.reject(httpErr(400, 'host must be the hub\'s IP address on your home network'));
  if (!user || user.length > 64 || !password || password.length > 128) return Promise.reject(httpErr(400, 'user and password are required'));
  // Try plain HTTP first, then HTTPS (newer hubs only answer on HTTPS).
  var tries = [{ host: host, port: port, https: false, user: user, password: password },
    { host: host, port: port, https: true, user: user, password: password }];
  var lastErr = null;
  function attempt(i) {
    if (i >= tries.length) return Promise.reject(lastErr || new Error('the hub did not answer'));
    var cfg = tries[i];
    self.token = null;
    return self._login(cfg).then(function () {
      return self._channels(cfg).then(function (channels) {
        cfg.channels = channels;
        self.set(cfg);
        self.lastError = null;
        self.event('cams-configured', { https: cfg.https, cameras: channels.length });
        return self.view();
      });
    }, function (e) {
      lastErr = e;
      // The hub answered (e.g. wrong password): HTTPS won't change that, so stop here.
      if (e && e.rspCode != null) return Promise.reject(e);
      return attempt(i + 1);
    });
  }
  return attempt(0).catch(function (e) {
    self.lastError = e.message;
    throw httpErr(/password|login|user/i.test(e.message) ? 401 : 502, e.message);
  });
};

Cameras.prototype._channels = function (cfg, strict) {
  var self = this;
  return this._api(cfg, 'GetChannelstatus').then(function (v) {
    var list = Array.isArray(v.status) ? v.status : [];
    // Names we've seen before: an offline camera comes back from the hub with no name at all.
    var seen = (cfg && cfg.seen) || {};
    ((cfg && cfg.channels) || []).forEach(function (c) { if (c.name && !/^Camera\s?\d+$/i.test(c.name)) seen[c.n] = c.name; });
    self.lastRaw = list.map(function (s) { return { n: s.channel, name: s.name, online: s.online, model: s.typeInfo }; });
    var all = list.map(function (s) {
      var n = Number(s.channel) || 0;
      var name = String(s.name || seen[n] || ('Camera ' + (n + 1))).slice(0, 40);
      var c = { n: n, name: name, online: s.online === 1 || s.online === true, model: String(s.typeInfo || '').slice(0, 40) };
      if (s.name && (c.online || c.model)) seen[n] = name;
      return c;
    }).sort(function (a, b) { return a.n - b.n; });
    if (cfg) cfg.seen = seen;
    // A hub has fixed slots (8 on a Home Hub), filled in order; empty ones are offline with no
    // model. An offline camera (flat battery, out of Wi-Fi range) looks just like an empty slot,
    // so keep every slot up to the last one that clearly has a camera, plus any we know by name.
    var last = -1;
    all.forEach(function (c) { if (c.online || c.model || seen[c.n]) last = Math.max(last, c.n); });
    var real = all.filter(function (c) { return c.n <= last; });
    return (real.length ? real : all).slice(0, 16);
  }).catch(function (e) {
    // A refresh must not replace a good saved list with a guess (hub busy, login refused).
    if (strict) throw e;
    // Single cameras have no channel list: treat them as one channel.
    return [{ n: 0, name: 'Camera', online: true, model: '' }];
  });
};

Cameras.prototype.refreshChannels = function () {
  var self = this;
  var cfg = this.get();
  if (!this.configured()) return Promise.resolve(this.list());
  var t0 = Date.now();
  return this._channels(cfg, true).then(function (channels) {
    cfg.channels = channels;
    self.set(cfg);
    self.lastRefresh = { ok: true, ms: Date.now() - t0, at: Date.now() };
    return self.list();
  }, function (e) {
    self.lastRefresh = { ok: false, ms: Date.now() - t0, at: Date.now(), error: e.message };
    throw e;
  });
};

Cameras.prototype.forget = function () {
  this.set(null);
  this.token = null;
  this.lastError = null;
};

// Pipes one JPEG from camera n to res. One request per camera at a time; extra ones get 429
// so a slow camera never builds a queue on the hub.
Cameras.prototype.snap = function (n, res, send, width) {
  var self = this;
  // Ask the hub for a picture sized for the tile (much faster from battery cameras). Hubs that
  // don't support it answer with an error once; that channel then always gets full size.
  this.noSize = this.noSize || {};
  var w = Number(width) || 0;
  var sized = w >= 160 && w <= 2560 && !this.noSize[n];
  var sizeQ = sized ? '&width=' + w + '&height=' + Math.round(w * 9 / 16) : '';
  var cfg = this.get();
  if (!this.configured()) return send(res, 409, { error: 'not-configured' });
  if (this.busy[n]) return send(res, 429, { error: 'busy' });
  this.busy[n] = true;
  var t0 = Date.now();
  var p = this.per[n] || (this.per[n] = { ok: 0, fail: 0, avgMs: 0, maxMs: 0, lastOkAt: 0, lastError: null });
  var done = function () { self.busy[n] = false; };
  this._token(cfg).then(function (tok) {
    var path = '/cgi-bin/api.cgi?cmd=Snap&channel=' + n + sizeQ + '&rs=' + Math.random().toString(36).slice(2, 10) +
      '&token=' + encodeURIComponent(tok);
    return self._request(cfg, 'GET', path, null, SNAP_TIMEOUT_MS, true);
  }).then(function (r) {
    done();
    if (/image\/jpe?g/i.test(r.type) && r.body.length > 100) {
      self.stats.snaps++;
      var ms = Date.now() - t0;
      p.ok++;
      p.avgMs = p.avgMs ? Math.round(p.avgMs * 0.9 + ms * 0.1) : ms;
      p.maxMs = Math.max(p.maxMs, ms);
      p.lastOkAt = Date.now();
      p.bytes = r.body.length;
      p.sized = sized ? w : false;
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': r.body.length, 'Cache-Control': 'no-store' });
      return res.end(r.body);
    }
    // A JSON answer instead of a picture: usually an expired token.
    try { parseApi(r); } catch (e) {
      if (e.rspCode === -6) self.token = null;
      else if (sized) { self.noSize[n] = true; p.sized = false; }   // size not supported: full size from now on
      throw e;
    }
    throw new Error('no picture');
  }).catch(function (e) {
    done();
    self.stats.fails++;
    self.lastError = e.message;
    p.fail++;
    p.lastError = e.message + ' (' + (Date.now() - t0) + ' ms)';
    send(res, 502, { error: 'camera', detail: e.message });
  });
};

// ---------- live video (HTTP-FLV from the hub) ----------
// The hub serves each camera as FLV over plain HTTP:
//   GET /flv?port=1935&app=bcs&stream=channel<N>_<q>.bcs&token=...   q = sub | ext | main
// sub is small (about 640x360), ext is "clear" (about 1280x720), main is full resolution (often
// H.265, which the TV's browser player can't use). The service relays it so the hub login never
// leaves the TV's service.
var LIVE_Q = { sub: 1, ext: 1, main: 1 };
var MAX_LIVE = 8;                       // streams at once (every tile live + slack while reconnecting)

Cameras.prototype._openLive = function (n, q) {
  var self = this;
  var cfg = this.get();
  return this._token(cfg).then(function (tok) {
    return new Promise(function (resolve, reject) {
      var mod = cfg.https ? https : http;
      var req = mod.request({
        host: cfg.host, port: cfg.port || (cfg.https ? 443 : 80), method: 'GET', rejectUnauthorized: false,
        path: '/flv?port=1935&app=bcs&stream=channel' + n + '_' + q + '.bcs&token=' + encodeURIComponent(tok)
      }, function (up) {
        var type = String(up.headers['content-type'] || '');
        if (up.statusCode !== 200 || /json|html|text/i.test(type)) {
          var chunks = [];
          up.on('data', function (c) { if (chunks.length < 8) chunks.push(c); });
          up.on('end', function () {
            var text = Buffer.concat(chunks).toString('utf8').slice(0, 200);
            if (/please login|rspCode"\s*:\s*-6/i.test(text)) self.token = null;
            reject(new Error('hub refused the stream (HTTP ' + up.statusCode + ' ' + text.replace(/\s+/g, ' ').slice(0, 80) + ')'));
          });
          // Without this, a socket error while draining the refusal body is an
          // unhandled stream 'error' — it would never settle the promise (and
          // can crash the process). reject so live() sends 502 / bumps fails.
          up.on('error', function (e) { reject(e instanceof Error ? e : new Error('hub refused the stream (stream error)')); });
          return;
        }
        resolve({ up: up, req: req });
      });
      // A sleeping battery camera can take 10-20 s to start streaming; afterwards this also ends
      // a stream that has stopped sending for that long.
      req.setTimeout(20000, function () { req.abort(); reject(new Error('timeout')); });
      req.on('error', reject);
      req.end();
    });
  });
};

// Relays camera n's live stream to res until the TV app closes it.
Cameras.prototype.live = function (n, q, req, res, send) {
  var self = this;
  if (!this.configured()) return send(res, 409, { error: 'not-configured' });
  q = LIVE_Q[q] ? q : 'sub';
  this.liveOpen = this.liveOpen || 0;
  if (this.liveOpen >= MAX_LIVE) return send(res, 429, { error: 'too-many-streams' });
  this.liveOpen++;
  var key = n + '_' + q;
  var L = (this.liveStats = this.liveStats || {})[key] || (this.liveStats[key] = { opens: 0, fails: 0, bytes: 0, open: 0, lastError: null, firstByteMs: 0 });
  L.opens++;
  var t0 = Date.now();
  var closed = false;
  var upstream = null;
  var finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    self.liveOpen--;
    if (upstream) { L.open--; try { upstream.req.abort(); } catch (e) { /* already gone */ } }
  }
  req.on('close', function () { closed = true; finish(); });
  res.on('close', function () { closed = true; finish(); });
  this._openLive(n, q).then(function (s) {
    // The client may have disconnected while the hub was waking (battery
    // cameras take 10-20s). finish() already ran then, but with upstream
    // still null it could not abort this connection, so abort it here
    // instead of storing it and leaving the hub stream open; do not bump
    // L.open (finish() already balanced liveOpen).
    if (finished) { try { s.req.abort(); } catch (e) { /* client already gone */ } return; }
    upstream = s;
    L.open++;
    L.firstByteMs = Date.now() - t0;
    res.writeHead(200, { 'Content-Type': 'video/x-flv', 'Cache-Control': 'no-store' });
    s.up.on('data', function (c) { L.bytes += c.length; });
    s.up.on('end', function () { finish(); try { res.end(); } catch (e) { /* closed */ } });
    s.up.on('error', function (e) { L.lastError = e.message; finish(); try { res.end(); } catch (e2) { /* closed */ } });
    s.up.pipe(res);
  }, function (e) {
    L.fails++;
    L.lastError = e.message;
    finish();
    if (!closed) send(res, 502, { error: 'camera', detail: e.message });
  });
};

// For checking from the PC (sync key): reads a few seconds of a stream and reports what is in
// it - codecs, sizes, data rate - but never the video itself.
Cameras.prototype.probe = function (n, q, seconds) {
  var self = this;
  if (!this.configured()) return Promise.reject(new Error('not-configured'));
  q = LIVE_Q[q] ? q : 'sub';
  var t0 = Date.now();
  return this._openLive(n, q).then(function (s) {
    return new Promise(function (resolve) {
      var buf = [];
      var size = 0;
      var firstAt = 0;
      var stop = setTimeout(done, Math.min(10, Math.max(2, seconds || 4)) * 1000);
      s.up.on('data', function (c) { if (!firstAt) firstAt = Date.now(); size += c.length; if (size < 2 * 1024 * 1024) buf.push(c); });
      s.up.on('end', done);
      s.up.on('error', done);
      var sent = false;
      function done() {
        if (sent) return;
        sent = true;
        clearTimeout(stop);
        try { s.req.abort(); } catch (e) { /* gone */ }
        var b = Buffer.concat(buf);
        var out = { channel: n, q: q, firstByteMs: firstAt ? firstAt - t0 : null, bytes: size,
          kbps: Math.round(size * 8 / Math.max(1, (Date.now() - (firstAt || t0))) ), flv: b.length > 9 && b.toString('ascii', 0, 3) === 'FLV' };
        if (out.flv) {
          out.hasAudio = !!(b[4] & 4);
          out.hasVideo = !!(b[4] & 1);
          // Walk the first tags for the codecs.
          var p = 9 + 4;
          var seen = 0;
          while (p + 11 < b.length && seen < 60) {
            var type = b[p];
            var len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
            var d = p + 11;
            if (d >= b.length) break;
            if (type === 9 && out.videoCodec == null) out.videoCodec = { 7: 'H.264', 12: 'H.265' }[b[d] & 15] || ('id ' + (b[d] & 15));
            // AVC sequence header (AVCPacketType 0): the H.264 profile and level.
            if (type === 9 && (b[d] & 15) === 7 && b[d + 1] === 0 && out.profile == null && d + 9 < b.length) {
              out.profile = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High' }[b[d + 6]] || ('id ' + b[d + 6]);
              out.level = b[d + 8] / 10;
            }
            if (type === 8 && out.audioCodec == null) out.audioCodec = { 10: 'AAC', 2: 'MP3', 7: 'G.711A', 8: 'G.711U' }[b[d] >> 4] || ('id ' + (b[d] >> 4));
            if (type === 18 && out.meta == null) {
              var txt = b.toString('binary', d, Math.min(b.length, d + len));   // Node 4: no 'latin1'
              var rd = function (name) {
                var i = txt.indexOf(name);
                if (i < 0 || b.length < d + i + name.length + 9) return null;
                return b.readDoubleBE(d + i + name.length + 1);
              };
              out.width = rd('width');
              out.height = rd('height');
              out.fps = rd('framerate');
            }
            p = d + len + 4;
            seen++;
          }
        }
        resolve(out);
      }
    });
  }).catch(function (e) {
    return { channel: n, q: q, error: e.message };
  });
};

function httpErr(status, message) {
  var e = new Error(message);
  e.status = status;
  return e;
}

module.exports = { Cameras: Cameras, isPrivateHost: isPrivateHost };
