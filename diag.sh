#!/bin/sh
# Glass Home TV — boot persistence + CSFS interceptor + agent
# Triggered via CIFS credential injection (mount.smb.sh → bash -c)
# TV: Samsung UA75TU8000WXXY, Tizen 5.5, IP 192.168.0.122
# Frameo relay: 192.168.0.139:18080
BASE=http://192.168.0.139:18080
APPDIR=/opt/usr/apps/GlassHome1/res/wgt
STAGING=/home/owner/share/tmp/sdk_tools
STATUS=""
BOOT_MARKER=/opt/usr/share/glasshome/boot-marker

report() {
    /usr/bin/curl -s -X POST --max-time 5 "$BASE/output" --data-binary "$STATUS" 2>/dev/null
}

# --- Atomic boot guard (from upstream tiz0wn pattern) ---
# mount.smb.sh can fire multiple times per boot; mkdir is atomic and idempotent.
# /tmp is tmpfs so a real power cycle clears the lock automatically.
LOCK=/tmp/.glasshome-boot-lock
if ! mkdir "$LOCK" 2>/dev/null; then
    MARKER_UP=$(tail -1 "$BOOT_MARKER" 2>/dev/null | sed -n 's/.*uptime=\([0-9]*\).*/\1/p')
    NOW_UP=$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null)
    if [ -n "$MARKER_UP" ] && [ -n "$NOW_UP" ] && [ $((NOW_UP - MARKER_UP)) -gt 60 ]; then
        rm -rf "$LOCK" 2>/dev/null
        mkdir "$LOCK" 2>/dev/null || exit 0
    else
        exit 0
    fi
fi

# --- Boot marker (diagnostic breadcrumb, persists on /opt) ---
mkdir -p "$(dirname "$BOOT_MARKER")" 2>/dev/null
printf '%s uptime=%s uid=%s label=%s\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date)" \
    "$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null)" \
    "$(id -u 2>/dev/null)" \
    "$(cat /proc/self/attr/current 2>/dev/null)" \
    >> "$BOOT_MARKER" 2>/dev/null

# Kill any previous instances from a prior trigger
kill $(cat /tmp/.agent_pid 2>/dev/null) 2>/dev/null
kill $(cat /tmp/.interceptor_pid 2>/dev/null) 2>/dev/null
systemctl stop glasshome-agent.service 2>/dev/null
systemctl stop glasshome-interceptor.service 2>/dev/null
rm -f /opt/glasshome-agent.sh /opt/glasshome_boot.sh /opt/debloat.sh 2>/dev/null

# --- Glass Home as first screen ---
vconftool set -f -t string db/first_screen/type GlassHome1.GlassHome 2>/dev/null
vconftool set -f -t int db/menu/smart_hub/ontvsetting/auto_start 1 2>/dev/null
vconftool set -f -t bool db/menu/autorun_tv_plus 0 2>/dev/null
vconftool set -f -t bool db/si_service/voice_recog_enable 0 2>/dev/null
vconftool set -f -t bool db/multi-assistant/prelaunch_mode 0 2>/dev/null

# --- Home key: keep CSFS as short-press handler without deleting factory long-press rows ---
sqlite3 -cmd ".timeout 3000" /opt/dbspace/.app-context.db "PRAGMA journal_mode=PERSIST; DELETE FROM key_filter WHERE key='XF86Home' AND (longpress='' OR longpress IS NULL) AND appid!='com.samsung.tv.csfs'; UPDATE key_filter SET request='launch', target_selector='package:com.samsung.tv.csfs', args='entry_point:smarthub_key' WHERE appid='com.samsung.tv.csfs' AND key='XF86Home' AND (longpress='' OR longpress IS NULL); INSERT INTO key_filter (appid, key, longpress, override, on_selector, request, target_selector, args) SELECT 'com.samsung.tv.csfs', 'XF86Home', '', '', '', 'launch', 'package:com.samsung.tv.csfs', 'entry_point:smarthub_key' WHERE NOT EXISTS (SELECT 1 FROM key_filter WHERE appid='com.samsung.tv.csfs' AND key='XF86Home' AND (longpress='' OR longpress IS NULL));" 2>/dev/null
vconftool set -f -t int memory/appfw/app_context_db_change 1 2>/dev/null

# --- Persistence: GlassHome1.Photos auto-starts on boot via app-boot-manager ---
# Sideloaded user apps live in /opt/dbspace/user/5001/.pkgmgr_parser.db (re-apply after tizen install).
for pkgdb in /opt/dbspace/user/5001/.pkgmgr_parser.db /opt/dbspace/.pkgmgr_parser.db; do
    [ -f "$pkgdb" ] && sqlite3 -cmd ".timeout 3000" "$pkgdb" "PRAGMA journal_mode=PERSIST; UPDATE package_app_info SET app_onboot='true', app_autorestart='true' WHERE app_id='GlassHome1.Photos';" 2>/dev/null
done

# --- SMACK rules: let GlassHome1 read CSFS proc entries and talk bidirectionally with root/systemd over loopback ---
if [ -w /sys/fs/smackfs/load2 ]; then
    for subj in "_" "System" "System::Privileged" "User::Pkg::com.samsung.tv.csfs"; do
        printf '%s %s rwxat\n' "User::Pkg::GlassHome1" "$subj" > /sys/fs/smackfs/load2 2>/dev/null
        printf '%s %s rwxat\n' "$subj" "User::Pkg::GlassHome1" > /sys/fs/smackfs/load2 2>/dev/null
    done
fi

# --- Permanent debloat sentinels (survive reboot on /opt) ---
mkdir -p /opt/usr/share/systemd/system 2>/dev/null
for s in pisa-service canalysis-daemon com.samsung.tv.ghdaemon com.samsung.tv.ondevice-voice happycast-service org.tizen.voice-app samsunghealth-service-tv slive-provider-daemon hdmicec-service; do
    touch "/opt/usr/share/systemd/system/$s" 2>/dev/null
done
mkdir -p /opt/etc 2>/dev/null
touch /opt/etc/disable_dlogutil 2>/dev/null

# --- Clean up stale /opt systemd unit experiments (Tizen systemd ignores /opt units) ---
rm -f /opt/usr/share/systemd/system/glasshome-iptables.service \
      /opt/usr/share/systemd/system/glasshome-smack.service \
      /opt/usr/share/systemd/system/glasshome-interceptor.service \
      /opt/usr/share/systemd/system/glasshome-agent.service 2>/dev/null
rm -rf /opt/usr/share/systemd/system/multi-user.target.wants 2>/dev/null

# --- Legacy fallback: redirect any old PC relay traffic (.169:18080) to Frameo (.139:18080) ---
iptables -t nat -C OUTPUT -d 192.168.0.169 -p tcp --dport 18080 -j DNAT --to-destination 192.168.0.139:18080 2>/dev/null || \
iptables -t nat -A OUTPUT -d 192.168.0.169 -p tcp --dport 18080 -j DNAT --to-destination 192.168.0.139:18080 2>/dev/null

# --- Disable HDMI-CEC auto-switching (prevents HDMI taking over Glass Home) ---
systemctl mask --runtime hdmicec-service.service 2>/dev/null
systemctl stop hdmicec-service.service 2>/dev/null

# --- Runtime masks (no sentinel support, re-applied each boot) ---
RUNTIME_MASKS="acr.service acr.path contents-recognition-service.service data-service.service org.tizen.tv.sp-kpi.service kpi-logging.service abnormal_user_behavior.service vision-data-recognition-service.service media-analytics-service.service"
# Added 2026-12-22: net-new ACR/ads/telemetry units from the firmware-dump debloat analysis (see TV-DEBLOAT-CANDIDATES.md).
# Runtime-masked (not sentinels) because the Samsung sentinel mechanism isn't confirmed for these; systemctl mask works on any unit.
# Note: scs-agent/ssc-service touch Samsung-account sync and devicetracker is tracking — the only med-risk ones here; the rest are low/low-med.
RUNTIME_MASKS="$RUNTIME_MASKS content-grab-service.service org.tizen.tv.tagpro-service-tv.service com.samsung.tv.preview-updater.service org.tizen.content-tiles-provider.service global-notif-service.service ambient-ua-agent.service ua-manager.service context-aware-service.service issue_report_agent.service emergency-log-transmitter.service sct-packet-dump.service scs-agent.service ssc-service.service devicetracker.service"
systemctl mask --runtime $RUNTIME_MASKS 2>/dev/null
systemctl stop $RUNTIME_MASKS 2>/dev/null

# --- Deploy staged files only if explicitly requested via .deploy_override ---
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

# If config was deployed, restart Glass Home to pick up changes
if [ -n "$DEPLOYED" ]; then
    app_launcher -k GlassHome1.GlassHome 2>/dev/null
    sleep 1
    app_launcher -s GlassHome1.GlassHome 2>/dev/null
    STATUS="DEPLOYED:$DEPLOYED "
fi

# --- Write interceptor script to /opt (persists across reboots) ---
: > /opt/glasshome_interceptor.sh
for line in \
  '#!/bin/sh' \
  'LAST_HOME=0' \
  'HOME_SEQ=0' \
  'while true; do' \
  '  if [ -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt ]; then' \
  '    NOW_S=$(date +%s)' \
  '    ALLOW_S=$(cat /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null)' \
  '    [ -n "$ALLOW_S" ] && [ $((NOW_S - ALLOW_S)) -gt 15 ] && rm -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null' \
  '  fi' \
  '  pid=""' \
  '  for p in $(pgrep -f csfs.dll 2>/dev/null); do pid=$p; break; done' \
  '  if [ -n "$pid" ]; then' \
  '    if [ -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt ]; then' \
  '      while kill -0 $pid 2>/dev/null; do sleep 0.5; done' \
  '      rm -f /opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome/allow-csfs.txt 2>/dev/null' \
  '    elif tr "\0" " " < /proc/$pid/cmdline 2>/dev/null | grep -q "source_key"; then' \
  '      while kill -0 $pid 2>/dev/null; do sleep 0.5; done' \
  '    else' \
  '      kill -9 $pid 2>/dev/null; killall -9 csfs.dll 2>/dev/null' \
  '      UP_CS=$(awk '\''{printf "%d", $1*100}'\'' /proc/uptime 2>/dev/null)' \
  '      NOW_S=$(date +%s)' \
  '      if [ -z "$UP_CS" ]; then PREV_H=$LAST_HOME; DIFF=$((NOW_S - LAST_HOME)); LAST_HOME=$NOW_S; MODE=band; [ "$PREV_H" -gt 0 ] && [ "$DIFF" -le 1 ] && { MODE=full; LAST_HOME=0; }' \
  '      else PREV_H=$LAST_HOME; DIFF=$((UP_CS - LAST_HOME)); LAST_HOME=$UP_CS; MODE=band; [ "$PREV_H" -gt 0 ] && [ "$DIFF" -le 150 ] && { MODE=full; LAST_HOME=0; }; fi' \
  '      HOME_SEQ=$((HOME_SEQ + 1))' \
  '      HP_DIR=/opt/usr/home/owner/apps_rw/GlassHome1/data/glasshome; TOK="$$:$HOME_SEQ"' \
  '      printf "%s %s %s\n" "$TOK" "$NOW_S" "$MODE" > "$HP_DIR/home-press.tmp" 2>/dev/null && chmod 644 "$HP_DIR/home-press.tmp" 2>/dev/null; chsmack -a "_" "$HP_DIR/home-press.tmp" 2>/dev/null; mv -f "$HP_DIR/home-press.tmp" "$HP_DIR/home-press.txt" 2>/dev/null' \
  '      SYNC_KEY=$(cat /opt/usr/apps/GlassHome1/res/wgt/service/sync-key.txt 2>/dev/null)' \
  '      /usr/bin/curl -s -X POST -H "X-GH-Sync: $SYNC_KEY" --connect-timeout 1 --max-time 1 "http://127.0.0.1:8090/sync/home-press?mode=$MODE&token=$TOK" >/dev/null 2>&1' \
  '      (app_launcher -e GlassHome1.GlassHome >/dev/null 2>&1 || app_launcher -s GlassHome1.GlassHome >/dev/null 2>&1) &' \
  '      sleep 0.35' \
  '    fi' \
  '  fi' \
  '  sleep 0.25' \
  'done'
do
  printf '%s\n' "$line" >> /opt/glasshome_interceptor.sh
done

# --- Write agent script to /opt ---
: > /opt/glasshome_agent.sh
printf '%s\n' '#!/bin/sh' "BASE=$BASE" >> /opt/glasshome_agent.sh
for line in \
  'while true; do' \
  '  cmd=$(/usr/bin/curl -s --connect-timeout 3 --max-time 5 "$BASE/cmd" 2>/dev/null)' \
  '  if [ -n "$cmd" ]; then' \
  '    ( eval "$cmd" </dev/null > /tmp/.agent_out 2>&1 ) &' \
  '    cpid=$!' \
  '    w=0' \
  '    while kill -0 $cpid 2>/dev/null && [ $w -lt 125 ]; do sleep 0.2; w=$((w + 1)); done' \
  '    if kill -0 $cpid 2>/dev/null; then kill -9 $cpid 2>/dev/null; printf "\n[agent: command timed out after 25s]\n" >> /tmp/.agent_out; fi' \
  '    wait $cpid 2>/dev/null' \
  '    /usr/bin/curl -s -X POST --max-time 10 "$BASE/output" --data-binary @/tmp/.agent_out 2>/dev/null' \
  '  fi' \
  '  sleep 1' \
  'done'
do
  printf '%s\n' "$line" >> /opt/glasshome_agent.sh
done

# --- Systemd units (in /run tmpfs, recreated each boot) ---
echo '[Unit]' > /run/systemd/system/glasshome-interceptor.service
echo 'Description=Glass Home CSFS Interceptor' >> /run/systemd/system/glasshome-interceptor.service
echo 'After=multi-user.target' >> /run/systemd/system/glasshome-interceptor.service
echo '[Service]' >> /run/systemd/system/glasshome-interceptor.service
echo 'Type=simple' >> /run/systemd/system/glasshome-interceptor.service
echo 'OOMScoreAdjust=-500' >> /run/systemd/system/glasshome-interceptor.service
echo 'ExecStart=/bin/sh -c "cat /opt/glasshome_interceptor.sh | /bin/sh"' >> /run/systemd/system/glasshome-interceptor.service
echo 'Restart=always' >> /run/systemd/system/glasshome-interceptor.service
echo 'RestartSec=5' >> /run/systemd/system/glasshome-interceptor.service

echo '[Unit]' > /run/systemd/system/glasshome-agent.service
echo 'Description=Glass Home Agent' >> /run/systemd/system/glasshome-agent.service
echo 'After=network-online.target' >> /run/systemd/system/glasshome-agent.service
echo '[Service]' >> /run/systemd/system/glasshome-agent.service
echo 'Type=simple' >> /run/systemd/system/glasshome-agent.service
echo 'OOMScoreAdjust=-500' >> /run/systemd/system/glasshome-agent.service
echo 'ExecStart=/bin/sh -c "cat /opt/glasshome_agent.sh | /bin/sh"' >> /run/systemd/system/glasshome-agent.service
echo 'Restart=always' >> /run/systemd/system/glasshome-agent.service
echo 'RestartSec=10' >> /run/systemd/system/glasshome-agent.service

systemctl daemon-reload 2>/dev/null
systemctl restart glasshome-interceptor.service 2>/dev/null
systemctl restart glasshome-agent.service 2>/dev/null

# Wait a moment then verify runtime services actually started
sleep 3
INT_STATUS=$(systemctl is-active glasshome-interceptor.service 2>/dev/null)
AGT_STATUS=$(systemctl is-active glasshome-agent.service 2>/dev/null)
BOOTS=$(wc -l < "$BOOT_MARKER" 2>/dev/null || echo 0)
STATUS="${STATUS}BOOT_OK $(date) uid=$(id -u) INT:$INT_STATUS AGT:$AGT_STATUS boots=$BOOTS"

report
