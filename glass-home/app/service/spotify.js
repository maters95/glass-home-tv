// Glass Home service - Spotify "now playing" and play/pause/skip, via Spotify's Web API.
// Node 4 compatible (http/https/crypto/querystring only).
//
// Sign-in is Spotify's own page (authorization code + PKCE, no client secret): the owner opens it
// from the Glass Home website on their phone, where Spotify is usually already signed in, and
// taps Agree. Spotify only returns to https or 127.0.0.1 addresses, so the phone then shows
// "can't connect to 127.0.0.1" - the owner copies that address back into the website, which
// hands the one-time code to this service. The refresh token stays here (state.json) and is never
// sent to the TV app or the website.
//
// Spotify Development Mode (2026): the app owner needs Premium; up to 5 users; the player
// endpoints used here (me/player, play, pause, next, previous) are all still available.
'use strict';
var https = require('https');
var crypto = require('crypto');
var qs = require('querystring');

var REDIRECT = 'http://127.0.0.1:8090/spotify/callback';
// streaming + user-read-email/private: for Glass Home's own player (Spotify's Web Playback SDK).
var SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing streaming user-read-email user-read-private';
var CACHE_MS = 2500;             // the TV asks every few seconds; one Spotify call per 2.5 s at most
var PENDING_MS = 15 * 60 * 1000; // how long a started sign-in stays valid

function utf8(s) {
  if (typeof Buffer.alloc === 'function') return Buffer.from(String(s), 'utf8');
  return new Buffer(String(s), 'utf8');   // eslint-disable-line no-buffer-constructor
}

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function httpErr(status, message) {
  var e = new Error(message);
  e.status = status;
  return e;
}

function Spotify(opts) {
  this.get = opts.get;              // () -> { clientId, refresh, user } or null
  this.set = opts.set;
  this.event = opts.event || function () {};
  this.access = null;
  this.accessUntil = 0;
  this.refreshing = null;
  this.pending = null;              // { verifier, state, at } while a sign-in is in progress
  this.cache = null;
  this.cacheAt = 0;
  this.inflight = null;
  this.lastError = null;
  this.retryUntil = 0;
  this.stats = { polls: 0, fails: 0, commands: 0 };
}

// ---------- HTTPS ----------
Spotify.prototype._req = function (host, method, path, headers, body, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var payload = body == null ? null : utf8(body);
    var h = headers || {};
    if (payload) h['Content-Length'] = payload.length;
    var req = https.request({ host: host, port: 443, method: method, path: path, headers: h }, function (res) {
      var chunks = [];
      var size = 0;
      res.on('data', function (c) {
        size += c.length;
        if (size > 512 * 1024) { req.abort(); reject(new Error('response too large')); return; }
        chunks.push(c);
      });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
        resolve({ status: res.statusCode, json: json, retryAfter: res.headers['retry-after'] });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs || 8000, function () { req.abort(); reject(new Error('timeout')); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
};

Spotify.prototype._tokenCall = function (form) {
  return this._req('accounts.spotify.com', 'POST', '/api/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' }, qs.stringify(form)).then(function (r) {
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      var j = r.json || {};
      var e = httpErr(r.status === 400 ? 400 : 502, 'Spotify refused: ' + (j.error_description || j.error || ('HTTP ' + r.status)));
      e.spotify = j.error;
      throw e;
    }
    return r.json;
  });
};

Spotify.prototype._token = function () {
  var self = this;
  var c = this.get();
  if (!c || !c.refresh || !c.clientId) return Promise.reject(httpErr(409, 'not-connected'));
  if (this.access && Date.now() < this.accessUntil) return Promise.resolve(this.access);
  if (this.refreshing) return this.refreshing;
  this.refreshing = this._tokenCall({ grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId })
    .then(function (j) {
      if (self.get() !== c) throw httpErr(409, 'not-connected');
      self.access = j.access_token;
      self.accessUntil = Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000 - 60000;
      var changed = false;
      if (j.refresh_token && j.refresh_token !== c.refresh) { c.refresh = j.refresh_token; changed = true; }   // Spotify may rotate it
      if (j.scope && j.scope !== c.scope) { c.scope = String(j.scope); changed = true; }                       // what was granted
      if (changed) self.set(c);
      return self.access;
    })
    .then(function (t) { if (self.get() === c) self.refreshing = null; return t; }, function (e) {
      if (self.get() !== c) throw e;
      self.refreshing = null;
      // The sign-in was withdrawn (or the app deleted): forget it so the website says so.
      if (e.spotify === 'invalid_grant' || e.spotify === 'invalid_client') {
        c.refresh = null;
        self.set(c);
        self.event('spotify-signed-out', { why: e.spotify });
      }
      throw e;
    });
  return this.refreshing;
};

Spotify.prototype._api = function (method, path, body) {
  var self = this;
  var account = this.get();
  function once() {
    if (Date.now() < self.retryUntil) return Promise.reject(httpErr(429, 'RATE_LIMITED'));
    return self._token().then(function (tok) {
      if (self.get() !== account) throw httpErr(409, 'not-connected');
      var h = { 'Authorization': 'Bearer ' + tok };
      if (body != null) h['Content-Type'] = 'application/json';
      return self._req('api.spotify.com', method, '/v1' + path, h, body == null ? (method === 'GET' ? null : '') : JSON.stringify(body));
    }).then(function (r) {
      if (self.get() !== account) throw httpErr(409, 'not-connected');
      if (r.status === 429) {
        self.retryUntil = Date.now() + Math.max(1, Number(r.retryAfter) || 30) * 1000;
        throw httpErr(429, 'RATE_LIMITED');
      }
      return r;
    });
  }
  return once().then(function (r) {
    if (r.status === 401) { self.access = null; return once(); }   // token expired early
    return r;
  });
};

Spotify.prototype._resetPlayback = function () {
  this.access = null;
  this.accessUntil = 0;
  this.refreshing = null;
  this.cache = null;
  this.cacheAt = 0;
  this.inflight = null;
  this.lastError = null;
  this.retryUntil = 0;
};

// ---------- setup (website) ----------
Spotify.prototype.view = function () {
  var c = this.get() || {};
  return {
    clientId: c.clientId || '', connected: !!(c.clientId && c.refresh), user: c.user || '',
    canStream: this.canStream(),
    redirectUri: REDIRECT, signingIn: !!(this.pending && Date.now() - this.pending.at < PENDING_MS),
    lastError: this.lastError
  };
};

// Saves the Client ID and returns Spotify's sign-in address for the phone to open.
Spotify.prototype.start = function (body) {
  var id = String((body && body.clientId) || '').trim();
  var old = this.get() || {};
  if (!id) id = old.clientId || '';
  if (!/^[0-9a-f]{32}$/i.test(id)) return Promise.reject(httpErr(400, 'That doesn’t look like a Spotify Client ID (32 letters and numbers).'));
  if (id !== old.clientId) {
    this._resetPlayback();
    this.set({ clientId: id, refresh: null, user: '' });
  }
  var verifier = b64url(crypto.randomBytes(48));
  var state = b64url(crypto.randomBytes(12));
  this.pending = { verifier: verifier, state: state, at: Date.now(), clientId: id };
  var url = 'https://accounts.spotify.com/authorize?' + qs.stringify({
    response_type: 'code', client_id: id, scope: SCOPES, redirect_uri: REDIRECT, state: state,
    code_challenge_method: 'S256', code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest())
  });
  return Promise.resolve({ authorizeUrl: url, redirectUri: REDIRECT });
};

// Finishes sign-in from the callback address copied from the phone.
Spotify.prototype.finish = function (body) {
  var self = this;
  var p = this.pending;
  if (!p || Date.now() - p.at > PENDING_MS) return Promise.reject(httpErr(409, 'Start again: press “Connect Spotify” first.'));
  if (p.finishing) return Promise.reject(httpErr(409, 'Spotify sign-in is already being checked.'));
  var raw = String((body && body.url) || '').trim();
  if (raw.indexOf(REDIRECT + '?') !== 0) return Promise.reject(httpErr(400, 'Paste the whole Spotify callback address, starting with ' + REDIRECT + '.'));
  var q = qs.parse(raw.slice(REDIRECT.length + 1).split('#')[0]);
  if (q.state !== p.state) return Promise.reject(httpErr(400, 'That address belongs to a different sign-in. Open the latest Spotify sign-in link.'));
  if (q.error) return Promise.reject(httpErr(400, q.error === 'access_denied' ? 'Spotify says the request was cancelled.' : 'Spotify said: ' + q.error));
  var code = String(q.code || '');
  if (!/^[A-Za-z0-9_\-.~]{20,}$/.test(code)) return Promise.reject(httpErr(400, 'Paste the whole address from the page Spotify opened (it starts with http://127.0.0.1).'));
  p.finishing = true;
  return this._tokenCall({ grant_type: 'authorization_code', code: code, redirect_uri: REDIRECT, client_id: p.clientId, code_verifier: p.verifier })
    .then(function (j) {
      if (self.pending !== p) throw httpErr(409, 'This sign-in was replaced. Use the latest Spotify sign-in link.');
      if (!j.refresh_token) throw httpErr(502, 'Spotify did not return permission to stay signed in. Start again.');
      self.pending = null;
      self._resetPlayback();
      self.access = j.access_token;
      self.accessUntil = Date.now() + Math.max(60, Number(j.expires_in) || 3600) * 1000 - 60000;
      var c = { clientId: p.clientId, refresh: j.refresh_token, user: '', scope: String(j.scope || '') };
      self.set(c);
      return self._api('GET', '/me').then(function (r) {
        if (self.get() === c && r.status === 200 && r.json) { c.user = String(r.json.display_name || r.json.id || '').slice(0, 60); self.set(c); }
      }, function () { /* name is optional */ }).then(function () {
        if (self.get() !== c) throw httpErr(409, 'This sign-in was replaced.');
        self.event('spotify-connected', {});
        return self.view();
      });
    }).catch(function (e) {
      p.finishing = false;
      throw e;
    });
};

Spotify.prototype.forget = function () {
  var c = this.get() || {};
  this.set(c.clientId ? { clientId: c.clientId, refresh: null, user: '' } : null);
  this._resetPlayback();
  this.pending = null;
};

// ---------- the TV app ----------
function summary(j) {
  if (!j || !j.item) return { connected: true, active: false };
  var it = j.item;
  var imgs = (it.album && it.album.images) || (it.images) || [];
  // Smallest picture at least 300 px wide (Spotify lists them largest first).
  var art = '';
  for (var i = 0; i < imgs.length; i++) if (imgs[i] && imgs[i].url && (!art || (imgs[i].width || 0) >= 300)) art = imgs[i].url;
  return {
    connected: true, active: true, playing: !!j.is_playing,
    title: String(it.name || '').slice(0, 200),
    artists: (it.artists || (it.show ? [{ name: it.show.name }] : [])).map(function (a) { return a.name; }).join(', ').slice(0, 200),
    album: String((it.album && it.album.name) || '').slice(0, 200),
    art: /^https:\/\/[a-z0-9.-]+\.(scdn\.co|spotifycdn\.com)\//i.test(art) ? art : '',
    progressMs: Number(j.progress_ms) || 0, durationMs: Number(it.duration_ms) || 0,
    device: j.device ? { name: String(j.device.name || '').slice(0, 60), type: String(j.device.type || ''), volume: j.device.volume_percent } : null,
    at: Date.now()
  };
}

Spotify.prototype.now = function () {
  var self = this;
  var c = this.get();
  if (!c || !c.refresh) return Promise.resolve({ connected: false });
  if (this.cache && Date.now() - this.cacheAt < CACHE_MS) return Promise.resolve(this.cache);
  if (this.inflight) return this.inflight;
  this.stats.polls++;
  this.inflight = this._api('GET', '/me/player?additional_types=episode').then(function (r) {
    if (r.status === 204 || r.status === 202) return { connected: true, active: false };
    if (r.status === 200) return summary(r.json);
    if (r.status === 403) throw new Error('PREMIUM_REQUIRED_OR_NOT_ALLOWED');
    throw new Error('Spotify answered HTTP ' + r.status);
  }).then(function (s) {
    if (self.get() !== c) return { connected: false };
    self.inflight = null;
    self.cache = s;
    self.cacheAt = Date.now();
    self.lastError = null;
    return s;
  }, function (e) {
    if (self.get() !== c) return { connected: false };
    self.inflight = null;
    self.stats.fails++;
    self.lastError = e.message;
    // Keep showing the last answer for a little while rather than flickering away.
    if (c.refresh && self.cache && Date.now() - self.cacheAt < 30000) return self.cache;
    return { connected: !!(self.get() || {}).refresh, active: false, error: e.message };
  });
  return this.inflight;
};

var COMMANDS = {
  play: ['PUT', '/me/player/play'],
  pause: ['PUT', '/me/player/pause'],
  next: ['POST', '/me/player/next'],
  previous: ['POST', '/me/player/previous']
};

Spotify.prototype.command = function (cmd) {
  var self = this;
  if (cmd === 'toggle') {
    return this.now().then(function (s) {
      if (!s.connected || s.error) throw httpErr(409, s.error || 'not-connected');
      return self.command(s.playing ? 'pause' : 'play');
    });
  }
  var c = COMMANDS[cmd];
  if (!c) return Promise.reject(httpErr(400, 'unknown command'));
  this.stats.commands++;
  return this._api(c[0], c[1]).then(function (r) {
    self.cache = null;                       // the next "now playing" asks Spotify again
    if (r.status >= 200 && r.status < 300) return { ok: true, cmd: cmd };
    var msg = (r.json && r.json.error && (r.json.error.reason || r.json.error.message)) || ('HTTP ' + r.status);
    if (r.status === 404) msg = 'NO_ACTIVE_DEVICE';
    if (r.status === 403) msg = 'PREMIUM_REQUIRED_OR_NOT_ALLOWED';
    throw httpErr(r.status === 404 ? 409 : 502, msg);
  });
};

// ---------- Glass Home's own player (Web Playback SDK in the TV app) ----------
// The SDK runs in the TV app and needs an access token with the "streaming" permission. The app
// asks this service (local key, loopback only) and never sees the refresh token.
Spotify.prototype.canStream = function () {
  var c = this.get() || {};
  return !!(c.refresh && /(^|\s)streaming(\s|$)/.test(c.scope || ''));
};

Spotify.prototype.playerToken = function () {
  var self = this;
  if (!this.canStream()) return Promise.reject(httpErr(409, (this.get() || {}).refresh ? 'needs-streaming-permission' : 'not-connected'));
  return this._token().then(function (t) { return { token: t, until: self.accessUntil }; });
};

// The account's Spotify Connect devices (phone, computer, speakers, Glass Home's own player).
Spotify.prototype.devices = function () {
  return this._api('GET', '/me/player/devices').then(function (r) {
    if (r.status !== 200 || !r.json) throw httpErr(502, 'Spotify answered HTTP ' + r.status);
    return { devices: (r.json.devices || []).filter(function (d) { return d && d.id && !d.is_restricted; }).slice(0, 12).map(function (d) {
      return { id: String(d.id), name: String(d.name || 'Device').slice(0, 60), type: String(d.type || ''), active: !!d.is_active };
    }) };
  });
};

// Moves playback to a device (e.g. Glass Home's own player) and, if asked, starts it.
Spotify.prototype.transfer = function (deviceId, play) {
  var self = this;
  if (!/^[0-9A-Za-z_-]{16,80}$/.test(String(deviceId || ''))) return Promise.reject(httpErr(400, 'bad device'));
  return this._api('PUT', '/me/player', { device_ids: [deviceId], play: !!play }).then(function (r) {
    self.cache = null;
    if (r.status >= 200 && r.status < 300) return { ok: true };
    throw httpErr(r.status === 404 ? 409 : 502, (r.json && r.json.error && (r.json.error.reason || r.json.error.message)) || ('HTTP ' + r.status));
  });
};

Spotify.prototype.diag = function () {
  var v = this.view();
  v.stats = this.stats;
  v.cacheAge = this.cacheAt ? Date.now() - this.cacheAt : null;
  v.now = this.cache ? { active: this.cache.active, playing: this.cache.playing, device: this.cache.device } : null;
  return v;
};

module.exports = { Spotify: Spotify, REDIRECT: REDIRECT };
