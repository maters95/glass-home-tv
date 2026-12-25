# Handover — Independent Review & Fixes (Glass Home TV)

**Date:** 2026-12-25  
**Scope:** Independent audit and bug-fix pass on `diag.sh`, `setup_frameo.sh`, `hotfix_cifs.sh`, `deploy.ps1`, `diag_frameo.sh`, and interceptor-chain integration (`server.js`).

---

## Fixes Applied

### 1. `diag.sh`
- **Early `PATH` initialization (before self-backgrounding):** Moved `PATH=${PATH:-/usr/sbin:/usr/bin:/sbin:/bin}; export PATH` above the `GH_BG` self-fork block. Previously `setsid` ran before `PATH` was initialized, risking a silent `exit 0` under `mount.smb.sh`'s `env -i` environment.
- **Gated self-fork `exit 0` on `cp` success:** Changed `cp "$SELF" /tmp/.gh-boot-worker 2>/dev/null || true` to `if cp "$SELF" /tmp/.gh-boot-worker 2>/dev/null; then ... exit 0; fi` so a failed copy falls through to the inline fallback instead of executing a stale worker or exiting silently.
- **Closed lock-file TOCTOU & added normal-exit cleanup:** Added a 1s grace re-check for `$LOCK/.pid` in the `else` branch before treating `$LOCK` as stale, and added `rm -rf "$LOCK" 2>/dev/null || true` before the final `exit 0`.
- **Atomic `sqlite3` `key_filter` updates:** Wrapped `DELETE` + `INSERT` in `BEGIN IMMEDIATE; ... COMMIT;` in both the main setup block and the 300s home guard.
- **Strict IPC write chaining:** Changed `;` to `&&` between `chmod 644`, `chsmack -a "_"` (with `|| true`), and `mv -f` when writing `home-press.txt` so `mv` never runs if `printf` fails.
- **Updated FS dump paths:** Fixed the FS dump to inspect `/run/systemd/system/glasshome*` and `/opt/etc/smack/accesses2.d/glasshome` instead of `/etc/`.

### 2. `setup_frameo.sh`
- **Idempotent chroot bind mounts (Step 5):** Guarded `mount` calls with `grep -q ... /proc/mounts ||` so re-running under `set -e` does not abort if mounts already exist.
- **Stale-lock recovery in `alpine-boot.sh`:** Added `.pid` + `kill -0` stale-lock detection to both `/data/local/tmp/.alpine-boot.lock` and `/data/local/tmp/.alpine-watchdog.lock` so a `SIGKILL` or power cut cannot leave a persistent lock in `/data/local/tmp/` across Android reboots.
- **Watchdog parity:** Removed `pidof nmbd` from the watchdog's critical-service check so it matches the startup check (`samba-dcerpcd`, `smbd`, `xrdp-sesman`, `xrdp`).

### 3. `hotfix_cifs.sh`
- Fixed comment on line 8 (`/tmp/x` → `/tmp/x$$`) to match lines 17 and 58.
- Changed `smbpasswd -L -s tv` → `smbpasswd -L -s -a tv` so it works even if `tv` is not yet in passdb.
- Changed Android toybox `sed -i` → `chroot "$ROOT" /bin/sed -i` for `xrdp.ini`.

### 4. `deploy.ps1`
- Added an explicit guard throwing if `$env:TV_IP` is unset after sourcing `tizen-env.ps1`.
- Replaced hardcoded `'192\.168\.0\.122'` in `sdb devices` matching with `[regex]::Escape($env:TV_IP)`.

---

## Verification Results

- `deploy.ps1`: PowerShell parser check (`[System.Management.Automation.Language.Parser]::ParseFile`) → **0 parse errors**.
- `diag.sh`, `setup_frameo.sh`, `hotfix_cifs.sh`: `bash -n` syntax check → **exit 0** on all three; **0 CRLF** line endings.

---

## Open Items / Notes for Next Agent

1. **`diag_frameo.sh` (unmodified):** This file is an older v3 TV boot script (writes units to `/opt/usr/share/systemd/system/`), not a Frameo diagnostic script. Consider deleting or archiving it so it isn't confused with Frameo tooling.
2. **Deploy & physical TV test:** Push the updated `diag.sh` to the Frameo relay (`/sdcard/Android/data/au.glasshome.framesync/files/diag.sh`) and re-run `setup_frameo.sh` (or reboot Frameo) to pick up the `alpine-boot.sh` lock fixes, then verify `BOOT_OK` and `scatter-test.txt` on the next TV reboot.
3. **Interceptor Layer 2 (`server.js` `intTick()`):** Confirmed safe against `EPERM` loops (`intLastCsfsPid` dedupe), but Layer 2 can only kill `csfs.dll` when SMACK rules (`User::Pkg::GlassHome1 <-> User::Pkg::com.samsung.tv.csfs`) are loaded. If `/opt/etc/smack/accesses2.d/glasshome` does not persist across non-CIFS reboots, Home falls back to Layer 3 (stock Smart Hub) whenever Layer 1 is absent.
4. **LAN exposure (accepted/by-design for home LAN):** Frameo's `smb.conf` (`NT1`, `lanman auth = yes`, `null passwords = yes`, `map to guest = Bad Password`), `xrdp-sesman` (`pam_permit.so`), and the TV agent's plaintext `http://192.168.0.139:18080/cmd` poll are unauthenticated on the local LAN.
