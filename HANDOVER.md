# Glass Home TV — Complete Project Handover

**Last updated:** 23 December 2026 (`14:30 AEDT`, Australia/Sydney)  
**Authoritative document:** This is the **only** handover document for the project. All earlier handovers (`HANDOVER-CHANGES-2026-12-11.md`, `CURRENT-STATUS.md`, `HANDOFF-FOR-EXTERNAL-AGENT.txt`, and `glass-home-handover.zip`) have been superseded and removed.

---

## 1. Project Goal & Executive Summary

**Goal:** Run **Glass Home** — a custom dark-glass home screen on a Samsung UA75TU8000 TV (Tizen 5.5) with live Frameo photo mirroring, 4-channel Reolink Home Hub cameras, Spotify now-playing/control, South Grafton weather + BOM NSW warnings, Monday bin-night & birthday reminders, and a LAN phone companion website — **completely standalone with zero PC dependency**, using an always-on rooted Frameo digital photo frame as the local helper host.

### Where We Are Right Now (High-Level Scorecard)

| Area | Status | Notes |
|---|---|---|
| **Glass Home TV App (`v1.0.22`)** | **COMPLETE & LIVE** | Built, signed, installed on TV (`2026-12-22`), all lint, unit, and headless Chromium UI test suites passing (`0` failures), `/health` verified `200`, `/sync` & `/local` verified `403`, single-press Smart Hub app launch (`0.83s`), SmartThings `litewebappservice` step-aside protection, WebGL/FLV crash guards, and `<tizen:app-control reload="disable">` warm-launch handling. |
| **Frameo Photo Sync (`GlassHomeSync v1.0.6`)** | **COMPLETE & LIVE** | Auto-starts on Frameo boot, syncs 463 photos, prunes deleted photo fingerprints, tracks slideshow in real time, serves HTTP relay on `:18080`. |
| **Frameo Alpine Linux Chroot (Samba + xrdp)** | **COMPLETE & REBOOT-VERIFIED** | Samba (`NT1`–`SMB3`, share `TIZ0WN`) + standalone persistent `samba-dcerpcd`/`rpcd_classic` + lock-guarded single-daemon `alpine-boot.sh` + xrdp (`Xorg`/`xorgxrdp`, `rdpdr=true`, PAM `pam_permit.so`). Survives cold Frameo reboot cleanly on attempt 1. |
| **TV Remote Access → Shared Folder Listing** | **FIXED & CONFIRMED** | Previously showed only the "Shared Folder" info popup due to a 2–8s `samba-dcerpcd` cold-start timeout on the Frameo. Now lists and opens `TIZ0WN` cleanly in ~290 ms. |
| **TV-Side CIFS Credential Injection** | **DIAGNOSED / TV ACTION NEEDED** | Root cause identified: TV enumerates `TIZ0WN` over `IPC$` but never fires `mount.smb.sh` — consistent with missing injection payload in password field or "Remember credentials" OFF (see Open Item 1 for exact TV-side setup). `diag.sh` v2 hardened with try counter, enable file, /opt wait, home guard, structured logging (23 Dec deep-dive from upstream tiz0wn boot payload comparison). |
| **Physical TV Checks (Human at TV)** | **PENDING** | Cold TV power-cycle test (incl. Samsung's supported **Autorun Last App** setting), Home button single/double press test, Spotify live audio/Connect transfer test. |
| **Legacy PC Cleanup** | **OPTIONAL / PENDING** | PC relay (`:18080`) is already off; legacy Windows `3389` portproxy, `TIZ0WN` SMB share, and `tv` local user still exist and can be removed from Admin PowerShell. |

---

## 2. Network, Hardware & Development Environment Map

| Device | Hardware / OS | IP Address | Active Services & Ports |
|---|---|---|---|
| **TV** | Samsung UA75TU8000WXXY — Tizen 5.5, Chrome 69 WebEngine, `lwnode` Node `v4.4.3`, DUID `RLCC27C7THIJM` | `192.168.0.122` | `8090` Glass Home service (`GlassHome1.Photos`), `26101` SDB (Developer Mode), `8001` Samsung REST API |
| **Frameo** | Frameo DPF1097 digital photo frame — Android 6.0.1 (Rockchip RK30), ARMv7, rooted (`daemonsu`), SELinux Permissive, always-on | `192.168.0.139` | `18080` `GlassHomeSync` HTTP relay (`/d`, `/cmd`, `/output`), `445`/`139` Alpine Samba 4.20.6 (`TIZ0WN`), `3389` Alpine xrdp (`Xorg`), `5555` persistent wireless ADB (`persist.adb.tcp.port=5555`) |
| **Reolink Hub** | Reolink Home Hub (4 channels: `Front Door`, `Backyard`, `Insidecamera`, `Camera1`) | `192.168.0.70` | Polled/streamed directly by the TV's `GlassHome1.Photos` service |
| **Windows PC (Dev Only)** | Windows 11 workstation (not required at runtime) | `192.168.0.169` | Used only to edit/build/install WGT & APK packages. Port `18080` is **closed**. Legacy `3389` portproxy + `C:\TIZ0WN` share still exist until cleaned up. |

### Windows Dev Tooling Paths
- **ADB:** `C:\platform-tools\adb.exe`
- **Tizen Studio / CLI / SDB:** `%USERPROFILE%\tizen-studio\tools\` (sourced automatically by `glass-home\scripts\tizen-env.ps1`)
- **Node.js (dev/tests):** `%USERPROFILE%\glass-home-tools\node-v22.23.4-win-x64`
- **Samsung Signing Certificate Profile:** `GlassHome` at `%USERPROFILE%\tizen-studio-data\keystore\samsung\GlassHome\` (`author.p12` + `distributor.p12`)
- **Workspace Root:** `c:\Users\ZakMasters\OneDrive - NEW SCHOOL OF ARTS NEIGHBOURHOOD HOUSE INC\Desktop\Glass Home TV`

---

## 3. Detailed Verified State of Every Component

### 3.1 Glass Home TV App (`glass-home/`)

- **Installed Package:** `GlassHome1.GlassHome` (UI) + `GlassHome1.Photos` (background Node service on `:8090`).
- **Installed Version:** WGT **`1.0.22`** (installed `2026-12-22` via SDB from `glass-home/dist/GlassHome.wgt`); Service API version `1.0.2` running on Node `v4.4.3`.
- **Live HTTP Verification (22 Dec 2026):**
  - `GET http://192.168.0.122:8090/health` → `200 {"ok":true,"name":"Glass Home","version":"1.0.2","node":"v4.4.3"}`
  - `GET http://192.168.0.122:8090/sync/names` (no header) → `403`
  - `GET http://192.168.0.122:8090/local/warnings` (non-loopback) → `403`
- **Automated Test Suite (22 Dec 2026 — all passing, 0 failures):**
  - `node dev/lint-node12.js`: 12 service files checked, `0` problems (strict ES5 / `lwnode` v4.4.3 safety).
  - `node dev/test-ytparse.js`: 49 checks, `0` failed.
  - `node dev/test-netutil.js`: 142 checks, `0` failed.
  - `node dev/test-backdrop.js`: 9 checks, `0` failed.
  - `node dev/test-parsers.js`: 59 checks, `0` failed.
  - `node dev/test-limiter.js`: 25 checks, `0` failed.
  - `node dev/test-data.js`: 22 checks, `0` failed.
  - `node dev/test-compat.js`: 119 checks, `0` failed.
  - `node dev/test-tv-lifecycle.js`: passed.
  - `node --check` on every JS file in `glass-home/app/` (excluding `vendor/`) + inline `<script>` blocks in `app/service/web/index.html`: `0` syntax errors.
- **Current App Configuration & Polish Included in `v1.0.22`:**
  - **Dock Launch & Multitasking (`app/js/config.js`, `app/js/home.js`, `app/config.xml`):** `smartHubLaunch: true` enabled for TU8000 (`:8001` Smart Hub launch + automatic fallback), camera/backdrop GPU release during app cold-start while keeping `#toast` visible, 3 s duplicate-press debounce + `document.hidden` guards, `<tizen:app-control reload="disable">` warm-launch declarations, and `stepAsideWatch` / `onAppControl` protection so delayed SmartThings `org.tizen.litewebappservice` rules automatically yield back to apps/inputs just opened from the dock.
  - **Weather (`app/js/config.js`):** Direct **South Grafton** default (`-29.7076, 152.9263`, `Australia/Sydney`, `Open-Meteo`, 20-min refresh; stale Koolkhan base removed so cold-boot clocks never flash Koolkhan). BOM NSW warnings enabled for the Grafton area (`5 min` refresh).
  - **Bin Night (`app/js/config.js`, `app/js/notes.js`):** Collection weekday = Monday (`day: 1`), anchor `2026-12-21` = Red bin, alternating `[Red bin (rubbish), Yellow bin (recycling)]`, displayed Sunday `06:00` through Monday `08:00`.
  - **Birthdays:** Ivy (`01-12`), Mum (`02-10`), Zak (`05-18`), Cleo (`06-01`).
  - **Rain Heads-up:** `>= 60%` within next 3 hours, `06:00`–`21:00`.
  - **Reolink Cameras (`app/js/cams.js`, `app/js/softcam.js`, `app/js/camdecode-worker.js`):** 4-channel grid (`layout: 'grid'`, `size: 'm'`, `startOn: true`, `live: true`, software decode `soft: true` capped at `12 fps`, `singleQuality: 'ext'`, `gridQuality: 'sub'`). Hardened against Chromium 69 null-shader / lost-WebGL-context crashes, `flv.js` mid-emit destroy errors, and lingering worker fetch sockets via graceful `{ type: 'stop' }` `AbortController`/`ReadableStream` cancellation.
  - **Spotify (`app/js/spotifyplayer.js`, `app/js/spotify.js`):** Smooth cold-boot token retries, `lastToken` fallback on transient refresh failure, and automatic Tizen 5.5 Widevine `playback_error` handling (releases camera quiet-mode and retires the unsupported embedded Connect target with a user toast directing playback to `"This TV (Spotify app)"` or another Spotify Connect device).
  - **UI & GPU Performance (`app/css/tv.css`):** Glass legibility & consistency pass; Chrome 69/76-safe CSS (margin-spaced flex rows, `grid-gap` fallback); startup animations use `animation-fill-mode: backwards` (not `both`) and `html.ambient #wx-week { opacity: 0 }` so screensaver (`html.ambient`) and Spotify focus (`#dock.sp-away`) fade/slide cleanly; `html.lite` (`performanceLite: 'auto'`) disables `backdrop-filter` blur on `#dock`, `#campanel`, `.sp-devices`, and cards/panels while preserving high-contrast blue/orange tints on `.note.warn-flood` and `.note.warn-fire`.
  - **Phone Companion (`app/service/web/index.html`):** Keyed DOM reconciliation for the photo grid (eliminates O(n²) full DOM rebuilds on refresh).
  - **Home Button Mode Support:** `html.band` dock-only overlay CSS + `/sync/home-press` endpoint wired for single press = band, double press = full.

---

### 3.2 Frameo Photo Frame (`192.168.0.139`) — 100% Reboot-Verified

#### A. Android App: `GlassHomeSync` (`au.glasshome.framesync`)
- **Installed Version:** `v1.0.6` (`versionCode 7`, built from `glass-home/frame-sync/`; prunes deleted photo fingerprints from `PhotoMatcher` caches and rescues near-threshold crops at `0.83`).
- **Auto-start Layers:** `BootReceiver`, persisted `KeepAliveJob`, `AlarmManager` 15-min watchdog, AND direct `am startservice -n au.glasshome.framesync/.SyncService` nudge from `/data/local/tmp/alpine-boot.sh` (cuts `:18080` startup time after reboot from ~5 minutes down to ~85 seconds).
- **Active Functions:**
  - Photo sync to TV `192.168.0.122:8090/sync/*` (`463` photos tracked, `dates_http=200`).
  - Real-time slideshow following (`SlideWatcher` + `PhotoMatcher`).
  - HTTP relay server (`RelayServer.java`) on **`:18080`**:
    - `GET /d` → serves `/sdcard/Android/data/au.glasshome.framesync/files/diag.sh` (`13,046` bytes, LF line endings, deployed and verified live; updates `/opt/dbspace/user/5001/.pkgmgr_parser.db`, bidirectional SMACK rules, and non-destructive `XF86Home` SQL) and logs `relay-fetch from=<ip> bytes=<n>` to `events.log`.
    - `GET /cmd` → atomically reads and deletes `shell_cmd.txt` if queued.
    - `POST /output` (or `/report`) → writes `shell_output.txt` and appends timestamped lines to `investigation.txt`.
  - *(Note: `RelayServer.java` also contains legacy unused `RdpDummy`/`SmbDummy` inner classes; `SyncService.java` only starts the HTTP `:18080` listener, while real xrdp `:3389` and Samba `:445` are served by the Alpine chroot.)*

#### B. Alpine Linux v3.21 ARMv7 Chroot (`/data/local/tmp/alpine`)
- **Installed Packages (`etc/apk/world`):** `samba` (4.20.6), `xrdp`, `xorgxrdp`, `xorg-server`, `xf86-video-dummy`, `xterm`, `openssl`, `tcpdump`, `busybox`.
- **UNIX & Samba Account:** `tv` (`uid=1000`, `gid=1000`, `/home/tv`), added to Samba's `passdb.tdb` with the `${IFS}` CIFS trigger credential so `Samba::Connect` establishes an authenticated (non-guest) session when credentials match.
- **Samba Config (`/data/local/tmp/alpine/etc/samba/smb.conf`, backup at `smb.conf.bak`):**
  - `server min protocol = NT1` and `server max protocol = SMB3` — required because the TV's Remote Access share-discovery client (`libsmb2`) negotiates **`SMB3_02`**, whereas older CIFS mount clients may use `NT1`.
  - `security = user`, `map to guest = Bad Password`, `guest account = tv`, `server signing = disabled`, `ntlm auth = ntlmv1-permitted`, `restrict anonymous = 0`.
  - Share `[TIZ0WN]` → `/srv/tiz0wn` (`readme.txt`), `browseable = yes`, `read only = yes`, `guest ok = yes`, `force user = tv`, `force group = tv`.
  - **Critical RPC Timeout Fix (applied & verified 22 Dec):**
    - `rpc start on demand helpers = no`
    - `rpcd_classic:num_workers = 1`, `rpcd_classic:idle_seconds = 1000000000` (~31.7 years)
    - `rpcd_winreg:num_workers = 1`, `rpcd_winreg:idle_seconds = 1000000000`
    - `load printers = no`, `printing = bsd`, `printcap name = /dev/null`, `disable spoolss = yes`
    - **Why this was needed:** Samba 4.20 defaults to on-demand `samba-dcerpcd`, which idle-exits after 60s and probes all 7 `rpcd_*` binaries cold on the next `IPC$` → `srvsvc` request — taking 2–8s on the Frameo ARMv7 CPU and exceeding the TV `libsmb2` client's ~1.5–3s timeout (which caused the "Shared Folder" info popup). Keeping standalone `samba-dcerpcd` with only `rpcd_classic` + `rpcd_winreg` cut RPC response time to **~8 ms** (`0.61s` end-to-end via `smbclient`, ~290 ms over LAN from the TV).
- **xrdp Config (`/data/local/tmp/alpine/etc/xrdp/`):**
  - `xrdp.ini`: `port=3389`, `[Channels] rdpdr=true` (enables `xrdp-chansrv` virtual channel negotiation), `[Xorg]` session (`libxup.so`).
  - `/etc/pam.d/xrdp-sesman`: all four stacks set to `pam_permit.so` so TV RDP login as `tv` succeeds regardless of password.

#### C. Frameo Boot Persistence — Live Reboot-Verified (22 Dec)
- **Hook Chain:** Android `/init.rc:691` (`service flash_recovery /system/bin/install-recovery.sh`) → `/system/bin/install-recovery.sh` (original stock file backed up at `/system/bin/install-recovery.sh.bak`) → `setsid /system/bin/sh /data/local/tmp/alpine-boot.sh </dev/null >/data/local/tmp/alpine-boot.log 2>&1 &`.
- **Three Boot Bugs Caught & Fixed via Live Cold Reboots Today:**
  1. **Wrong init hook path:** `/system/etc/install-recovery.sh` was never called by `/init.rc` or stock `/system/bin/install-recovery.sh`. Fixed by hooking `/system/bin/install-recovery.sh` directly.
  2. **Broken host-side symlink test:** `/data/local/tmp/alpine/bin/sh` is an absolute symlink to `/bin/busybox` (non-existent in Android's root namespace), causing `[ -x "$ROOT/bin/sh" ]` to fail and abort boot. Fixed to check `[ -x "$ROOT/bin/busybox" ]`.
  3. **RTC +5.6-year NTP jump expiring Samba timers:** The Frameo's battery-less RTC boots at May 2021; when Android NTP synced to Dec 2026 ~30s later, Samba's wall-clock `tevent` timers immediately expired `rpcd_classic`. Fixed by waiting for `date +%Y >= 2025` (up to 60s timeout) before launching Samba + raising `idle_seconds` to `1000000000`.
- **Verified Cold Reboot Result (`18:02:29` reboot → `18:03:59` all ports up → still healthy at `18:42:44`, 40 min uptime):**
  - `alpine-boot.log`: `clock ready (waited 20s)` → `all services up (attempt 1)` → `alpine-boot done`.
  - All original boot PIDs still running 40 minutes later: `samba-dcerpcd` (1210), `nmbd` (1220), `smbd` (1221/1223/1224), `rpcd_classic` (1229), `rpcd_winreg` (1244), `xrdp-sesman` (1265), `xrdp` (1316), `au.glasshome.framesync` (1350).
  - Post-reboot `smbclient -L 127.0.0.1 -U tv%wrong -m SMB3`: `0.61s`; `smbclient //127.0.0.1/TIZ0WN -U tv%wrong -m SMB3 -c ls`: `0.58s`; `GET http://192.168.0.139:18080/d`: `HTTP 200` (`11,103` bytes).
  - Wireless ADB persisted automatically on `:5555`.
- **Synced to Repo:** `setup_frameo.sh` (LF line endings, `sh -n` verified) and `deploy.ps1` both reflect this exact verified configuration.

---

### 3.3 TV Persistence Tiers (What Persists Today vs. What Does Not)

Understanding the two distinct layers on the Samsung UA75TU8000 is critical:

1. **Already Persistent on Writable `/opt` (Survives TV Reboot Without PC or Root):**
   - Glass Home app `v1.0.22` (`/opt/usr/apps/GlassHome1/`) and all user photos/shortcuts/Reolink settings/Spotify tokens.
   - Supported Samsung TV setting: **Home → Settings → General → Smart Features → Autorun Last App** (Samsung-documented startup option to reopen Glass Home on power-on).
   - Previously applied `/opt` changes (when last run on Dec 10): `vconftool` first-screen settings, `GlassHome1.Photos` `app_onboot='true'`, permanent `ConditionPathExists` debloat sentinel files in `/opt/usr/share/systemd/system/`, and `/opt/etc/disable_dlogutil`.
2. **Volatile / Runtime-Only (Wiped on TV Cold Reboot Unless Re-applied):**
   - Runtime `systemctl mask --runtime` units (HDMI-CEC + ACR/telemetry masks in `diag.sh`, including the 14 new units from `TV-DEBLOAT-CANDIDATES.md`).
   - SMACK rule allowing `GlassHome1` to observe/manage `com.samsung.tv.csfs` for the custom Home-button band/full interceptor.
   - `/run/systemd/system/glasshome-interceptor.service` and `glasshome-agent.service` (tmpfs).
   - *(Note: Tizen's systemd ignores `.service` unit files placed in `/opt/usr/share/systemd/system/` — only empty sentinel files for Samsung's `ConditionPathExists=!` directives work there. The dead unit-creation block was cleaned out of `diag.sh` on Dec 22.)*

---

## 4. Exact Status of Open Items (What Is Left To Do)

### Open Item 1 — CIFS Credential Injection Trigger (Primary Blocker for Non-Stock TV Hooks)

#### Root Cause (diagnosed 22 Dec via upstream tiz0wn analysis — updated with password format fix)
The TV enumerates shares over `IPC$` but never fires `mount.smb.sh`. Three issues identified:

**Issue 1 — Wrong password format (CRITICAL).** The TV's password field was `$(curl http://192.168.0.139:18080/d|sh)`. The upstream's `trigger-grammar.md` documents that:
- The TV IME **drops pipe `|` on paste** — the `|sh` part is silently stripped, so the payload never executes.
- **Literal spaces fail the TV's field constraint** — rejected or truncated before storage.
- **Bare `curl`** doesn't work — `mount.smb.sh` runs under `env -i` which clears `$PATH`, so `/usr/bin/curl` (full path) is required.

The upstream-proven format (no spaces, no pipe) is: `$(/usr/bin/curl${IFS}http://192.168.0.139:18080/d${IFS}>/tmp/x$$)$(.${IFS}/tmp/x$$)` — uses `${IFS}` for word splitting, writes to file then sources (no pipe needed), full curl path, `$$` for PID-based temp file isolation.

**Issue 2 — xrdp `rdpdr=false` disabling chansrv.** The upstream's LIVE-RUN explicitly monitors `xrdp-chansrv` as running. With `rdpdr=false` in `xrdp.ini`, chansrv doesn't start. The TV may need the rdpdr channel negotiated to trigger the CIFS mount flow (the upstream uses a custom Python SMB server, NOT standard Samba, and runs with rdpdr enabled).

**Issue 3 — Samba passdb password mismatch.** The passdb password must match what the TV actually sends. With `map to guest = Bad Password`, a mismatch → guest-flagged session (`SMB2_SESSION_FLAG_IS_GUEST`). The TV's `Samba::Connect` likely skips the mount path for guest sessions.

#### Fixes Applied (22 Dec — `hotfix_cifs.sh` + `setup_frameo.sh`)
1. **Samba passdb password updated** to upstream-proven `${IFS}` format (matches new TV payload).
2. **`rdpdr=true`** in `xrdp.ini` — enables chansrv, which the upstream requires.
3. **xrdp restarted** to pick up rdpdr change; Samba config reloaded.
4. **`setup_frameo.sh` updated** (Steps 6b and 8) for fresh installs.
5. **`hotfix_cifs.sh` created** — applies all three fixes to a running Frameo without full re-setup.

#### What is verified working
- TV (`192.168.0.122`) connects to Frameo xrdp (`:3389`) and logs into an Xorg session as `tv`.
- Share enumeration over `IPC$` lists `TIZ0WN` via Frameo Samba (`:445`), negotiated `SMB3_02`.
- smbclient from localhost confirms tree-connect works for both authenticated and guest sessions.

#### TV-Side Setup Required (must be done at the TV with the remote)
1. **Run the Frameo hotfix first** (see deployment commands below).
2. **Navigate to:** Home → Source → Remote Access → Remote PC
3. **Edit the profile** pointing to `192.168.0.139` (Frameo):
   - **Username:** `tv`
   - **Password:** `$(/usr/bin/curl${IFS}http://192.168.0.139:18080/d${IFS}>/tmp/x$$)$(.${IFS}/tmp/x$$)`
   - **Remember credentials:** ON (critical — without this, the password is never sent to `mount.smb.sh`)
4. **Connect** to the Frameo RDP session (should auto-login via `pam_permit.so`).
5. **Click "Shared Folder"** in the top toolbar of the active Remote PC session.
6. **Click `TIZ0WN`** in the share list.
7. **Verify on Frameo:** Check `events.log` for a `relay-fetch from=192.168.0.122` entry, and `shell_output.txt` for a `BOOT_OK` report from `diag.sh`.

**Payload notes (from upstream tiz0wn `trigger-grammar.md`):**
- `${IFS}` is shell Internal Field Separator — expands to space at runtime but contains no literal space in the stored string.
- The payload downloads `diag.sh` to `/tmp/x$$` (PID-unique) then sources it (`. /tmp/x$$`), running as `uid=0` via the `bash -c` in `mount.smb.sh`. `$$` stays equal across both substitutions in the same bash invocation and gives a fresh name on the next one.
- After the first successful trigger, `diag.sh` writes a boot marker to `/opt/usr/share/glasshome/boot-marker`, resets the try counter to 3 (at `/opt/usr/share/glasshome/tries`), creates the enable file (`/opt/usr/share/glasshome/enable`), and sets an atomic lock at `/tmp/.glasshome-boot-lock` to prevent duplicate runs. If diag.sh fails 3 consecutive boots without reaching the success marker, it disables itself to prevent boot-looping.
- **Do NOT use the old format** `$(curl http://192.168.0.139:18080/d|sh)` — pipe is stripped by IME, spaces rejected, bare curl fails without PATH.

#### Fallback (no CIFS trigger needed)
If **Autorun Last App** + existing persistent `/opt` debloat sentinels already give you the experience you want, the project is effectively done and PC-free. Only the runtime-only features require the CIFS trigger: custom Home-button CSFS interceptor, runtime ACR/HDMI-CEC systemd masks, and the remote agent.

### Open Item 2 — Physical Human-at-TV Tests (Cannot Be Done Headlessly)
1. **Cold TV Power-Cycle Test (with PC turned off / disconnected):**
   - Confirm Samsung **Home → Settings → General → Smart Features → Autorun Last App** is enabled.
   - Power TV off and back on: verify Glass Home `v1.0.22` launches cleanly, South Grafton weather + Monday bin-night + Reolink 4-camera grid + Frameo live photo following all work with zero PC involvement.
2. **Home Button Press Test:**
   - Single press vs. double press behavior (note: custom `band`/`full` interception requires the CSFS interceptor to be running; without it, Home opens Samsung Smart Hub as stock).
3. **Spotify Live Audio & Connect Test:**
   - Verify whether `"Glass Home TV"` (Web Playback SDK) produces clean audio with `html.lite` + camera quiet-mode active, and verify transferring playback to a Spotify Connect device works smoothly as the fallback.
4. **Phone Companion Test:**
   - Open `http://192.168.0.122:8090` from a phone on home Wi-Fi, verify sign-in, smooth photo grid scrolling/updates (keyed reconcile), and shortcut management.

### Open Item 3 — Legacy PC Cleanup (Optional, One-Time Admin PowerShell)
The PC is **already unused at runtime** (`shell_server.py` on `:18080` is not running). To remove the remaining Windows forwarding/share artifacts left from the old PC-hosted setup, run once in an **Administrator PowerShell** on `192.168.0.169`:
```powershell
netsh interface portproxy delete v4tov4 listenport=3389 listenaddress=192.168.0.169
Remove-SmbShare -Name TIZ0WN -Force
Disable-LocalUser -Name tv
```

---

## 5. Prioritized Next Steps

1. **Redeploy hardened `diag.sh` to Frameo** (from PC, one-time):
   ```powershell
   C:\platform-tools\adb.exe connect 192.168.0.139:5555
   C:\platform-tools\adb.exe -s 192.168.0.139:5555 push diag.sh /sdcard/Android/data/au.glasshome.framesync/files/diag.sh
   ```
2. **Configure the CIFS injection trigger at the TV** (see Open Item 1 for exact steps):
   - Set the Remote PC profile password to the injection payload.
   - Ensure "Remember credentials" is ON.
   - Connect → Shared Folder → click `TIZ0WN`.
   - Verify: Frameo `events.log` shows `relay-fetch from=192.168.0.122`, and `shell_output.txt` shows `BOOT_OK`.
3. **Test Glass Home `v1.0.22` at the TV (PC off):**
   - Check visual polish, Spotify, Reolink 4-cam grid, phone companion.
   - Verify **Settings → General → Smart Features → Autorun Last App** is ON.
   - Power cycle TV and confirm Glass Home resumes + `diag.sh` fires (check boot marker at `/opt/usr/share/glasshome/boot-marker`).
4. **Run the optional PC cleanup commands** (Section 4, Open Item 3) so no stale portproxy or SMB share remains on `192.168.0.169`.

---

## 6. Complete Workspace & Device File Inventory

### Workspace Root (`Glass Home TV\`)
| File / Folder | Role & Current State |
|---|---|
| `HANDOVER.md` | **This document** — single authoritative handover (22 Dec 2026) |
| `setup_frameo.sh` | Reproducible Frameo Alpine chroot + Samba + persistent `samba-dcerpcd` + xrdp + `/system/bin/install-recovery.sh` setup (**synced with live Frameo**, LF, `sh -n` verified) |
| `diag.sh` | Hardened TV runtime script v2 (LF, `sh -n` verified, deployed to Frameo `/d`; atomic boot guard + 3-boot try counter + enable file guard + /opt wait + boot marker + home guard + `/opt/dbspace/user/5001/.pkgmgr_parser.db` persistence + bidirectional SMACK rules + safe `XF86Home` SQL + runtime mask retry + structured logging) |
| `deploy.ps1` | One-command Windows deploy helper (checks `C:\platform-tools\adb.exe`, verifies `rpcd_classic`, auto-rebuilds stale `GlassHome.wgt`) |
| `TV-DEBLOAT-CANDIDATES.md` | 22 Dec firmware-dump debloat risk analysis (source of the 14 added `RUNTIME_MASKS` in `diag.sh`) |
| `DEEP_DIVE_ANALYSIS.md` | Dec 6 firmware-dump persistence & sentinel research (historical reference) |
| `glass-home/` | Glass Home Tizen web app (`app/`), Node 4.4.3 service (`app/service/`), phone web UI (`app/service/web/index.html`), signed WGT (`dist/GlassHome.wgt` v1.0.22), unit & headless browser UI tests (`dev/`), build/install scripts (`scripts/`), Android Frameo sync app (`frame-sync/` v1.0.6) |
| `tv_dump/` | Samsung UA75TU8000 firmware dump (read-only reference) |
| `diag_frameo.sh`, `shell_server.py`, `start_relay.bat`, `shell_output.txt`, `investigation.txt` | Legacy Dec 6–11 PC-relay files (unused; kept for historical reference only) |

### Key Live Files on Frameo (`192.168.0.139`)
- `/system/bin/install-recovery.sh` (boot hook; stock backup at `/system/bin/install-recovery.sh.bak`)
- `/data/local/tmp/alpine-boot.sh` (chroot + persistent `samba-dcerpcd` + `smbd`/`nmbd` + `xrdp-sesman`/`xrdp` + `oom_score_adj=-800` LMK shield + 60s self-healing watchdog + NTP wait + fast `SyncService` start; backup at `alpine-boot.sh.bak`)
- `/data/local/tmp/alpine-boot.log` (boot verification log)
- `/data/local/tmp/alpine/etc/samba/smb.conf` (backup at `smb.conf.bak`)
- `/data/local/tmp/alpine/etc/xrdp/xrdp.ini`, `sesman.ini`, `/data/local/tmp/alpine/etc/pam.d/xrdp-sesman`
- `/data/local/tmp/alpine/srv/tiz0wn/readme.txt`
- `/sdcard/Android/data/au.glasshome.framesync/files/diag.sh` (served at `http://192.168.0.139:18080/d`)
- `/sdcard/Android/data/au.glasshome.framesync/files/events.log` (GlassHomeSync + relay event log)
- `/sdcard/Android/data/au.glasshome.framesync/files/shell_output.txt` & `investigation.txt` (relay `/output` capture)

---

## 7. Operational Runbook (Quick Commands)

### Build, Test & Deploy Glass Home to TV
```powershell
cd "c:\Users\ZakMasters\OneDrive - NEW SCHOOL OF ARTS NEIGHBOURHOOD HOUSE INC\Desktop\Glass Home TV\glass-home"

# 1. Run full lint + unit tests
node dev/lint-node12.js
foreach ($t in 'test-ytparse','test-netutil','test-backdrop','test-parsers','test-limiter','test-data','test-compat','test-tv-lifecycle') { node "dev/$t.js" }

# 2. Build & sign dist\GlassHome.wgt, install on TV, and launch
.\scripts\build.ps1
.\scripts\install.ps1

# 3. Verify live TV service
(Invoke-WebRequest -UseBasicParsing 'http://192.168.0.122:8090/health').Content
```

### Inspect Frameo Health, Boot Log & Relay Logs
```powershell
# Reconnect wireless ADB if needed
C:\platform-tools\adb.exe connect 192.168.0.139:5555

# Check boot log & running daemons
C:\platform-tools\adb.exe -s 192.168.0.139:5555 shell "su -c 'cat /data/local/tmp/alpine-boot.log'"
C:\platform-tools\adb.exe -s 192.168.0.139:5555 shell "ps" | Select-String -Pattern "framesync|dcerpcd|rpcd|smbd|nmbd|xrdp"

# Benchmark local SMB3 share enumeration (should be ~0.6s)
C:\platform-tools\adb.exe -s 192.168.0.139:5555 shell "su -c 'chroot /data/local/tmp/alpine /bin/sh -c \"export PATH=/usr/sbin:/usr/bin:/sbin:/bin; time smbclient -L 127.0.0.1 -U tv%x -m SMB3\"'"

# Check GlassHomeSync events & relay output
C:\platform-tools\adb.exe -s 192.168.0.139:5555 shell "tail -n 25 /sdcard/Android/data/au.glasshome.framesync/files/events.log"
C:\platform-tools\adb.exe -s 192.168.0.139:5555 shell "cat /sdcard/Android/data/au.glasshome.framesync/files/shell_output.txt"
```

### Push Updated `diag.sh` to Frameo Relay
```powershell
C:\platform-tools\adb.exe -s 192.168.0.139:5555 push "c:\Users\ZakMasters\OneDrive - NEW SCHOOL OF ARTS NEIGHBOURHOOD HOUSE INC\Desktop\Glass Home TV\diag.sh" /sdcard/Android/data/au.glasshome.framesync/files/diag.sh
```

---

## 8. Hard Technical Constraints & Standing Rules

- **TV Node Runtime (`lwnode` v4.4.3):** All `glass-home/app/service/*.js` code must stay strictly ES5 / Node 12-lint clean (`node dev/lint-node12.js`). Never use `const`/`let`/arrow functions/optional chaining/`fs.promises`/`fetch` in service code. Never call `child_process.exec` on the TV (crashes `lwnode`); use `process.kill(pid, 'SIGKILL')` (signal name string, not numeric `9`).
- **TV Browser Engine (Tizen 5.5 / Chrome 69):** Never use CSS `inset` or flex `gap` in `app/css/tv.css` (use margins on flex rows and keep `grid-gap` before `gap` on CSS grid).
- **TV Read-Only RootFS & UEP:** Root FS is read-only VDFS; only `/opt` and `/run` (tmpfs) are writable. Tizen UEP blocks direct `/bin/sh /opt/script.sh` execution — pipe via `cat /opt/script.sh | /bin/sh`. Tizen systemd ignores `.service` files placed in `/opt/usr/share/systemd/system/`.
- **Frameo Android 6 Quirks:**
  - Use `/system/bin/install-recovery.sh` (not `/system/etc/install-recovery.sh`) for boot hooks.
  - Always check `[ -x "$ROOT/bin/busybox" ]` (not symlink `$ROOT/bin/sh`) from outside the chroot.
  - Never use Android toybox `sed -i` on complex shell scripts — push complete LF-normalized files instead.
  - Always wait for NTP clock sync (`year >= 2025`) before starting Samba daemons so the May 2021 RTC jump does not expire `tevent` timers.
- **Line Endings & Encoding:** Always write Unix shell scripts (`diag.sh`, `setup_frameo.sh`, `alpine-boot.sh`) as **UTF-8 without BOM and LF (`\n`)** line endings.
- **Standing User Rules:**
  - Never turn off network debugging (Developer Mode) on the TV.
  - Never turn on the webcam without asking.
  - Never modify SmartThings rules without explicit permission.
  - Never enter passwords on the user's behalf (user enters Reolink / Remote PC credentials directly).
  - Never request or transmit a Spotify Client Secret.
  - Get explicit user approval (name, source, size) before downloading new binaries/packages.
