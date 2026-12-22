/*
 * Glass Home - camera settings, as a panel on the right like the TV's own settings.
 * Opened with OK on the Cameras tile. Up/Down move between rows, Left/Right change a value,
 * OK ticks a camera or runs an action, Back closes. Every change applies at once (cams.js).
 *
 *   Cameras         On / Off
 *   [x] Front Door  (one row per camera: shown or left out)
 *   Layout          Grid / Vertical row / One camera
 *   Size            Extra small .. Extra large
 *   Sound           Off / a camera's name
 *   Move cameras    (arrows move them; OK when done - then back here)
 *   Done
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var stage = document.getElementById('stage');
  if (!stage) return;

  var LAYOUTS = ['grid', 'column', 'single'];
  var LAYOUT_NAMES = { grid: 'Grid', column: 'Vertical row', single: 'One camera' };

  var panel = document.createElement('div');
  panel.id = 'campanel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Camera settings');
  stage.appendChild(panel);

  var open = false;
  var rows = [];
  var focus = 0;
  var onMove = null;              // home.js: start moving the cameras (then reopens this panel)

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function C() { return GH.cams; }

  // The rows, rebuilt from the cameras' current state each time something changes.
  function makeRows() {
    var i = C().info();
    var out = [];
    out.push({ kind: 'choice', label: 'Cameras', value: i.on ? 'On' : 'Off',
      left: function () { C().set(!C().isOn()); }, right: function () { C().set(!C().isOn()); }, ok: function () { C().set(!C().isOn()); } });
    if (i.cameras.length) out.push({ kind: 'head', label: 'Show' });
    i.cameras.forEach(function (c) {
      out.push({ kind: 'check', label: c.name, checked: c.shown, note: c.online ? '' : 'offline',
        ok: function () {
          if (!C().setShown(c.n, !c.shown) && GH.toast) GH.toast('At least one camera stays on', 1800);
        } });
    });
    out.push({ kind: 'head', label: 'Picture' });
    out.push({ kind: 'choice', label: 'Layout', value: LAYOUT_NAMES[i.layout],
      left: function () { C().setLayout(LAYOUTS[(LAYOUTS.indexOf(i.layout) + 2) % 3]); },
      right: function () { C().setLayout(LAYOUTS[(LAYOUTS.indexOf(i.layout) + 1) % 3]); } });
    out.push({ kind: 'choice', label: 'Size', value: i.sizeName,
      left: function () { C().stepSize(-1); }, right: function () { C().stepSize(1); } });
    // Sound: Off, then each shown camera that's online.
    var opts = [-1].concat(i.cameras.filter(function (c) { return c.shown && c.online; }).map(function (c) { return c.n; }));
    var cur = i.sound ? i.soundFrom : -1;
    var at = Math.max(0, opts.indexOf(cur));
    function nameFor(n) {
      if (n < 0) return 'Off';
      var c = i.cameras.filter(function (x) { return x.n === n; })[0];
      return c ? c.name : 'On';
    }
    out.push({ kind: 'choice', label: 'Sound', value: nameFor(opts[at]),
      left: function () { C().setSoundFrom(opts[(at + opts.length - 1) % opts.length]); },
      right: function () { C().setSoundFrom(opts[(at + 1) % opts.length]); } });
    out.push({ kind: 'action', label: 'Move cameras', note: 'arrows, then OK',
      ok: function () { close(); if (onMove) onMove(); } });
    out.push({ kind: 'action', label: 'Done', ok: function () { close(); } });
    return out;
  }

  function render() {
    rows = makeRows();
    if (focus >= rows.length) focus = rows.length - 1;
    while (rows[focus] && rows[focus].kind === 'head') focus++;
    panel.textContent = '';
    panel.appendChild(el('div', 'cp-title', 'Cameras'));
    var list = el('div', 'cp-rows');
    rows.forEach(function (r, i) {
      if (r.kind === 'head') { list.appendChild(el('div', 'cp-head', r.label)); return; }
      var row = el('div', 'cp-row cp-' + r.kind + (i === focus ? ' focused' : ''));
      if (r.kind === 'check') row.appendChild(el('span', 'cp-box' + (r.checked ? ' on' : ''), r.checked ? '✓' : ''));
      row.appendChild(el('span', 'cp-label', r.label));
      if (r.kind === 'choice') {
        var v = el('span', 'cp-value');
        v.appendChild(el('span', 'cp-arrow', '‹'));
        v.appendChild(el('span', 'cp-val', r.value));
        v.appendChild(el('span', 'cp-arrow', '›'));
        row.appendChild(v);
      } else if (r.note) {
        row.appendChild(el('span', 'cp-note', r.note));
      }
      list.appendChild(row);
    });
    panel.appendChild(list);
    panel.appendChild(el('div', 'cp-help', '↑↓ choose · ←→ change · OK select · Back close'));
  }

  function step(d) {
    var i = focus;
    do { i += d; } while (rows[i] && rows[i].kind === 'head');
    if (i >= 0 && i < rows.length) { focus = i; render(); }
  }

  function close() {
    if (!open) return;
    open = false;
    panel.classList.remove('open');
    if (api.onClose) api.onClose();
  }

  var api = {
    isOpen: function () { return open; },
    // moveHandler: called by "Move cameras" (home.js puts the remote into move mode).
    open: function (moveHandler) {
      if (!C()) return false;
      onMove = moveHandler || null;
      open = true;
      focus = 0;
      render();
      panel.classList.add('open');
      return true;
    },
    close: close,
    onClose: null,
    // Remote keys while open. Returns nothing; home.js checks isOpen() afterwards.
    key: function (k, repeat) {
      var r = rows[focus];
      if (k === 'up') step(-1);
      else if (k === 'down') step(1);
      else if ((k === 'left' || k === 'right') && r && r[k]) { r[k](); render(); }
      else if (k === 'ok' && !repeat && r) {
        if (r.ok) r.ok();
        else if (r.right) r.right();
        if (open) render();
      }
    }
  };
  GH.camPanel = api;
}());
