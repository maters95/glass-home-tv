/*
 * Glass Home - screensaver and evening dimming.
 *
 * Screensaver: after config.ambient.afterMs without a button press, the dock,
 * logo, 7-day forecast and photo credit fade out and only the photos drift
 * (html.ambient). With config.ambient.keepClock (html.keep-clock) the time,
 * date, today's weather and the photo's date stay, a little smaller; without
 * it they fade too. The first button press only brings them back;
 * it is not passed on, so waking the screen never opens an app by accident.
 * Not while the + panel or a menu is open.
 *
 * Evening dimming: between config.night.from and config.night.to (TV clock)
 * a dark layer dims the photos (html.night); the dock and text stay bright.
 *
 * Preview and tests: ?idle=<ms> shortens the screensaver delay; ?night=1 or
 * ?night=0 forces dimming on or off.
 */
(function () {
  'use strict';
  var GH = window.GH || {};
  var cfg = GH.config || {};
  var Q = GH.query || {};
  var html = document.documentElement;
  var amb = cfg.ambient || {};
  var night = cfg.night || {};
  var idleMs = /^\d+$/.test(Q.idle || '') ? +Q.idle : (amb.afterMs || 3 * 60 * 1000);
  var timer = null;
  var swallowKey = null;
  var ownsScreensaver = false;
  var wantPhotoScreensaver = false;
  var saverPending = false;
  // The clock, date and today's weather stay on screen in the screensaver.
  html.classList.toggle('keep-clock', amb.keepClock !== false && Q.keepclock !== '0');

  function isOpen(id) {
    var e = document.getElementById(id);
    return !!(e && e.classList.contains('open'));
  }

  function arm() {
    clearTimeout(timer);
    if (amb.enabled === false || document.hidden) return;
    timer = setTimeout(enter, idleMs);
  }

  function usePhotoScreensaver(on) {
    var common = window.webapis && window.webapis.appcommon;
    var states = common && common.AppCommonScreenSaverState;
    wantPhotoScreensaver = on;
    if (cfg.preview || amb.useTvScreensaver === true || !states || saverPending || on === ownsScreensaver) return;
    saverPending = true;
    function complete(error) {
      saverPending = false;
      if (!error) ownsScreensaver = on;
      if (GH.data && GH.data.event) GH.data.event('screensaver', {
        action: on ? 'disable' : 'restore', ok: !error,
        error: error ? String(error.name || error.message || error).slice(0, 100) : ''
      });
      // A wake or hide can arrive before Samsung acknowledges the disable.
      if (wantPhotoScreensaver !== on) usePhotoScreensaver(wantPhotoScreensaver);
    }
    try {
      common.setScreenSaver(on ? states.SCREEN_SAVER_OFF : states.SCREEN_SAVER_ON,
        function () { complete(null); }, function (err) { complete(err || 'rejected'); });
    } catch (e) { complete(e); }
  }

  function enter() {
    if (document.hidden) return;
    if (isOpen('panel') || isOpen('menu') || isOpen('campanel') || html.classList.contains('band')) { arm(); return; }
    html.classList.add('ambient');
    usePhotoScreensaver(true);
  }

  function wake() {
    html.classList.remove('ambient');
    usePhotoScreensaver(false);
    arm();
  }
  GH.wakeAmbient = wake;

  // Window capture runs before the home screen's own (document) key handler.
  window.addEventListener('keydown', function (e) {
    if (swallowKey !== null && e.keyCode === swallowKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (html.classList.contains('ambient')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      swallowKey = e.keyCode;
      wake();
      return;
    }
    arm();
  }, true);
  window.addEventListener('keyup', function (e) {
    if (swallowKey !== null && e.keyCode === swallowKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      swallowKey = null;
    }
  }, true);

  // ---------- evening dimming ----------
  function minutes(hhmm) {
    var p = String(hhmm || '').split(':');
    return (+p[0] || 0) * 60 + (+p[1] || 0);
  }
  function nightCheck() {
    var on;
    if (Q.night === '1') on = true;
    else if (Q.night === '0' || night.enabled === false) on = false;
    else {
      var now = new Date();
      var m = now.getHours() * 60 + now.getMinutes();
      var from = minutes(night.from || '20:00');
      var to = minutes(night.to || '06:00');
      on = from > to ? (m >= from || m < to) : (m >= from && m < to);
    }
    html.classList.toggle('night', on);
  }

  var nightTimer = null;
  window.addEventListener('pagehide', function () { usePhotoScreensaver(false); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      usePhotoScreensaver(false);
      swallowKey = null;
      clearTimeout(timer);
      clearInterval(nightTimer);
      return;
    }
    nightCheck();
    clearInterval(nightTimer);
    nightTimer = setInterval(nightCheck, 60000);
    wake();
  });

  nightCheck();
  nightTimer = setInterval(nightCheck, 60000);
  arm();
}());
