#!/bin/sh
# Glass Home TV debloat script — run after each root acquisition.
# Masks ad/tracking/analytics services at runtime, disables voice/assistant
# features, and sets Glass Home as the first screen.
#
# Usage: source from the CIFS exploit trigger or run manually.

LOG=/opt/var/log/glasshome-debloat.log
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $1" >> "$LOG" 2>/dev/null; }
log "--- debloat starting ---"

# 1. Mask ad/tracking/analytics services (runtime only, cleared on reboot)
for svc in \
  acr.service \
  adagent-service.service \
  pisa-service.service \
  contents-recognition-service.service \
  data-service.service \
  org.tizen.tv.sp-kpi.service \
  kpi-logging.service \
  abnormal_user_behavior.service \
  canalysis-service.service \
  vision-data-recognition-service.service \
  media-analytics-service.service \
  ; do
  systemctl mask --runtime "$svc" 2>/dev/null
  systemctl stop "$svc" 2>/dev/null &
done
log "services masked"

# 2. Disable voice/assistant via vconftool
vconftool set -f -t bool db/si_service/voice_recog_enable 0 2>/dev/null
vconftool set -f -t bool db/multi-assistant/prelaunch_mode 0 2>/dev/null
log "voice/assistant disabled"

# 3. Set Glass Home as first screen
vconftool set -f -t string db/first_screen/type GlassHome1.GlassHome 2>/dev/null
vconftool set -f -t int db/menu/smart_hub/ontvsetting/auto_start 1 2>/dev/null
vconftool set -f -t bool db/menu/autorun_tv_plus 0 2>/dev/null
log "first_screen set to GlassHome"

# 4. Add Home key redirect to app-context DB (picked up after amd restart)
SQL="INSERT OR REPLACE INTO key_filter (appid, key, longpress, override, on_selector, request, target_selector, args) VALUES ('HomeKeyRu1.HomeKey', 'XF86Home', '', '', '', 'launch', 'app:GlassHome1.GlassHome', '');"
echo "$SQL" | sqlite3 /opt/dbspace/.app-context.db 2>/dev/null
log "app-context DB updated"

# 5. Kill Samsung Smart Hub (csfs) to free ~130MB RAM
pkill -f com.samsung.tv.csfs 2>/dev/null &
log "csfs kill requested"

log "--- debloat complete ---"
