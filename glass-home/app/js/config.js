/*
 * Glass Home - settings.
 *
 * Preview mode (a desktop browser, or ?preview=1 on the TV) uses a mock app
 * list and talks to the dev runner (node dev/run.js) instead of the TV service.
 *
 * Dock apps: each is resolved at start-up, first by the Tizen app IDs listed
 * (fast and exact), then by a case-insensitive name match over all installed
 * apps. Names are compared lower-case with "+" read as " plus" and other
 * punctuation removed, so "Disney+" is "disney plus". If the wrong app is
 * picked on the TV, put its exact Tizen app ID first in `ids`.
 */
(function () {
  'use strict';
  var q = {};
  String(location.search || '').replace(/^\?/, '').split('&').forEach(function (kv) {
    if (!kv) return;
    var i = kv.indexOf('=');
    try {
      q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '1' : decodeURIComponent(kv.slice(i + 1));
    } catch (e) { /* ignore malformed */ }
  });
  var preview = typeof window.tizen === 'undefined' || q.preview === '1';

  window.GH = window.GH || {};
  window.GH.query = q;
  window.GH.config = {
    preview: preview,
    // Step aside when the TV woke into a streaming app (reported by the frame) and the
    // SmartThings rule opened Glass Home over it. false turns the feature off.
    stepAside: true,
    // The photo/shortcut service in this package (app id <packageId>.Photos).
    serviceName: 'Photos',
    serviceBase: q.api || (preview ? 'http://127.0.0.1:18090' : 'http://127.0.0.1:8090'),
    // false: no photo website, so no + tile, shortcuts or uploaded photos; only
    // the bundled photos and the dock apps. For TVs that can't run the service
    // (2018 models have Node 4); also remove <tizen:service> and the
    // web.service feature from config.xml.
    photoService: true,

    // true on older TVs where apps won't start from the dock (on a 2018 TV
    // Netflix stayed black and Prime Video crashed): apps with a `storeId` are
    // opened through Samsung's own launcher (the TV's local API on port 8001,
    // as Smart Hub and phone remotes use), and the photos are hidden while an
    // app starts to free graphics memory. Falls back to the normal launch if
    // the launcher refuses. Off by default: not needed or tested on newer TVs.
    // On for this 2020 TU8000 (Tizen 5.5): a Q77T on the same Tizen needed a
    // fix before YouTube, Netflix and Prime Video would open from the dock.
    smartHubLaunch: true,

    // 'auto': disable heavy CSS backdrop-filter blur when Tizen 5.5 software-decoded
    // cameras are enabled or frameProbe detects slow frames (frees GPU/RAM for Spotify).
    // Can also be toggled on the TV under + (Visual effects).
    performanceLite: 'auto',
    // true: automatically add other installed/sideloaded user apps (e.g. Jellyfin,
    // TizenTube, Moonlight) not listed in `apps` below; hide any unwanted ones via menu.
    autoDiscoverApps: true,
    // Keep these TV apps out of the Glass Home dock, including automatic discovery.
    excludedAppIds: ['3KA0pm7a7V.TubiTV', 'com.samsung.tv.gallery', 'AQKO41xyKP.AmazonAlexa',
      'MART4YixmO.emanual', 'eYuOiOLYQX.KayoSports', '73iTZRTc34.Stan'],

    // While the photo frame sends slide changes the TV follows those instead.
    photoIntervalMs: 10000,
    // false: the 12 bundled photos only show when there are no photos of your own.
    builtInPhotos: false,
    fadeMs: 1600,
    kenBurnsScale: 1.06,
    clockEveryMs: 15000,
    pollEveryMs: 20000,
    longPressMs: 700,
    // Date and time format, e.g. 'en-AU', 'en-GB', 'en-US'. Empty: the TV's own.
    locale: 'en-AU',

    // How YouTube shortcuts are handed to the YouTube app. 'uri' sends
    // https://www.youtube.com/watch?v=...; 'payload' is Samsung's Smart Hub
    // deep-link form; 'both' sends both. Switchable on the TV under + (bottom
    // row). Tested on a 2023 Samsung on Tizen 8: 'payload' only worked while
    // YouTube was already running (from a fresh start YouTube showed "Who's
    // watching?" and dropped the video); 'uri' worked in both cases.
    youtubeMode: 'uri',

    // Weather under the clock (js/weather.js), from Open-Meteo (free, no key).
    // Off until you set your location. Find coordinates with
    // https://geocoding-api.open-meteo.com/v1/search?name=YOUR+TOWN
    weather: {
      enabled: true,
      place: 'South Grafton',    // label under the forecast, e.g. 'Springfield'
      latitude: -29.7076,        // South Grafton, NSW (Open-Meteo geocoding)
      longitude: 152.9263,
      // Optional future moves: from that date (TV's local date, YYYY-MM-DD) the forecast uses that place.
      moves: [],
      timezone: 'Australia/Sydney',
      temperatureUnit: 'celsius',   // or 'fahrenheit'
      refreshMs: 20 * 60 * 1000
    },

    // Screensaver (js/ambient.js): only the photos after this long idle.
    // keepClock: the time, date and today's weather stay (smaller) over the
    // photos; the dock, logo and 7-day forecast still fade out.
    ambient: { enabled: true, afterMs: 3 * 60 * 1000, keepClock: true },

    // Bin night reminder under the forecast. Collection is `day` (0=Sun..6=Sat),
    // so it shows from `from` on the day before until `until` on collection
    // morning. The bins alternate weekly; `anchor` is a collection day (a `day`)
    // whose bin is the first in `cycle`.
    bins: {
      enabled: true,
      day: 1,                        // collection weekday: Monday
      anchor: '2026-12-21',          // Monday 21 Dec 2026: red bin
      cycle: [
        { name: 'Red bin', what: 'rubbish', color: '#E5484D' },
        { name: 'Yellow bin', what: 'recycling', color: '#F5C400' }
      ],
      from: '06:00',                 // Sunday (the day before)
      until: '08:00'                 // Monday morning
    },

    // Rain heads-up under the forecast: shown between `from` and `to` when the
    // chance of rain reaches `chance` % within the next `hoursAhead` hours.
    rain: { enabled: true, chance: 60, hoursAhead: 3, from: '06:00', to: '21:00' },

    // Birthdays (MM-DD): a note the day before ("Ivy's birthday tomorrow")
    // and on the day ("Happy birthday, Ivy!").
    birthdays: [
      { name: 'Ivy', date: '01-12' },
      { name: 'Mum', date: '02-10' },
      { name: 'Zak', date: '05-18' },
      { name: 'Cleo', date: '06-01' }
    ],

    // Reolink cameras in a picture-in-picture over the photos (a Cameras tile on the dock;
    // hold OK on it for layout, next camera, size and move). The hub address and login are
    // entered on the phone page (Settings → Cameras) and stay in the TV's service.
    // layout: 'grid' (all cameras, up to 4) or 'single'; size: 's', 'm' or 'l'.
    // startOn: show them when Glass Home starts, until the user hides them.
    // live: play the hub's live video (with sound on request); snapshots are the fallback.
    // singleQuality / gridQuality: the hub's stream for one big camera / several small ones
    // ('sub' about 640x360, 'ext' about 1280x720; 'main' is often H.265, which the TV can't play here).
    // Snapshots come as fast as the hub answers (one request per camera at a time); the
    // intervals are only a floor (indoor cameras answer in about 0.5 s, battery ones 2-3 s).
    cameras: { enabled: true, layout: 'grid', size: 'm', startOn: true, singleIntervalMs: 200, gridIntervalMs: 250,
      live: true, singleQuality: 'ext', gridQuality: 'sub',
      // Names for cameras the hub reports without one (it gives none while a camera is offline).
      names: { 0: 'Front Door' },
      // soft: every camera live, decoded in software (the TV plays only one real video at a time);
      // softMaxFps caps how often each one is redrawn, to keep the rest of the screen smooth.
      soft: true, softMaxFps: 12 },

    // Spotify now-playing card (bottom right). Sign in once from the Glass Home website →
    // Settings → Spotify. pausedHideMs: how long a paused track stays on screen.
    // player: Glass Home's own Spotify player (Web Playback SDK) - "This TV (Glass Home)" in the
    // card's device list. It stalled ("Playback error") while all cameras were decoding in software,
    // so while it plays the cameras show fast stills instead (cams.js setQuiet), live again after.
    // "This TV (Spotify app)" opens the native app; the device list offers explicit transfers.
    spotify: { enabled: true, startOn: true, pausedHideMs: 10 * 60 * 1000, player: true, tvAppId: 'rJeHak5zRg.Spotify' },

    // Weather warnings for the Grafton area (Bureau of Meteorology), under the
    // forecast. The TV's service reads BOM's public NSW warnings feed.
    warnings: { enabled: true, refreshMs: 5 * 60 * 1000 },

    // The photo frame's date for each synced photo, in a small pill in the
    // bottom-left corner like Frameo's slideshow caption. `locale` and
    // `format` (Intl.DateTimeFormat options) default to Frameo's own style on
    // this frame ("July 1, 2024"); use 'en-AU' for "1 July 2024".
    photoDate: { enabled: true, locale: 'en-US', format: { month: 'long', day: 'numeric', year: 'numeric' } },

    // Evening dimming of the photos, by the TV's clock (24-hour).
    night: { enabled: true, from: '20:00', to: '06:00' },

    // The dock's apps, in order. Each is found at start-up by the Tizen app IDs
    // listed (list yours with `sdb shell 0 vd_applist` in Developer Mode), then
    // by name. Remove entries you don't have; add others the same way. The
    // RN1MCdNq8t / evKhCgZelL IDs are Netflix and Prime Video on 2017-2018 TVs.
    // `storeId`: the Samsung store ID (`app_id` in vd_applist), used only with
    // smartHubLaunch.
    // Smart Hub's app artwork is preferred, followed by the app's package icon.
    apps: [
      { key: 'youtube', label: 'YouTube', storeId: '111299001912', ids: ['9Ur5IzDKqV.TizenYouTube', 'com.samsung.tv.cobalt-yt'],
        names: ['^youtube$'], icon: 'img/tiles/youtube-native.png' },
      { key: 'netflix', label: 'Netflix', storeId: '3201907018807', ids: ['org.tizen.netflix-app', 'RN1MCdNq8t.Netflix'],
        names: ['^netflix$', '\\bnetflix\\b'] },
      { key: 'prime', label: 'Prime Video', storeId: '3201910019365', ids: ['org.tizen.primevideo', 'org.tizen.ignition', 'evKhCgZelL.AmazonIgnitionLauncher2'],
        names: ['^prime video$', '^amazon prime video$', '\\bprime video\\b'], icon: 'img/tiles/prime-native.png' },
      { key: 'disney', label: 'Disney+', storeId: '3201901017640', ids: ['MCmYXNxgcu.DisneyPlus'],
        names: ['^disney plus$', '\\bdisney plus\\b', '^disney$'] },
      { key: 'binge', label: 'Binge', storeId: '3202010022098', ids: ['as6cYRgkPy.Binge'], names: ['^binge$'] },
      { key: 'foxtel', label: 'Foxtel', storeId: '3201910019449', ids: ['AtbFvatetY.FoxtelTizenApp'], names: ['^foxtel'] },
      { key: 'paramount', label: 'Paramount+', storeId: '3202110025305', ids: ['rJyOSqC6Up.PPlusIntl'], names: ['^paramount plus$'] },
      { key: 'appletv', label: 'Apple TV', storeId: '3201807016597', ids: ['com.samsung.tv.aria-video'], names: ['^apple tv'] },
      { key: 'iview', label: 'ABC iview', storeId: '3201812017479', ids: ['mWK87Xghap.ABCiview'], names: ['\\biview\\b'] },
      { key: 'sbs', label: 'SBS On Demand', ids: [], names: ['^sbs on demand$', '^sbs\\b'] },
      { key: '7plus', label: '7plus', storeId: '3201803015934', ids: ['icp4AvUPiA.7plus'], names: ['^7 ?plus$'] },
      { key: '9now', label: '9Now', storeId: '3201607010031', ids: ['Ne2ZsPWdKl.9NOW'], names: ['^9 ?now$'] },
      { key: '10play', label: '10', storeId: '3201704012147', ids: ['KaLitts8bq.tenplaySamsungTizen'], names: ['^10 ?play$', '^10$'] },
      { key: 'spotify', label: 'Spotify', storeId: '3201606009684', ids: ['rJeHak5zRg.Spotify'], names: ['^spotify'] },
      { key: 'xbox', label: 'Xbox Cloud Gaming', storeId: '3202203026799', ids: ['GHI3a0zMSx.XboxGamePass'],
        names: ['^xbox'], icon: 'img/tiles/xbox-native.png' },
      { key: 'tvplus', label: 'Samsung TV Plus', ids: ['com.samsung.tv.tvPlusDeeplinker', 'com.samsung.tv.tvplus'],
        names: ['^samsung tv plus$', '^tv plus$', 'samsung tv plus'], icon: 'img/tiles/tvplus-native.jpg' },
      { key: 'browser', label: 'Internet', storeId: '3201907018784', ids: ['org.tizen.browser'],
        names: ['^internet$', '^browser$'] },
      { key: 'remote-access', label: 'Remote Access', ids: ['org.tizen.remotepc'],
        names: ['^remote access$', '^remote pc launcher$'], icon: 'img/tiles/remote-pc.svg' }
    ],

    // true: the inputs below come before the apps on the dock.
    inputsFirst: true,

    // HDMI inputs on the dock, after the apps. `hdmi` is the port number; OK
    // switches the TV to it and opens Samsung's TV viewer full screen.
    // `icon`: optional, a path under app/; without it the tile shows `label`.
    // `alwaysShow`: keep the input in the dock when the device is asleep.
    // e.g. { hdmi: 1, label: 'Games console', icon: 'img/inputs/console.png' }
    // { tv: true, label: 'Live TV' } is the antenna: OK switches the TV to its
    // tuner and opens the TV viewer.
    inputs: [
      { tv: true, label: 'Live TV', icon: 'img/tiles/livetv.svg' },
      { hdmi: 1, label: 'Xbox Series X|S', icon: 'img/tiles/xbox.svg', alwaysShow: true },
      { av: true, label: 'AV', icon: 'img/tiles/av.svg' },
      { hdmi: 2, label: 'HDMI 2' },
      { hdmi: 3, label: 'HDMI 3' }
    ]
  };
}());
