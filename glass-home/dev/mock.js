// Glass Home - preview mock of the TV's installed apps (served by dev/run.js
// at /dev/mock.js, never packaged). Icons are left out (name tiles);
// on the TV each app's own icon is used where config.js allows.
(function () {
  'use strict';
  // Plain name tiles only: no imitation logos are drawn here.
  var names = ['YouTube', 'Netflix', 'Prime Video', 'Samsung TV Plus', 'Disney+', 'Internet', 'Spotify',
    'Stan', 'Binge', 'Kayo Sports', 'ABC iview', 'SBS On Demand', '7plus', '9Now', '10 play'];
  window.GH_MOCK = {
    apps: names.map(function (n) { return { id: 'mock.' + n.replace(/[^A-Za-z]/g, ''), name: n, iconPath: null }; })
  };
}());
