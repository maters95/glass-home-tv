/*
 * Glass Home - notes under the forecast, in this order: weather warnings for
 * the area, a rain heads-up, the bin night reminder, birthdays. All stay on
 * screen when the dock hides.
 *
 * Warnings come from the app's own service (/local/warnings), which reads the
 * Bureau of Meteorology's public NSW warnings feed and keeps only the ones for
 * the Grafton area. The bin reminder is worked out here from config.bins.
 * Nothing is inserted as HTML except the icons drawn in this file.
 *
 * Preview (desktop browser): ?notes=mock shows a sample warning and a bin.
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var cfg = GH.config || {};
  var D = GH.data;
  var root = document.getElementById('notes');
  if (!root) return;
  var mock = !!(cfg.preview && GH.query && GH.query.notes === 'mock');
  var bins = cfg.bins || {};
  var wcfg = cfg.warnings || {};
  var WARN_STALE = 3 * 3600 * 1000;    // older than this: hide rather than mislead
  var warnings = [];
  var warnAt = 0;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---------- bins ----------
  function minutes(hhmm, dflt) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
    return m ? +m[1] * 60 + +m[2] : dflt;
  }

  function dayNumber(y, mo, d) { return Math.round(Date.UTC(y, mo, d) / 86400000); }

  // The bin to show now, or null. Shows the eve (`from`) before collection day
  // through collection morning (`until`). Collection weekday is config.bins.day
  // (0=Sun .. 6=Sat; default Monday=1); the anchor is a collection day whose bin
  // is cycle[0].
  function binNow(now) {
    if (bins.enabled === false || !bins.cycle || !bins.cycle.length) return null;
    var a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bins.anchor || '');
    if (!a) return null;
    var collDow = (bins.day == null) ? 1 : ((+bins.day % 7) + 7) % 7;   // collection weekday, default Mon
    var eveDow = (collDow + 6) % 7;                                     // the day before collection
    var mins = now.getHours() * 60 + now.getMinutes();
    var dow = now.getDay();
    var today = dayNumber(now.getFullYear(), now.getMonth(), now.getDate());
    var collDay;
    if (dow === eveDow && mins >= minutes(bins.from, 360)) collDay = today + 1;    // eve, after `from`
    else if (dow === collDow && mins < minutes(bins.until, 480)) collDay = today;  // collection morning
    else return null;
    var weeks = Math.round((collDay - dayNumber(+a[1], +a[2] - 1, +a[3])) / 7);
    var n = bins.cycle.length;
    var b = bins.cycle[((weeks % n) + n) % n];
    return { bin: b, today: dow === collDow };
  }

  function binIcon(color) {
    return '<svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">' +
      '<rect x="6" y="5" width="20" height="5" rx="1.5" fill="' + color + '"/>' +
      '<path d="M8 11h16l-1.6 16.2a2 2 0 0 1-2 1.8h-8.8a2 2 0 0 1-2-1.8z" fill="#5f6368"/>' +
      '<circle cx="11" cy="29" r="1.6" fill="#2b2b2b"/><circle cx="21" cy="29" r="1.6" fill="#2b2b2b"/></svg>';
  }

  // ---------- rain heads-up (from weather.js's hourly forecast) ----------
  var rcfg = cfg.rain || {};
  function hourKey(dt) {
    return dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2) +
      'T' + ('0' + dt.getHours()).slice(-2) + ':00';
  }
  function hourText(h) {
    return ((h + 11) % 12 + 1) + (h < 12 ? ' am' : ' pm');
  }

  // { now: bool, hour, pct } for the first hour within reach that crosses the chance, or null.
  function rainSoon(now, rec) {
    if (rcfg.enabled === false || !rec || !rec.data || !rec.data.hourly) return null;
    if (Date.now() - rec.at > 2 * 3600 * 1000) return null;            // too old to warn from
    var mins = now.getHours() * 60 + now.getMinutes();
    if (mins < minutes(rcfg.from, 360) || mins >= minutes(rcfg.to, 1260)) return null;
    var h = rec.data.hourly;
    var times = h.time || [];
    var pct = h.precipitation_probability || [];
    var i0 = times.indexOf(hourKey(now));
    if (i0 < 0) return null;
    var need = rcfg.chance || 60;
    var ahead = rcfg.hoursAhead || 3;
    for (var i = i0; i < times.length && i <= i0 + ahead; i++) {
      if (typeof pct[i] === 'number' && pct[i] >= need) {
        var hr = +String(times[i]).slice(11, 13);
        return { now: i === i0, hour: hr, pct: Math.round(pct[i]) };
      }
    }
    return null;
  }

  function rainIcon() {
    return '<svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">' +
      '<g fill="#fff"><circle cx="12" cy="15" r="6"/><circle cx="18" cy="11" r="7.5"/><circle cx="24" cy="16" r="5"/><rect x="12" y="15" width="12" height="6"/></g>' +
      '<g stroke="#68C4FF" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="24" x2="10.5" y2="29"/><line x1="18" y1="24" x2="16.5" y2="29"/><line x1="24" y1="24" x2="22.5" y2="29"/></g></svg>';
  }

  // ---------- birthdays ----------
  // [{ name, today: bool }] for birthdays today, or tomorrow (from 6 am).
  function birthdaysNow(now) {
    var list = cfg.birthdays || [];
    var out = [];
    var tmr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    list.forEach(function (b) {
      var m = /^(\d{2})-(\d{2})$/.exec(b && b.date || '');
      if (!m || !b.name) return;
      var mo = +m[1] - 1;
      var d = +m[2];
      if (now.getMonth() === mo && now.getDate() === d) out.push({ name: b.name, today: true });
      else if (tmr.getMonth() === mo && tmr.getDate() === d && now.getHours() >= 6) out.push({ name: b.name, today: false });
    });
    out.sort(function (a, b) { return (b.today ? 1 : 0) - (a.today ? 1 : 0); });
    return out;
  }

  function cakeIcon() {
    return '<svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">' +
      '<rect x="15" y="4.5" width="2" height="6" rx="1" fill="#fff"/><path d="M16 1.2c1.6 1.7 1.9 2.9 0 4.1-1.9-1.2-1.6-2.4 0-4.1z" fill="#FFC233"/>' +
      '<rect x="6" y="12" width="20" height="7" rx="2.5" fill="#FF8FB1"/>' +
      '<rect x="4" y="19" width="24" height="9" rx="2.5" fill="#F5E6D3"/>' +
      '<path d="M4 21.5c3 2 5 2 8 0s5-2 8 0 5 2 8 0" stroke="#FF8FB1" stroke-width="2" fill="none"/></svg>';
  }

  // ---------- warnings ----------
  var KIND_COLOR = { flood: '#4DA3FF', fire: '#FF7A1A', storm: '#FFC233', severe: '#FFC233', other: '#FFC233' };

  function warnIcon(kind) {
    var c = KIND_COLOR[kind] || KIND_COLOR.other;
    return '<svg viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true" focusable="false">' +
      '<path d="M16 3.5 30 28H2z" fill="' + c + '" stroke="' + c + '" stroke-width="2" stroke-linejoin="round"/>' +
      '<rect x="14.6" y="11" width="2.8" height="9.5" rx="1.4" fill="#1c1c1e"/>' +
      '<circle cx="16" cy="24.2" r="1.7" fill="#1c1c1e"/></svg>';
  }

  var timeFmt = null;
  try { timeFmt = new Intl.DateTimeFormat(cfg.locale || undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }); } catch (e) { /* plain below */ }
  function issuedText(ms) {
    if (!ms) return '';
    try { if (timeFmt) return 'Issued ' + timeFmt.format(new Date(ms)); } catch (e) { /* fall through */ }
    return '';
  }

  // ---------- render ----------
  function render() {
    root.textContent = '';
    var now = new Date();
    if (warnings.length && Date.now() - warnAt < WARN_STALE) {
      warnings.forEach(function (w) {
        var row = el('div', 'note warn warn-' + (KIND_COLOR[w.kind] ? w.kind : 'other'));
        var ic = el('div', 'note-icon');
        ic.innerHTML = warnIcon(w.kind);
        row.appendChild(ic);
        var body = el('div', 'note-body');
        body.appendChild(el('div', 'note-title', w.title));
        var sub = issuedText(w.issued);
        body.appendChild(el('div', 'note-sub', 'Bureau of Meteorology' + (sub ? '  ·  ' + sub : '')));
        row.appendChild(body);
        root.appendChild(row);
      });
    }
    var r = rainSoon(now, GH.weatherLast);
    if (r) {
      addNote('rain', rainIcon(), r.now ? 'Rain likely this hour' : 'Rain likely around ' + hourText(r.hour), r.pct + '% chance');
    }
    var b = mock ? { bin: (bins.cycle || [{ name: 'Yellow bin', what: 'recycling', color: '#F5C400' }])[0], today: false } : binNow(now);
    if (b) {
      addNote('bin', binIcon(b.bin.color || '#888'),
        b.today ? b.bin.name + ' day' : 'Bin night: ' + b.bin.name.toLowerCase() + ' out',
        b.bin.what ? (b.today ? 'Collected this morning · ' + b.bin.what : b.bin.what) : '');
    }
    var bdays = mock ? [{ name: 'Ivy', today: false }] : birthdaysNow(now);
    bdays.forEach(function (p) {
      addNote('bday', cakeIcon(), p.today ? 'Happy birthday, ' + p.name + '!' : p.name + '’s birthday tomorrow', p.today ? 'Today' : '');
    });
    root.classList.toggle('on', !!root.firstChild);
    fit();
  }

  // While the dock is showing, notes that would run behind it are hidden and
  // counted in a small "+N more" line; with the dock hidden, all show. Layout
  // offsets are used (not on-screen boxes) so the clock's scale-in/out
  // transition can't throw the sums off.
  function fit() {
    var more = root.querySelector('.note-more');
    if (more) root.removeChild(more);
    var notes = [];
    for (var i = 0; i < root.children.length; i++) { notes.push(root.children[i]); root.children[i].style.display = ''; }
    var dock = document.getElementById('dock');
    var clock = document.getElementById('clock');
    if (!notes.length || !dock || !clock || document.documentElement.classList.contains('ambient')) return;
    var limit = dock.offsetTop - 16;
    function bottom(n) { return clock.offsetTop + n.offsetTop + n.offsetHeight; }
    if (bottom(notes[notes.length - 1]) <= limit) return;
    limit -= 34;                                        // room for the "+N more" line
    var hidden = 0;
    for (var j = notes.length - 1; j >= 0 && bottom(notes[j]) > limit; j--) { notes[j].style.display = 'none'; hidden++; }
    root.appendChild(el('div', 'note-more', '+' + hidden + ' more'));
  }

  function addNote(kind, icon, title, sub) {
    var row = el('div', 'note ' + kind);
    var ic = el('div', 'note-icon');
    ic.innerHTML = icon;
    row.appendChild(ic);
    var body = el('div', 'note-body');
    body.appendChild(el('div', 'note-title', title));
    if (sub) body.appendChild(el('div', 'note-sub', sub));
    row.appendChild(body);
    root.appendChild(row);
  }

  function loadWarnings() {
    if (mock) {
      warnings = [{ title: 'Severe Thunderstorm Warning for Northern Rivers and Mid North Coast forecast districts', kind: 'storm', issued: Date.now() - 40 * 60000 }];
      warnAt = Date.now();
      render();
      return;
    }
    if (wcfg.enabled === false || !D || !D.warnings) return;
    D.warnings().then(function (r) {
      if (r && r.at) { warnings = Array.isArray(r.items) ? r.items : []; warnAt = r.at; }
      render();
    }, function () { render(); });
  }

  var warnTimer = null;
  var clockTimer = null;
  function start() {
    clearInterval(warnTimer);
    clearInterval(clockTimer);
    warnTimer = setInterval(loadWarnings, wcfg.refreshMs || 5 * 60 * 1000);
    clockTimer = setInterval(render, 60 * 1000);      // the bin note comes and goes by the clock
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearInterval(warnTimer); clearInterval(clockTimer); return; }
    render();
    loadWarnings();
    start();
  });

  document.addEventListener('gh:weather', function () { render(); });
  window.addEventListener('resize', fit);
  // Re-fit when the dock hides or comes back (ambient.js toggles html.ambient).
  if (window.MutationObserver) {
    var wasAmbient = document.documentElement.classList.contains('ambient');
    new MutationObserver(function () {
      var now = document.documentElement.classList.contains('ambient');
      if (now !== wasAmbient) { wasAmbient = now; fit(); }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }

  render();
  // The service starts with the app: give it a moment before the first ask.
  setTimeout(loadWarnings, mock ? 0 : 4000);
  start();
}());
