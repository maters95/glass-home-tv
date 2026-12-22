# Glass Home TV

A custom dark-glass home screen for Samsung Tizen TVs with a Frameo-based
persistence layer that achieves root access and survives reboots — no PC
required after initial setup.

**Target TV:** Samsung UA75TU8000WXXY (Tizen 5.5, 2020)
**Helper device:** Frameo DPF1097 digital photo frame (Android 6.0.1, rooted)

## What this does

1. **Glass Home** replaces Samsung Smart Hub with a minimal, Apple TV-style
   home screen: crossfading photos, a frosted-glass dock of your apps,
   Reolink security cameras, Spotify, weather, and a phone companion website.

2. **Frameo persistence layer** uses the always-on Frameo photo frame as a
   local server (Alpine Linux chroot with Samba + xrdp). The TV's built-in
   Remote PC feature connects to the Frameo, and when the TV mounts the
   shared folder, Tizen's `mount.smb.sh` evaluates a crafted credential
   payload as root — bootstrapping the entire persistence chain without any
   PC involvement.

3. **After the one-time trigger,** every cold boot re-applies: bloatware
   disabled, Home button intercepted, Glass Home launched, SMACK rules set,
   and a local agent keeps it all running.

## Architecture

```
 Samsung TV (192.168.0.122)                     Frameo (192.168.0.139)
 ┌─────────────────────────┐                    ┌─────────────────────────────┐
 │ Glass Home v1.0.22      │◀─── photos ───────│ GlassHomeSync APK (:18080)  │
 │  Tizen web app + service│                    │  RelayServer: /d /cmd /output│
 │  port 8090 on LAN       │                    │  SlideWatcher → TV photo sync│
 │                         │                    │  RDP/SMB dummy endpoints     │
 ├─────────────────────────┤                    ├─────────────────────────────┤
 │ Remote PC (RDP client)  │───── RDP ────────▶│ Alpine chroot               │
 │  connects to Frameo     │                    │  xrdp (:3389)               │
 │  mounts Shared Folder   │───── SMB ────────▶│  Samba (:445) → TIZ0WN      │
 │                         │                    │  mount.smb.sh payload fires  │
 ├─────────────────────────┤                    │  → curl diag.sh from :18080  │
 │ diag.sh (runs as root)  │◀─── HTTP GET ─────│  → executes on TV as root    │
 │  SMACK rules            │                    └─────────────────────────────┘
 │  debloat sentinels      │
 │  CSFS interceptor       │
 │  glasshome-agent        │
 └─────────────────────────┘
```

## Repository structure

```
├── glass-home/              # Tizen web app (the home screen itself)
│   ├── app/                 #   HTML, CSS, JS, service, wallpapers
│   ├── frame-sync/          #   GlassHomeSync Android APK source + built APK
│   │   ├── src/             #     Java source (au.glasshome.framesync)
│   │   └── out/             #     GlassHomeSync.apk (built, 41K)
│   ├── dist/                #   GlassHome.wgt (built Tizen widget, 5.5M)
│   ├── dev/                 #   Linter, test suite (428 checks)
│   ├── scripts/             #   build.sh, install.sh (Tizen SDK)
│   ├── tools/               #   tvremote.py, phonecam.py, wake.py
│   ├── docs/                #   INSTALL.md, SAMSUNG-SETTINGS.md, screenshots
│   └── README.md            #   Full upstream Glass Home documentation
├── tv_dump/                 # Samsung TU8000 firmware filesystem references
│   ├── etc/smack/           #   SMACK access control domain files
│   ├── opt/dbspace/         #   App context + package manager databases
│   ├── opt/etc/             #   System config (passwd, dlog, fkp, etc.)
│   └── run/systemd/         #   Runtime systemd unit files
├── diag.sh                  # TV-side root persistence script (served by Frameo)
├── setup_frameo.sh          # Fresh Frameo setup: Alpine + Samba + xrdp + boot
├── hotfix_cifs.sh           # Quick-apply CIFS trigger fixes on running Frameo
├── deploy.ps1               # Full autonomous deployment from Windows
├── HANDOVER.md              # Complete project handover document
├── TV-DEBLOAT-CANDIDATES.md # Firmware-dump debloat risk analysis
└── DEEP_DIVE_ANALYSIS.md    # Technical deep-dive analysis
```

## Setup (one-time, needs a PC and ADB)

### 1. Prepare the Frameo

Connect to the Frameo via ADB (`adb connect 192.168.0.139:5555`) and run:

```sh
adb push setup_frameo.sh /sdcard/
adb shell su -c "sh /sdcard/setup_frameo.sh"
```

This installs Alpine Linux in a chroot with Samba and xrdp, configured for
the CIFS credential injection payload. Boot persistence is set via
`/system/bin/install-recovery.sh`.

### 2. Install GlassHomeSync APK on the Frameo

```sh
adb install glass-home/frame-sync/out/GlassHomeSync.apk
```

The APK runs an HTTP relay on port 18080 that serves `diag.sh` to the TV,
syncs photos from the Frameo slideshow to the TV, and provides RDP/SMB
dummy endpoints.

### 3. Install Glass Home on the TV

Follow the [glass-home install guide](glass-home/docs/INSTALL.md) to sign
and install the Tizen widget via Samsung's developer tools.

### 4. Trigger root persistence (one-time, at the TV)

On the TV remote:

1. Press **Source** → select **Remote PC** (or Remote Access)
2. Add a new PC connection:
   - Address: `192.168.0.139`
   - Username: `tv`
   - Password: *(the CIFS payload — see HANDOVER.md Section 4)*
3. Connect — you'll see an xrdp login screen
4. Click **Shared Folder** in the toolbar
5. Wait ~10 seconds — the persistence chain fires silently

After this, Glass Home becomes the home screen, the Home button is
intercepted, bloatware is disabled, and everything persists across reboots
with zero PC involvement.

## What `diag.sh` does on the TV (as root)

1. **Atomic boot guard** — `mkdir` lock in `/tmp` prevents double-firing
2. **Boot marker** — breadcrumb in `/opt` for diagnostics
3. **Debloat sentinels** — empty files in `/opt/usr/share/systemd/system/`
   that Samsung's `ConditionPathExists=!` checks, disabling bloatware
4. **Runtime systemd masks** — HDMI-CEC, ACR, telemetry services
5. **SMACK rules** — allows `GlassHome1` to observe and manage CSFS
6. **CSFS interceptor** — kills Smart Hub when it launches, opens Glass Home
   in band mode (dock over live TV) or full mode instead
7. **Glass Home agent** — keeps the interceptor running, restarts it if needed

## PC-free operation

After the one-time setup, the system is fully autonomous:

- **Frameo** boots → Alpine chroot starts → Samba + xrdp ready
- **TV** boots → "Autorun Last App" opens Glass Home → TV's saved Remote PC
  credentials auto-connect to Frameo → `mount.smb.sh` fires → `diag.sh`
  runs as root → full persistence re-applied
- **Photos** sync from Frameo slideshow to TV via GlassHomeSync relay
- **No PC needed** for any of the above

## Development

The Glass Home app has a full test suite (428 checks across 9 test files)
and CI via GitHub Actions. See [glass-home/README.md](glass-home/README.md)
for development setup, test commands, and preview options.

## Credits

Built with [Claude Code](https://claude.com/claude-code). Glass Home app
upstream: [victaphu/glass-home-samsung-tv](https://github.com/victaphu/glass-home-samsung-tv).
Persistence approach inspired by [sebastianspicker/tiz0wn](https://github.com/sebastianspicker/tiz0wn).

## License

[MIT](glass-home/LICENSE)
