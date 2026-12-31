#!/bin/sh
# Glass Home TV v4 — boot persistence + CSFS interceptor + agent
# Triggered via CIFS credential injection (mount.smb.sh → bash -c)
# TV: Samsung UA75TU8000WXXY, Tizen 5.5, IP 192.168.0.122
# Frameo relay: 192.168.0.139:18080
#
# v4 FIXES (2026-12-23):
#   - /etc/ is READ-ONLY VDFS — agent service was silently failing to persist
#   - Now uses /run/systemd/system/ (volatile but in systemd's UnitPath)
#   - GlassHome1.GlassHome app_onboot set to true (was false, only Photos had it)
#   - Home key: stock CSFS row + root interceptor (proven path; direct routing to
#     GlassHome1 was tested and does nothing — csfs keygrab wins at compositor level)
#   - SMACK persistent writes only to /opt/etc/ (not /etc/ which is read-only)
#   - Interceptor runs as systemd service in /run (Restart=always) — primary Home path
#   - Scatter test reports what persists vs what's volatile
#
# PERSISTENCE MAP:
#   PERSISTS (/opt): key_filter DB, app_onboot DB, scripts, vconftool, sentinels
#   VOLATILE (/run): systemd services, runtime masks, SMACK kernel rules
#   READ-ONLY (/etc): CANNOT WRITE — all /etc writes silently fail on VDFS
#
# UEP bypass: all script execution via cat-pipe, never direct /bin/sh <file>.

# --- SELF-BACKGROUND: fork into detached process, exit foreground ---
# The CIFS password payload runs us via `. /tmp/xNNN` SOURCED inside mount.smb.sh's
# bash. When mount.smb.sh's timeout fires it kills its children, so we re-exec the
# real work in a setsid-detached shell and let the foreground return immediately.
#
# Two traps this block previously fell into (both fixed here):
#   1. When a file is sourced with `.`, $0 is the PARENT shell (/bin/bash), NOT this
#      file. `cp "$0"` copied the bash ELF binary. $BASH_SOURCE holds the real path.
#   2. `/bin/sh <file>` is direct file execution, which Tizen's UEP blocks (and it
#      cannot run an ELF as a script anyway). We cat-pipe the script into the shell.
PATH=${PATH:-/usr/sbin:/usr/bin:/sbin:/bin}
export PATH

if [ "${GH_BG:-}" != "1" ]; then
    SELF="${BASH_SOURCE:-$0}"
    # Only self-fork if we can read our own source AND it is a real script (shebang),
    # never an ELF — guards against $0/BASH_SOURCE resolving to the shell binary.
    if [ -n "$SELF" ] && head -n 1 "$SELF" 2>/dev/null | grep -q '^#!'; then
        if cp "$SELF" /tmp/.gh-boot-worker 2>/dev/null; then
            GH_BG=1
            export GH_BG
            # UEP-safe detach: cat-pipe into a setsid-detached shell (never /bin/sh <file>).
            setsid /bin/sh -c 'cat /tmp/.gh-boot-worker | /bin/sh' </dev/null >/dev/null 2>&1 &
            exit 0
        fi
    fi
    # Could not resolve or copy our own source as a script — run inline instead of exiting
    # silently. Degraded (killable when mount.smb.sh times out) but still does the work.
    GH_BG=1
    export GH_BG
fi

set -u
umask 022

BASE=http://192.168.0.139:18080
D=/opt/usr/share/glasshome
APPDIR=/opt/usr/apps/GlassHome1/res/wgt
STAGING=/home/owner/share/tmp/sdk_tools
LOG="$D/boot.log"
BOOT_MARKER="$D/boot-marker"
TRY="$D/tries"
ENABLE="$D/enable"
STATUS=""

log() {
    [ -d "$D" ] || return 0
    printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)" "$*" \
        >>"$LOG" 2>/dev/null || true
}

checkpoint() {
    /usr/bin/curl -s -X POST --connect-timeout 3 --max-time 3 "$BASE/output" --data-binary "CHECKPOINT: $1 $(date)" 2>/dev/null || true
}

report() {
    /usr/bin/curl -s -X POST --connect-timeout 3 --max-time 5 "$BASE/output" --data-binary "$STATUS" 2>/dev/null || true
}

# --- Atomic boot guard (fixed: stale lock from killed runs) ---
LOCK=/tmp/.glasshome-boot-lock
if ! mkdir "$LOCK" 2>/dev/null; then
    # Lock exists — check if it's stale (from a killed previous run)
    LOCK_AGE=""
    if [ -f "$LOCK/.pid" ]; then
        OLD_PID=$(cat "$LOCK/.pid" 2>/dev/null)
        if [ -n "$OLD_PID" ] && ! kill -0 "$OLD_PID" 2>/dev/null; then
            # Previous holder is dead — stale lock
            rm -rf "$LOCK" 2>/dev/null || true
            mkdir "$LOCK" 2>/dev/null || exit 0
        else
            exit 0
        fi
    elif [ -f "$BOOT_MARKER" ]; then
        MARKER_UP=$(tail -1 "$BOOT_MARKER" 2>/dev/null | sed -n 's/.*uptime=\([0-9][0-9]*\).*/\1/p')
        NOW_UP=$(cut -d. -f1 /proc/uptime 2>/dev/null || echo 0)
        if [ -n "$MARKER_UP" ] && [ "$NOW_UP" -gt $((MARKER_UP + 60)) ] 2>/dev/null; then
            rm -rf "$LOCK" 2>/dev/null || true
            mkdir "$LOCK" 2>/dev/null || exit 0
        else
            exit 0
        fi
    else
        # No PID file yet and no boot marker — brief grace period in case holder is writing .pid
        sleep 1
        if [ -f "$LOCK/.pid" ]; then
            OLD_PID=$(cat "$LOCK/.pid" 2>/dev/null)
            if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
                exit 0
            fi
        fi
        # Stale from killed run. Clear it.
        rm -rf "$LOCK" 2>/dev/null || true
        mkdir "$LOCK" 2>/dev/null || exit 0
    fi
fi
echo $$ > "$LOCK/.pid" 2>/dev/null

# --- Enable file guard ---
# Touch /opt/usr/share/glasshome/enable to arm. Remove to disable without
# deleting any files. First boot after trigger creates it automatically.
if [ ! -d "$D" ]; then
    waited=0
    while [ ! -d /opt/usr ] && [ "$waited" -lt 120 ]; do
        sleep 5
        waited=$((waited + 5))
    done
    if [ ! -d /opt/usr ]; then
        rm -rf "$LOCK" 2>/dev/null || true
        exit 0
    fi
    mkdir -p "$D" 2>/dev/null
fi

if [ ! -f "$ENABLE" ]; then
    if [ ! -f "$BOOT_MARKER" ]; then
        : >"$ENABLE" 2>/dev/null
        log "first boot — enable file created"
    else
        log "enable file absent — hook disabled (touch $ENABLE to re-arm)"
        rm -rf "$LOCK" 2>/dev/null || true
        exit 0
    fi
fi

# --- Try counter (from upstream pattern) ---
# Three boots that never reach the success marker and we stop, so a broken
# hook cannot loop the TV forever. Reset to 3 at every successful run.
tries=$(cat "$TRY" 2>/dev/null || echo 3)
case "$tries" in ''|*[!0-9]*) tries=3 ;; esac
if [ "$tries" -le 0 ]; then
    log "try counter exhausted — hook disabled until $TRY is reset"
    STATUS="TRIES_EXHAUSTED"
    report
    rm -rf "$LOCK" 2>/dev/null || true
    exit 0
fi
printf '%s\n' "$((tries - 1))" >"$TRY" 2>/dev/null || true
sync 2>/dev/null || true
log "boot hook starting (tries=$tries)"

# --- Wait for /opt data volume ---
waited=0
while [ ! -d /opt/usr/apps ] && [ "$waited" -lt 120 ]; do
    sleep 5
    waited=$((waited + 5))
done
if [ ! -d /opt/usr/apps ]; then
    log "gave up waiting for /opt/usr/apps after ${waited}s"
    # Transient (volume not mounted yet), not a broken hook: give the try back so
    # a few slow boots in a row can't permanently exhaust the counter.
    printf '%s\n' "$tries" >"$TRY" 2>/dev/null || true
    sync 2>/dev/null || true
    rm -rf "$LOCK" 2>/dev/null || true
    exit 0
fi

# --- Kill previous instances from a prior trigger ---
kill $(cat /tmp/.agent_pid 2>/dev/null) 2>/dev/null || true
kill $(cat /tmp/.interceptor_pid 2>/dev/null) 2>/dev/null || true
systemctl stop glasshome-agent.service 2>/dev/null || true
systemctl stop glasshome-interceptor.service 2>/dev/null || true
rm -f /opt/glasshome-agent.sh /opt/glasshome_boot.sh /opt/debloat.sh 2>/dev/null

# --- Glass Home as first screen ---
vconftool set -f -t string db/first_screen/type GlassHome1.GlassHome 2>/dev/null
vconftool set -f -t int db/menu/smart_hub/ontvsetting/auto_start 1 2>/dev/null
vconftool set -f -t bool db/menu/autorun_tv_plus 0 2>/dev/null
vconftool set -f -t bool db/si_service/voice_recog_enable 0 2>/dev/null
vconftool set -f -t bool db/multi-assistant/prelaunch_mode 0 2>/dev/null

# --- Home key routing ---
# STRATEGY: PROVEN interceptor path, not direct routing.
# CSFS holds the XF86Home keygrab at the compositor level, BELOW amd/key_filter, so
# pressing Home always launches csfs.dll regardless of what key_filter says. Routing
# key_filter to GlassHome1 was tested on this TU8000 and "does nothing" — Glass Home
# has no keygrab/partial-UI, and csfs.dll still draws over it. (See project memory:
# tv-home-button-fix.) The reliable mechanism, confirmed live in the 08:20 fs-dump,
# is: keep CSFS as the stock XF86Home handler, let the root interceptor catch csfs.dll
# the instant it launches, kill it before it draws, and launch Glass Home in band mode.
#
# Safe degradation: if the interceptor is ever down, Home falls back to Samsung Smart
# Hub (stock behaviour) — never a dead/bricked Home key. The Node.js interceptor in
# server.js is a third layer when root/SMACK is unavailable.
#
# Preserve factory long-press rows; set the stock CSFS short-press row (idempotent).
sqlite3 -cmd ".timeout 3000" /opt/dbspace/.app-context.db \
    "PRAGMA journal_mode=PERSIST;
     BEGIN IMMEDIATE;
     DELETE FROM key_filter WHERE key='XF86Home' AND (longpress='' OR longpress IS NULL);
     INSERT INTO key_filter (appid, key, longpress, override, on_selector, request, target_selector, args)
       VALUES ('com.samsung.tv.csfs', 'XF86Home', '', '', '', 'launch', 'package:com.samsung.tv.csfs', 'entry_point:smarthub_key');
     COMMIT;" 2>/dev/null
vconftool set -f -t int memory/appfw/app_context_db_change 1 2>/dev/null
log "Home key: CSFS stock row + root interceptor (proven path, matches 08:20 dump)"

# --- Persistence: auto-start BOTH GlassHome1.GlassHome and GlassHome1.Photos ---
# fs-dump shows GlassHome1.GlassHome|false|false — main app doesn't auto-start!
# GlassHome1.Photos|true|true — only Photos was set. Fix both.
for pkgdb in /opt/dbspace/user/5001/.pkgmgr_parser.db /opt/dbspace/.pkgmgr_parser.db; do
    [ -f "$pkgdb" ] && sqlite3 -cmd ".timeout 3000" "$pkgdb" \
        "PRAGMA journal_mode=PERSIST;
         UPDATE package_app_info SET app_onboot='true', app_autorestart='true' WHERE app_id='GlassHome1.Photos';
         UPDATE package_app_info SET app_onboot='true', app_autorestart='true' WHERE app_id='GlassHome1.GlassHome';" 2>/dev/null
done

# --- SMACK rules: volatile (immediate) + persistent (survives reboot) ---
if [ -w /sys/fs/smackfs/load2 ]; then
    for subj in "_" "System" "System::Privileged" "User::Pkg::com.samsung.tv.csfs"; do
        printf '%s %s rwxat\n' "User::Pkg::GlassHome1" "$subj" > /sys/fs/smackfs/load2 2>/dev/null
        printf '%s %s rwxat\n' "$subj" "User::Pkg::GlassHome1" > /sys/fs/smackfs/load2 2>/dev/null
    done
    log "SMACK rules loaded (kernel)"
fi
# Persistent SMACK policy attempt — /etc/smack/ is read-only VDFS (confirmed),
# so only /opt/etc/smack/ can be written. smack-utils MAY read from /opt/etc/ on
# some firmware; if not, the volatile kernel rules above still work this boot.
SMACK_WRITTEN=""
for smdir in /opt/etc/smack/accesses2.d /opt/etc/smack/accesses.d; do
    mkdir -p "$smdir" 2>/dev/null
    if [ -d "$smdir" ]; then
        cat > "$smdir/glasshome" <<'SMACK_P'
User::Pkg::GlassHome1 _ rwxat
_ User::Pkg::GlassHome1 rwxat
User::Pkg::GlassHome1 System rwxat
System User::Pkg::GlassHome1 rwxat
User::Pkg::GlassHome1 System::Privileged rwxat
System::Privileged User::Pkg::GlassHome1 rwxat
User::Pkg::GlassHome1 User::Pkg::com.samsung.tv.csfs rwxat
User::Pkg::com.samsung.tv.csfs User::Pkg::GlassHome1 rwxat
SMACK_P
        SMACK_WRITTEN="$smdir"
        log "SMACK policy written to $smdir/glasshome"
        break
    fi
done
[ -z "$SMACK_WRITTEN" ] && log "SMACK persistent write failed — volatile kernel rules only"

# --- Permanent debloat sentinels (survive reboot on /opt) ---
mkdir -p /opt/usr/share/systemd/system 2>/dev/null
for s in pisa-service canalysis-daemon com.samsung.tv.ghdaemon com.samsung.tv.ondevice-voice happycast-service org.tizen.voice-app samsunghealth-service-tv slive-provider-daemon hdmicec-service; do
    touch "/opt/usr/share/systemd/system/$s" 2>/dev/null
done
mkdir -p /opt/etc 2>/dev/null
touch /opt/etc/disable_dlogutil 2>/dev/null

# --- Clean up stale experiments ---
# /opt/usr/share/systemd/system/ is NOT in systemd's UnitPath — services there
# never auto-started. Clean up all glasshome units from wrong locations.
rm -f /opt/usr/share/systemd/system/glasshome-iptables.service \
      /opt/usr/share/systemd/system/glasshome-smack.service \
      /opt/usr/share/systemd/system/glasshome-interceptor.service \
      /opt/usr/share/systemd/system/glasshome-agent.service 2>/dev/null
rm -rf /opt/usr/share/systemd/system/multi-user.target.wants 2>/dev/null
# /etc/ writes also silently failed — clean any ghosts
rm -f /etc/systemd/system/glasshome-agent.service 2>/dev/null

# --- Legacy fallback: redirect old PC relay traffic (.169) to Frameo (.139) ---
iptables -t nat -C OUTPUT -d 192.168.0.169 -p tcp --dport 18080 -j DNAT --to-destination 192.168.0.139:18080 2>/dev/null || \
iptables -t nat -A OUTPUT -d 192.168.0.169 -p tcp --dport 18080 -j DNAT --to-destination 192.168.0.139:18080 2>/dev/null

# --- Runtime masks (re-applied each boot, with retry for early-boot systemd) ---
RUNTIME_MASKS="hdmicec-service.service acr.service acr.path contents-recognition-service.service data-service.service org.tizen.tv.sp-kpi.service kpi-logging.service abnormal_user_behavior.service vision-data-recognition-service.service media-analytics-service.service"
RUNTIME_MASKS="$RUNTIME_MASKS content-grab-service.service org.tizen.tv.tagpro-service-tv.service com.samsung.tv.preview-updater.service org.tizen.content-tiles-provider.service global-notif-service.service ambient-ua-agent.service ua-manager.service context-aware-service.service issue_report_agent.service emergency-log-transmitter.service sct-packet-dump.service scs-agent.service ssc-service.service devicetracker.service"
mask_ok=0
mask_attempt=0
while [ "$mask_attempt" -lt 5 ]; do
    if systemctl mask --runtime $RUNTIME_MASKS >/dev/null 2>&1; then
        mask_ok=1
        break
    fi
    mask_attempt=$((mask_attempt + 1))
    sleep 1
done
if [ "$mask_ok" -eq 1 ]; then
    systemctl stop $RUNTIME_MASKS 2>/dev/null || true
    log "runtime masks applied"
else
    log "runtime masks failed after $mask_attempt attempts"
fi

# --- Deploy staged files only if explicitly requested ---
DEPLOYED=""
if [ -f "$STAGING/.deploy_override" ]; then
    for f in config.js config.xml home.js platform.js; do
        if [ -f "$STAGING/$f" ]; then
            dest="$APPDIR/$f"
            [ "$f" != "config.xml" ] && dest="$APPDIR/js/$f"
            cp "$STAGING/$f" "$dest" 2>/dev/null && DEPLOYED="$DEPLOYED $f"
        fi
    done
    rm -f "$STAGING/.deploy_override" 2>/dev/null
fi

if [ -n "$DEPLOYED" ]; then
    app_launcher -k GlassHome1.GlassHome 2>/dev/null
    sleep 1
    app_launcher -s GlassHome1.GlassHome 2>/dev/null
    STATUS="DEPLOYED:$DEPLOYED "
fi

# --- Write interceptor script to /opt (persists across reboots) ---
cat > /opt/glasshome_interceptor.sh <<'INTERCEPTOR_EOF'
#!/bin/sh
LAST_HOME=0
HOME_SEQ=0
while true; do
  if [ -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt ]; then
    NOW_S=$(date +%s)
    ALLOW_S=$(cat /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null)
    [ -n "$ALLOW_S" ] && [ $((NOW_S - ALLOW_S)) -gt 15 ] && rm -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null
  fi
  pid=""
  for p in $(pgrep -f csfs.dll 2>/dev/null); do pid=$p; break; done
  if [ -n "$pid" ]; then
    if [ -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt ]; then
      while kill -0 $pid 2>/dev/null; do sleep 0.5; done
      rm -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null
    elif tr "\0" " " < /proc/$pid/cmdline 2>/dev/null | grep -q "source_key"; then
      while kill -0 $pid 2>/dev/null; do sleep 0.5; done
    else
      kill -9 $pid 2>/dev/null; killall -9 csfs.dll 2>/dev/null
      UP_CS=$(awk '{printf "%d", $1*100}' /proc/uptime 2>/dev/null)
      NOW_S=$(date +%s)
      if [ -z "$UP_CS" ]; then
        PREV_H=$LAST_HOME; DIFF=$((NOW_S - LAST_HOME)); LAST_HOME=$NOW_S
        MODE=band; [ "$PREV_H" -gt 0 ] && [ "$DIFF" -le 1 ] && { MODE=full; LAST_HOME=0; }
      else
        PREV_H=$LAST_HOME; DIFF=$((UP_CS - LAST_HOME)); LAST_HOME=$UP_CS
        MODE=band; [ "$PREV_H" -gt 0 ] && [ "$DIFF" -le 150 ] && { MODE=full; LAST_HOME=0; }
      fi
      HOME_SEQ=$((HOME_SEQ + 1))
      HP_DIR=/opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome; TOK="$$:$HOME_SEQ"
      printf "%s %s %s\n" "$TOK" "$NOW_S" "$MODE" > "$HP_DIR/home-press.tmp" 2>/dev/null && chmod 644 "$HP_DIR/home-press.tmp" 2>/dev/null && { chsmack -a "_" "$HP_DIR/home-press.tmp" 2>/dev/null || true; } && mv -f "$HP_DIR/home-press.tmp" "$HP_DIR/home-press.txt" 2>/dev/null
      SYNC_KEY=$(cat /opt/usr/apps/GlassHome1/res/wgt/service/sync-key.txt 2>/dev/null)
      /usr/bin/curl -s -X POST -H "X-GH-Sync: $SYNC_KEY" --connect-timeout 1 --max-time 1 "http://127.0.0.1:8090/sync/home-press?mode=$MODE&token=$TOK" >/dev/null 2>&1
      (app_launcher -e GlassHome1.GlassHome >/dev/null 2>&1 || app_launcher -s GlassHome1.GlassHome >/dev/null 2>&1) &
      sleep 0.35
    fi
  fi
  sleep 0.25
done
INTERCEPTOR_EOF

# --- Write agent script to /opt ---
cat > /opt/glasshome_agent.sh <<AGENT_EOF
#!/bin/sh
BASE=$BASE
while true; do
  cmd=\$(/usr/bin/curl -s --connect-timeout 3 --max-time 5 "\$BASE/cmd" 2>/dev/null)
  if [ -n "\$cmd" ]; then
    ( eval "\$cmd" </dev/null > /tmp/.agent_out 2>&1 ) &
    cpid=\$!
    w=0
    while kill -0 \$cpid 2>/dev/null && [ \$w -lt 125 ]; do sleep 0.2; w=\$((w + 1)); done
    if kill -0 \$cpid 2>/dev/null; then kill -9 \$cpid 2>/dev/null; printf "\n[agent: command timed out after 25s]\n" >> /tmp/.agent_out; fi
    wait \$cpid 2>/dev/null
    /usr/bin/curl -s -X POST --max-time 10 "\$BASE/output" --data-binary @/tmp/.agent_out 2>/dev/null
  fi
  sleep 1
done
AGENT_EOF

# --- Systemd units — volatile in /run (the ONLY writable path in systemd's search) ---
# /etc/systemd/system/ is on read-only VDFS — writes silently fail or vanish on reboot.
# /opt/usr/share/systemd/system/ is writable but NOT in systemd's UnitPath.
# /run/systemd/system/ is volatile (tmpfs) but IS in UnitPath — services run this boot.
# Agent must use cat-pipe for UEP bypass.
mkdir -p /run/systemd/system 2>/dev/null

cat > /run/systemd/system/glasshome-agent.service <<'UNIT_EOF'
[Unit]
Description=Glass Home Agent
After=network-online.target

[Service]
Type=simple
OOMScoreAdjust=-500
ExecStart=/bin/sh -c "cat /opt/glasshome_agent.sh | /bin/sh"
Restart=always
RestartSec=10
UNIT_EOF

cat > /run/systemd/system/glasshome-interceptor.service <<'UNIT_EOF'
[Unit]
Description=Glass Home CSFS Interceptor
After=network-online.target

[Service]
Type=simple
ExecStart=/bin/sh -c "cat /opt/glasshome_interceptor.sh | /bin/sh"
Restart=always
RestartSec=5
UNIT_EOF

systemctl daemon-reload 2>/dev/null
systemctl restart glasshome-agent.service 2>/dev/null
systemctl restart glasshome-interceptor.service 2>/dev/null

# --- Home guard (background, self-heal) ---
# CSFS is already the stock Home handler (set above), so Home is never bricked — if
# the interceptor is down, Home just falls back to Smart Hub. This guard is belt-and-
# suspenders: if Glass Home's service never answers within 300s (e.g. a half-applied
# key_filter from an interrupted run), re-assert the stock CSFS short-press row so the
# key_filter is left in a known-good state. In the normal case the ping succeeds and
# this exits immediately, doing nothing.
(
    deadline=300
    waited=0
    while [ "$waited" -lt "$deadline" ]; do
        if /usr/bin/curl -s --connect-timeout 2 --max-time 3 "http://127.0.0.1:8090/sync/ping" >/dev/null 2>&1; then
            exit 0
        fi
        sleep 10
        waited=$((waited + 10))
    done
    # Re-assert the stock CSFS short-press row (idempotent known-good state)
    sqlite3 -cmd ".timeout 3000" /opt/dbspace/.app-context.db \
        "PRAGMA journal_mode=PERSIST;
         BEGIN IMMEDIATE;
         DELETE FROM key_filter WHERE key='XF86Home' AND (longpress='' OR longpress IS NULL);
         INSERT INTO key_filter (appid, key, longpress, override, on_selector, request, target_selector, args)
           VALUES ('com.samsung.tv.csfs', 'XF86Home', '', '', '', 'launch', 'package:com.samsung.tv.csfs', 'entry_point:smarthub_key');
         COMMIT;" 2>/dev/null
    vconftool set -f -t int memory/appfw/app_context_db_change 1 2>/dev/null
    printf '%s home-guard: Glass Home not listening after %ss — CSFS restored as Home handler\n' \
        "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)" "$deadline" \
        >>"$D/boot.log" 2>/dev/null
) &

# --- Boot marker + try counter reset (SUCCESS) ---
mkdir -p "$D" 2>/dev/null
printf '%s uptime=%s uid=%s label=%s tries=%s\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)" \
    "$(cut -d. -f1 /proc/uptime 2>/dev/null || echo unknown)" \
    "$(id -u 2>/dev/null || echo unknown)" \
    "$(cat /proc/self/attr/current 2>/dev/null || echo unknown)" \
    "$tries" \
    >> "$BOOT_MARKER" 2>/dev/null
printf '3\n' >"$TRY" 2>/dev/null || true
log "boot hook completed successfully"

# --- WebSocket remote control: auto-approve known clients ---
# Samsung stores allowed WS clients in /opt/usr/data/channel/. Find and whitelist.
WS_DIR=""
for wsd in /opt/usr/data/channel /opt/usr/data/samsung.remote.control /opt/usr/data/remote; do
    if [ -d "$wsd" ]; then WS_DIR="$wsd"; break; fi
done
if [ -n "$WS_DIR" ]; then
    log "WS whitelist dir: $WS_DIR"
    ls -la "$WS_DIR/" >> "$LOG" 2>&1
fi
# Search more broadly for the WS client DB
for f in $(find /opt/dbspace/ -name "*.db" -exec grep -l "samsung.remote" {} \; 2>/dev/null); do
    log "WS DB candidate: $f"
done
# Dump any config files related to remote control
find /opt/usr/data/ -name "*remote*" -o -name "*channel*" -o -name "*ws*" -o -name "*websocket*" 2>/dev/null | while read -r f; do
    log "WS-related: $f"
done

# --- Filesystem dump: key directories for analysis ---
DUMP="$D/fs-dump.txt"
{
    echo "=== FS DUMP $(date) ==="
    echo "--- /etc/smack/ ---"
    find /etc/smack/ -type f -exec echo "FILE: {}" \; -exec head -20 {} \; 2>/dev/null
    echo "--- /etc/systemd/system/ ---"
    ls -la /etc/systemd/system/ 2>/dev/null
    echo "--- systemd unit paths ---"
    systemctl show --property=UnitPath 2>/dev/null || pkg-config systemd --variable=systemdsystemunitdir 2>/dev/null
    echo "--- active services ---"
    systemctl list-units --type=service --state=active --no-pager 2>/dev/null | head -50
    echo "--- masked services ---"
    systemctl list-unit-files --state=masked --no-pager 2>/dev/null
    echo "--- /opt/dbspace/ databases ---"
    ls -la /opt/dbspace/*.db 2>/dev/null
    echo "--- WebSocket/remote related ---"
    find /opt/ -maxdepth 5 \( -name "*remote*" -o -name "*channel*" -o -name "*websocket*" -o -name "*ws_*" -o -name "*allowed*" -o -name "*whitelist*" \) -ls 2>/dev/null
    echo "--- Remote PC / RDP config ---"
    find /opt/ -maxdepth 5 \( -name "*rdp*" -o -name "*remotepc*" -o -name "*credential*" \) -ls 2>/dev/null
    echo "--- SMACK labels on key files ---"
    ls -laZ /opt/glasshome_*.sh 2>/dev/null
    ls -laZ /run/systemd/system/glasshome* 2>/dev/null
    echo "--- /opt/etc/smack/accesses2.d/ ---"
    ls -la /opt/etc/smack/accesses2.d/ 2>/dev/null
    cat /opt/etc/smack/accesses2.d/glasshome 2>/dev/null
    echo "--- vconftool glasshome ---"
    vconftool get db/first_screen/type 2>&1
    vconftool get db/menu/smart_hub/ontvsetting/auto_start 2>&1
    echo "--- key_filter ---"
    sqlite3 /opt/dbspace/.app-context.db "SELECT * FROM key_filter WHERE key='XF86Home';" 2>/dev/null
    echo "--- pkgmgr GlassHome ---"
    for pkgdb in /opt/dbspace/.pkgmgr_parser.db /opt/dbspace/user/5001/.pkgmgr_parser.db; do
        [ -f "$pkgdb" ] && sqlite3 "$pkgdb" "SELECT app_id,app_onboot,app_autorestart FROM package_app_info WHERE app_id LIKE 'GlassHome%';" 2>/dev/null
    done
    echo "--- boot services search ---"
    find /etc/init.d/ /etc/rc.d/ /etc/rc.local 2>/dev/null -type f -ls
    echo "=== END FS DUMP ==="
} > "$DUMP" 2>&1
log "filesystem dump written to $DUMP"

# --- Report to Frameo relay ---
sleep 3
AGT_STATUS=$(systemctl is-active glasshome-agent.service 2>/dev/null || echo "unknown")
INT_STATUS=$(systemctl is-active glasshome-interceptor.service 2>/dev/null || echo "unknown")
SMACK_P="none"
[ -f /opt/etc/smack/accesses2.d/glasshome ] && SMACK_P="opt" || { [ -f /opt/etc/smack/accesses.d/glasshome ] && SMACK_P="opt-v1"; }
# grep -c prints "0" and exits 1 on no match, so `|| echo 0` would append a second
# line — take the first line only to keep the one-line BOOT_OK report clean.
SMACK_K=$(grep -c "GlassHome1" /sys/fs/smackfs/load2 2>/dev/null | head -n 1)
[ -n "$SMACK_K" ] || SMACK_K=0
BOOTS=$(wc -l < "$BOOT_MARKER" 2>/dev/null || echo 0)
# Check if GlassHome1 app_onboot was set
ONBOOT=$(sqlite3 /opt/dbspace/.pkgmgr_parser.db "SELECT app_onboot FROM package_app_info WHERE app_id='GlassHome1.GlassHome';" 2>/dev/null || echo "?")
# Check key_filter routing
HOMEROUTE=$(sqlite3 /opt/dbspace/.app-context.db "SELECT appid FROM key_filter WHERE key='XF86Home' AND (longpress='' OR longpress IS NULL) LIMIT 1;" 2>/dev/null || echo "?")

STATUS="${STATUS}BOOT_OK $(date) uid=$(id -u) AGT:$AGT_STATUS INT:$INT_STATUS SMACK_K:$SMACK_K SMACK_P:$SMACK_P boots=$BOOTS onboot=$ONBOOT home=$HOMEROUTE"
report

# --- Scatter test: what survives reboot ---
{
    echo "=== SCATTER TEST $(date) ==="
    echo "--- key_filter XF86Home (persists in /opt/dbspace/) ---"
    sqlite3 /opt/dbspace/.app-context.db "SELECT * FROM key_filter WHERE key='XF86Home';" 2>/dev/null
    echo "--- app_onboot (persists in /opt/dbspace/) ---"
    for pkgdb in /opt/dbspace/.pkgmgr_parser.db /opt/dbspace/user/5001/.pkgmgr_parser.db; do
        [ -f "$pkgdb" ] && { echo "$pkgdb:"; sqlite3 "$pkgdb" "SELECT app_id,app_onboot,app_autorestart FROM package_app_info WHERE app_id LIKE 'GlassHome%';" 2>/dev/null; }
    done
    echo "--- SMACK kernel (volatile — lost on reboot) ---"
    cat /sys/fs/smackfs/load2 2>/dev/null | grep "GlassHome1" | head -20
    echo "--- SMACK persistent (/opt/etc/ — may survive) ---"
    ls -la /opt/etc/smack/accesses2.d/glasshome /opt/etc/smack/accesses.d/glasshome 2>/dev/null
    cat /opt/etc/smack/accesses2.d/glasshome 2>/dev/null
    echo "--- systemd services (volatile /run — lost on reboot) ---"
    ls -la /run/systemd/system/glasshome-*.service 2>/dev/null
    systemctl is-active glasshome-agent.service glasshome-interceptor.service 2>/dev/null
    echo "--- scripts on /opt (persist) ---"
    ls -la /opt/glasshome_*.sh 2>/dev/null
    echo "--- vconftool (persists) ---"
    vconftool get db/first_screen/type 2>&1
    echo "--- debloat sentinels (/opt — persist) ---"
    ls /opt/usr/share/systemd/system/ 2>/dev/null | head -20
    echo "--- runtime masks (volatile — lost on reboot) ---"
    systemctl list-unit-files --state=masked --no-pager 2>/dev/null
    echo "=== END SCATTER ==="
} > "$D/scatter-test.txt" 2>&1
log "scatter test written to $D/scatter-test.txt"

# Send the filesystem dump via a second report
sleep 2
/usr/bin/curl -s -X POST --connect-timeout 3 --max-time 30 "$BASE/output" --data-binary @"$DUMP" 2>/dev/null || true
# Send scatter test as third report
sleep 1
/usr/bin/curl -s -X POST --connect-timeout 3 --max-time 15 "$BASE/output" --data-binary @"$D/scatter-test.txt" 2>/dev/null || true
rm -rf "$LOCK" 2>/dev/null || true
exit 0
