#!/bin/sh
# Glass Home - root-persistence probe (READ-ONLY; changes nothing)
# Runs on the TV as root, via the agent /cmd channel or: cat /opt/probe_persistence.sh | /bin/sh
# Answers the two questions that actually decide root persistence:
#   Q1. Does the CIFS trigger re-fire UNATTENDED on a cold boot? (evidence from the boot marker)
#   Q2. Is EW_deamon.service a real systemd-loaded unit we could hook? (the only unexplored vector)
# Reports to the Frameo relay and to stdout. Make NO changes based on this script alone.
BASE=http://192.168.0.139:18080
BOOT_MARKER=/opt/usr/share/glasshome/boot-marker
OUT=/tmp/.gh_probe_out
: > "$OUT"
log() { printf '%s\n' "$*" >> "$OUT"; }

log "=== Glass Home persistence probe $(date 2>/dev/null) ==="
log "uid=$(id -u 2>/dev/null) uptime_s=$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null)"

log ""
log "--- Q1: cold-boot auto-fire evidence (boot marker) ---"
if [ -f "$BOOT_MARKER" ]; then
    log "boot-marker lines: $(wc -l < "$BOOT_MARKER" 2>/dev/null)"
    log "last 5 fires (look for a fire at LOW uptime right after a real power cycle = auto-mount fired unattended):"
    tail -5 "$BOOT_MARKER" 2>/dev/null | while IFS= read -r l; do log "  $l"; done
else
    log "NO boot marker yet -> diag.sh has never completed a fire on this /opt."
fi

log ""
log "--- Q2: is EW_deamon.service actually known to systemd? ---"
log "LoadState/FragmentPath (empty/not-found => systemd does NOT load it; vector is dead):"
systemctl show -p LoadState,UnitFileState,FragmentPath,ActiveState EW_deamon.service 2>&1 | while IFS= read -r l; do log "  $l"; done
log "unit file writable on /opt? (needed if we ever inject ExecStartPre):"
if [ -w /opt/data/BM/EW/sys/init/EW_deamon.service ]; then log "  YES writable"; else log "  no / missing"; fi
log "any .wants symlink pointing at it (i.e. wired to boot)?"
find /etc/systemd /usr/lib/systemd /run/systemd -name 'EW_deamon.service' 2>/dev/null | while IFS= read -r l; do log "  linked: $l"; done
log "  (no 'linked:' line above = not wired into any boot target)"

log ""
log "--- current root runtime services (are interceptor/agent alive right now?) ---"
for u in glasshome-interceptor.service glasshome-agent.service; do
    log "  $u: $(systemctl is-active $u 2>/dev/null)"
done

log ""
log "=== END PROBE ==="
cat "$OUT"
/usr/bin/curl -s -X POST --max-time 5 "$BASE/output" --data-binary @"$OUT" 2>/dev/null
