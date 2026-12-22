# Glass Home

A minimal, Apple TV-style home screen for Samsung Tizen TVs, plus a small
password-protected website, served by the TV itself, for adding photos and
shortcuts from your phone.

![Glass Home on the TV](docs/screenshots/home.png)

- Full-screen photos that crossfade every 45 seconds with a slow drift: 12
  bundled CC0 nature photos mixed with your own, shuffled once a day.
- A frosted-glass dock of your apps, then your website and YouTube shortcuts,
  then **+**.
- Clock and date, and optionally the weather (now plus 7 days, from
  [Open-Meteo](https://open-meteo.com/), no account or key).
- A screensaver (only the photos after 3 minutes idle; the first button press
  just wakes the screen) and dimmed photos in the evening.
- **+** shows the address and password of the TV's photo website. Open it on
  your phone to upload photos (resized on the phone, so iPhone HEIC works) and
  add YouTube or website shortcuts.
- Plain HTML, CSS and JavaScript. No frameworks, no tracking, no ads.

![The + panel (desktop preview; on the TV it shows the TV's own address)](docs/screenshots/add-panel.png)

Photos of it on the tested TV, and of the Samsung settings from the guide, are
in [docs/screenshots/on-tv](docs/screenshots/on-tv/).

## Read this first

- **The physical Home button opens Samsung Smart Hub on this setup.** Pin Glass Home first on the Home row for remote access. Samsung's ability to reopen a sideloaded app at power-on varies with model and firmware. The TU8000 setup below includes a way to open Glass Home deliberately from Windows.
- **You install it yourself** in the TV's Developer Mode, signed with a free
  Samsung developer certificate made for your TV. That needs a computer, about
  an hour the first time, and a free Samsung account. There is no ready-made
  download: a signed package only installs on the TV it was made for.
- **Reported working on Samsung TVs from 2018 to 2025** (Tizen 4 to 10): see
  [Tested TVs](#tested-tvs). Reports welcome. On 2018 TVs (Tizen 4) set
  `photoService: false` and `smartHubLaunch: true` (see Settings).
- **A big OS upgrade can delete it.** Samsung's Tizen OS upgrades (for example
  to Tizen 9 / One UI Tizen) have removed sideloaded apps on other TVs. You can
  reinstall it the same way.
- **The photo website is plain HTTP** on your home network. It only answers
  devices on your local network and needs the password, but anyone on the same
  Wi-Fi who intercepts traffic could see the password and photos in transit.

## Install

### Startup on the TU8000

Use **Settings → General → Smart Features → Autorun Last App** with **Autorun Smart Hub** off. Test whether Samsung resumes Glass Home when it was the last app used. Reports from other 2020 sets vary. Frame Sync can refresh the photo in the background, including after a power cycle. The TU8000's app-status API can't positively identify an idle screen or distinguish it from some active HDMI or app sessions, so Frame Sync leaves the foreground to Samsung. Pause any separate SmartThings rule that opens Glass Home at power-on before testing this setup.

For an on-TV check when the screen is free, verify wake from Glass Home, YouTube and an HDMI input. Verify a short network interruption leaves the foreground unchanged and that Frame Sync still refreshes the photo after a cold boot.

While Glass Home is visible, its photo mode asks Samsung to stand down its screensaver. Glass Home restores the Samsung screensaver when the photo mode ends or the app is hidden. This is app-scoped, so another app or HDMI can still show Samsung's screensaver.

#### Windows controls for this TV

With the existing developer connection set up, run `scripts/install.ps1 -OpenOnly` when you want Glass Home on screen. This targets the installed `GlassHome1.GlassHome` directly. Use `scripts/install.ps1 -InstallOnly` to update the signed widget during a viewing break. Installation can restart the app or its photo service. The existing no-argument command installs and opens it.

#### What to verify on the Australian UA75TU8000WXXY

1. During a viewing break, record the full software version under **Settings > Support > About This TV**. The local API returned `Unknown`, and Tizen 5.5 identifies the platform only.
2. Open Glass Home deliberately. Leave it visible for three minutes, check that photos continue beyond the usual floating-logo time, then press Right once. The first press should wake the dock and the second should move focus.
3. Check startup separately after leaving Glass Home, YouTube and an active HDMI source. Record warm standby and cold power-on separately. If Samsung restores the input or Smart Hub, use the pinned tile or the explicit Windows action. Frame Sync should only resend the photo.
4. Keep app cleanup reversible through the Glass Home dock. Hiding a tile changes the dock and frees no system storage. Keep Spotify transfers explicit through the named device list.

AeroTizen reports connection on a 2020 TU8070, and a TU700D returning to its last input. Free My TV reports inconsistent 2019 and 2020 last-app resume, and its optional watcher can take the screen when someone switches inputs. Stock Vetro lists Tizen 5.5 dashboard support only. These findings are the reason this profile leaves foreground selection to the viewer. [AeroTizen model reports](https://github.com/helalaou/AeroTizen/blob/main/docs/tv-compatibility.md) ? [Free My TV](https://github.com/simbasjungles/free-my-tv) ? [Vetro compatibility](https://github.com/andrearicci93/vetro#compatibility)

### Spotify on the TU8000

Connect your Spotify Premium account from **Settings → Spotify** on the Glass Home website. Press **Down** on the TV’s Spotify tile to show the control card. Use **Left/Right** to select a control and **OK** to use it. Open the device picker to transfer playback to a named Spotify Connect device.

**This TV (Glass Home)** uses Spotify’s embedded Web Playback SDK, so the card can play through the TV without opening Samsung’s Spotify app. The TV needs a Spotify Premium account and the Glass Home Spotify connection must include the `streaming` permission. While embedded playback is active, Glass Home pauses camera video decoding to leave the TV enough processing capacity; the cameras return to live video after playback stops. **This TV (Spotify app)** remains available as a separate Connect device.

Step by step: **[docs/INSTALL.md](docs/INSTALL.md)**. In short:

1. Turn on Developer Mode on the TV.
2. Install Samsung's Tizen SDK command-line tools on your computer.
3. Make a free Samsung certificate for your TV (one browser sign-in).
4. Set your options in [`app/js/config.js`](app/js/config.js).
5. `scripts/build.sh`, then `scripts/install.sh`.
6. Pin it on the Home row, set it to open at power-on, and turn Developer
   Mode off again.

## Settings

All in [`app/js/config.js`](app/js/config.js):

| Setting | What it does |
|---|---|
| `apps` | The dock apps, in order. Each is found by its Tizen app ID, then by name. Remove what you don't have. `icon: false` shows a plain name tile. |
| `inputs` | HDMI ports as dock tiles, after the apps: `{ hdmi: 4, label: 'Games console' }`, optionally with an `icon` path under `app/`. `{ tv: true, label: 'Live TV' }` is the antenna (the TV's tuner). Empty by default. |
| `weather` | Off until you set `enabled: true`, `latitude` and `longitude` (`place` is the label shown under the forecast; `temperatureUnit: 'fahrenheit'` for °F). |
| `locale` | Date and time format, e.g. `'en-GB'`; empty uses the TV's. |
| `ambient` | Screensaver delay. |
| `night` | Evening dimming hours (24-hour, TV clock). |
| `youtubeMode` | How YouTube shortcuts are opened (see below). |
| `photoIntervalMs` | How often the photo changes. |
| `photoService` | `false` turns off the photo website, and with it **+**, shortcuts and your own photos. For TVs that can't run it (2018 models); also remove `<tizen:service>` and the `web.service` feature from `app/config.xml`. |
| `smartHubLaunch` | `true` on older TVs where apps won't start from the dock: opens them through Samsung's own launcher and hides the photos while they start. Off by default. |

Your own logo: `scripts/use-logo.sh path/to/logo.png` (square, ideally 1024 x
1024) makes the TV icon and the website icons. The on-screen name is in
`app/index.html` (`brand-name`) and `app/config.xml` (`<name>`).

## Using it

| Remote | What happens |
|---|---|
| Left / Right | move along the dock |
| OK | open the app, website or video, or switch to the HDMI input |
| Hold OK | Move left, Move right, Remove (shortcuts) or Hide (apps and inputs), Cancel |
| Back | closes the menu or panel, or dismisses the dock-only view |
| OK on **+** | the website address and password; New password; show hidden apps |

From the Glass Home dock, press **Up** to switch between full Glass Home and the dock over the tuner or HDMI picture on TVs that support it. You can also choose **Glass Home dock view** from the **+** panel. **Home** opens Samsung Smart Hub.

**Photos and shortcuts.** On a phone on the same Wi-Fi, open the address shown
under **+** and sign in with the password shown there. Upload photos (up to
300, 500 MB in total; portrait photos are fitted on blurred edges or cropped),
and add websites or YouTube links (videos, playlists, Shorts, links with a
start time). New photos appear next on the TV. The phone stays signed in for
30 days.

**YouTube shortcuts** open the YouTube app at the video. On the tested TV the
plain `watch?v=` link worked from a cold start and while YouTube was running;
Samsung's documented `PAYLOAD` deep link lost the video at YouTube's "Who's
watching?" screen. The switch at the bottom of the **+** panel cycles through
watch URL, the PAYLOAD form, and both, if yours behaves differently.

**Websites** open in Samsung's own browser (the code follows Samsung's documented
method, but this wasn't tested on a TV yet).

**HDMI inputs** (the `inputs` setting) switch the TV with
`tizen.tvwindow.setSource`, then open Samsung's TV viewer
(`org.tizen.tv-viewer`) so the input fills the screen. This needs the public
`tv.window` privilege. Tested on a 2022 S95B (Tizen 6.5) with HDMI 4.

**Live TV** (`{ tv: true }` in `inputs`) does the same with the TV's tuner
source. If the TV reports no tuner source, only the TV viewer is opened.
Tested on a 2022 S95B (Tizen 6.5), which reports the tuner as `TV` number 1.

## Tested TVs

Reported by people running it. Thank you! To add yours, fill in a
[TV report](https://github.com/victaphu/glass-home-samsung-tv/issues/new?template=tv-report.yml).

| TV | Year | Tizen | Notes | Report |
|---|---|---|---|---|
| Samsung S85F | 2025 | 10 | | [#8](https://github.com/victaphu/glass-home-samsung-tv/issues/8) |
| Samsung Q70C | 2023 | 8 | the TV it was built on | |
| Samsung S95B | 2022 | 6.5 | HDMI and Live TV tiles tested here | [#10](https://github.com/victaphu/glass-home-samsung-tv/pull/10), [#12](https://github.com/victaphu/glass-home-samsung-tv/pull/12) |
| Samsung Q80A | 2021 | 6.0 | | [#9](https://github.com/victaphu/glass-home-samsung-tv/issues/9) |
| Samsung QN90A | 2021 | 6.0 | needed the CSS fixes from #5, now included | [#4](https://github.com/victaphu/glass-home-samsung-tv/issues/4) |
| Samsung Q77T | 2020 | 5.5 | photo website works; YouTube, Netflix and Prime Video needed a local fix to open | [#13](https://github.com/victaphu/glass-home-samsung-tv/issues/13) |
| Samsung Q70T | 2020 | 5.5 | the service runs on Node 4.4.3 here; the fallbacks in `app/service/compat.js` cover it | [#15](https://github.com/victaphu/glass-home-samsung-tv/pull/15) |
| Samsung TU8000 | 2020 | 5.5 | photo service included | [#3](https://github.com/victaphu/glass-home-samsung-tv/pull/3) |
| Samsung NU6900 | 2018 | 4.0 | with `photoService: false` and `smartHubLaunch: true` | [#2](https://github.com/victaphu/glass-home-samsung-tv/issues/2) |

A 2017 MU7000 (Tizen 3.0) also runs it with two changes that aren't in this
repository yet ([#6](https://github.com/victaphu/glass-home-samsung-tv/issues/6)).

## How it works

```
 TV (one Tizen web app package)
 ┌──────────────────────────────┐   http://127.0.0.1:8090/local/*    ┌────────────────────────────┐
 │ Glass Home                   │ ─────────────────────────────────▶ │ Photos service             │
 │ index.html, js/, css/        │   loopback + this install's key    │ app/service/*.js (Node)    │
 │ dock, photos, clock, + panel │ ◀──── photos, shortcuts, password  │ port 8090 on the home LAN  │
 └──────────────────────────────┘                                    └─────────────▲──────────────┘
         starts the service at launch                                             │ http://<TV IP>:8090
                                                                     phone on the home Wi-Fi, signed in
```

- **The app** is what you see. It asks the service for your photos and
  shortcuts and keeps the last answer, so it still works if the service is
  down.
- **The service** is a Tizen web service inside the same package (Node.js;
  the tested TV runs Node 16, the code sticks to the Node 12 API). It serves
  the phone website and keeps everything in the app's private data folder,
  which survives restarts and updates and is deleted with the app. (Only if
  that folder isn't writable does it fall back to `/home/owner/share/GlassHome1`,
  which is kept after uninstalling; the **+** panel shows which is in use.)
- With the free (public-level) certificate the service can't start itself at
  boot; the app starts it whenever it opens.

**Security.** The password is three random words and two digits, stored as a
PBKDF2-SHA256 hash. Five wrong tries lock a device out for 5 minutes, and a
device guessing passwords can't block others from signing in. The site only
answers private-network and loopback addresses, refuses other host names (DNS
rebinding), and has CSRF protection and a strict content security policy.
Uploads are checked as real JPEGs with size caps. The app and its service share
a random key generated per install (never committed). So the TV can show the
password after a restart, the service keeps it in a private file next to its
hash.

**Network use.** The app contacts nothing except the service itself;
Open-Meteo if weather is on; each website you add, once, for its own icon (no
third-party favicon services, never addresses on your home network); and
YouTube for shortcut titles and thumbnails.

## Develop

Use Node 22 and a Chromium-based browser. Set `BROWSER` to the browser executable if it is outside the default search paths. The browser suite uses a loopback service, local video metadata and thumbnail fixtures, and a browser proxy that blocks off-machine requests. The API suite uses Bash, curl, Python 3, and the bundled image fixtures. Interactive demos can use the network for shortcut metadata. Pass `--no-fetch` to disable service-side metadata and weather requests.

```
node dev/run.js --demo     # service :18090, TV app :18091, throwaway data
                           # TV app:  http://127.0.0.1:18091/index.html?preview=1
                           # website: http://127.0.0.1:18090/ (password printed)
dev/test-api.sh            # website + service API (curl)
node dev/test-tv-lifecycle.js # screensaver acknowledgments, wake input and Spotify targeting
node dev/ui-test.js        # TV app and phone website in a headless browser
node dev/test-netutil.js   # address rules (IPv4/IPv6, LAN, loopback, hosts)
node dev/test-parsers.js   # hostile-page parsing stays fast
node dev/test-limiter.js   # sign-in throttle and fair queue
node dev/test-data.js      # TV app's service client
node dev/test-ytparse.js   # YouTube link parser
node dev/test-compat.js    # Node 4 fallbacks match the built-ins
node dev/test-backdrop.js  # photo rotation
node dev/lint-node12.js    # service code stays within the Node 12 API
```

GitHub runs all of these on every pull request and push to `main` (macOS,
Node 22): [`.github/workflows/test.yml`](.github/workflows/test.yml).

Preview options: `?preview=1`, `?api=…`, `?focus=N`, `?bg=nature-05.jpg`,
`?panel=1`, `?menu=1`, `?still=1`, `?wx=mock` (sample weather), `?idle=MS`
(screensaver delay), `?night=1`, `?inputs=1` (two sample HDMI tiles),
`?photoService=0`.

Some image preparation scripts use macOS?s `sips`.

## Also in here

- **[docs/SAMSUNG-SETTINGS.md](docs/SAMSUNG-SETTINGS.md):** turning off
  Samsung's content recognition, ad ID, promotions and autoplay, a DNS ad
  filter that kept every app working, and how to undo each.
- **[`tools/`](tools/):** a standard-library Python remote for the TV's local
  control API (`tvremote.py`), a page that turns an iPhone on the same Wi-Fi
  into a camera pointed at the TV (`phonecam.py`; Samsung TVs can't take
  screenshots), and Wake-on-LAN (`wake.py`).

## How this was made

Built in an evening with [Claude Code](https://claude.com/claude-code), which
did the research, drove the TV over Wi-Fi, checked every step through the
iPhone camera, and wrote and tested the app. It also watched one cat video.
[Proof](docs/screenshots/keyboard-cat/).

## Licence

[MIT](LICENSE). Photo and data credits: [CREDITS.md](CREDITS.md). Not affiliated
with Samsung, Apple or any app shown.
