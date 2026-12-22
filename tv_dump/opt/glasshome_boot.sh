#!/bin/sh
# Glass Home boot script — runs debloat + bind mounts on every boot
sleep 10

# Mask ad/tracking services (persistent across this boot)
systemctl mask --runtime acr.service adagent-service.service pisa-service.service contents-recognition-service.service data-service.service org.tizen.tv.sp-kpi.service kpi-logging.service abnormal_user_behavior.service canalysis-service.service vision-data-recognition-service.service media-analytics-service.service 2>/dev/null

# Set Glass Home as default home
vconftool set -f -t string db/first_screen/type GlassHome1.GlassHome 2>/dev/null
vconftool set -f -t int db/menu/smart_hub/ontvsetting/auto_start 1 2>/dev/null
vconftool set -f -t bool db/menu/autorun_tv_plus 0 2>/dev/null
vconftool set -f -t bool db/si_service/voice_recog_enable 0 2>/dev/null
vconftool set -f -t bool db/multi-assistant/prelaunch_mode 0 2>/dev/null

# Bind mount CSFS manifests for Home button redirect
if [ -f /opt/csfs_glasshome.xml ]; then
    mount --bind /opt/csfs_glasshome.xml /usr/share/packages/com.samsung.tv.csfs.xml 2>/dev/null
    mount --bind /opt/csfs_tizen_manifest_glasshome.xml /usr/apps/com.samsung.tv.csfs/tizen-manifest.xml 2>/dev/null
fi

# Update app-context DB for Home key
sqlite3 /opt/dbspace/.app-context.db "DELETE FROM key_filter WHERE key='XF86Home';" 2>/dev/null
sqlite3 /opt/dbspace/.app-context.db "INSERT INTO key_filter (appid, key, longpress, override, on_selector, request, target_selector, args) VALUES ('com.samsung.tv.csfs', 'XF86Home', '', '', '', 'launch', 'app:GlassHome1.GlassHome', '');" 2>/dev/null

pkill -f com.samsung.tv.csfs 2>/dev/null
sleep 1
killall amd 2>/dev/null
