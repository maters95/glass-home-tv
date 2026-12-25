# Samsung UA75TU8000 (Tizen 5.5) — Debloat Candidate Analysis

Read-only analysis from the firmware dump (`tv_dump/`), 2026-12-22. Nothing was modified. This lists **what** is safe to disable and **why** — not how to disable it (that uses your existing diag.sh debloat sentinels, once root is in).

## Evidence quality / caveat
- **Strong:** 944 systemd unit files under `usr/lib/systemd/system` + `etc/systemd/system` were read directly (Description/ExecStart confirmed).
- **Gap:** the dump's app folders (`opt/usr/apps`, `usr/share/packages`) were curated down to one non-Samsung app, so **preloaded app-level bloat** (Samsung TV Plus app, Samsung Ads app, pre-pinned streaming stubs, demo/retail apps) **could not be enumerated from files**. The service list below already neutralizes most of the ad/tracking *backend* those apps use. A full dump of `opt/usr/apps` would be needed to list the apps themselves.
- Risk "low" = no loss of core TV/AV function and reversible by factory reset. Not a guarantee Samsung won't re-enable on a firmware update.

---

## Candidates — SAFEST FIRST

### Tier 1 — Content Recognition (ACR): pure viewing-tracking, no AV impact
| service | what it does | risk |
|---|---|---|
| `acr.service` (`/usr/bin/acr`) | ACR — fingerprints everything on screen ("Viewing Information Services") | low |
| `contents-recognition-service.service` | ACR content analysis | low |
| `vision-data-recognition-service.service` | on-screen image/content analysis | low |
| `canalysis-service.service` (`canalysis-daemon`) | content analysis daemon feeding ACR/analytics | low |
| `content-grab-service.service` | periodic screen/content grab (ACR capture feeder) | low |

### Tier 2 — Advertising / promotions
| service | what it does | risk |
|---|---|---|
| `adagent-service.service` | Samsung ad agent (launches from PISA ad platform) | low |
| `pisa-service.service` | PISA — ad/VOD recommendation + reporting backbone | low–med |
| `org.tizen.tv.tagpro-service-tv.service` | "Tag Pro" content tagging for ads/recs | low |
| `com.samsung.tv.preview-updater.service` | pulls promotional preview content for home tiles | low |
| `org.tizen.content-tiles-provider.service` | Smart Hub promo/content tiles (moot — you run a custom launcher) | low–med |
| `slive-provider-daemon.service` | Samsung TV Plus live-content provider rows | **med** (breaks TV Plus if used) |
| `global-notif-service.service` | global notifications incl. marketing (also some system notices) | low–med |

### Tier 3 — Telemetry / analytics / diagnostics
| service | what it does | risk |
|---|---|---|
| `media-analytics-service.service` | media playback analytics | low |
| `kpi-logging.service` | logs KPI/usage events | low |
| `abnormal_user_behavior.service` | monitors/reports "abnormal user behavior" | low |
| `ambient-ua-agent.service` + `ua-manager.service` | "User Awareness" presence/behavior framework | low–med |
| `context-aware-service.service` | context/usage awareness | low–med |
| `issue_report_agent.service` + `emergency-log-transmitter.service` | crash/issue log upload | low |
| `sct-packet-dump.service` | "SmartHub Connection Test" — captures network packets | low |
| `scs-agent.service` + `ssc-service.service` | Samsung cloud/service agents (sync + reporting) | **med** (account sync) |
| `devicetracker.service` | device tracking daemon | low–med |

### Tier 4 — Voice assistants (only if you never use the mic)
`org.tizen.multi-assistant-service.service`, `org.tizen.voice-app.service`, `com.samsung.tv.ondevice-voice.service`, `com.samsung.tv.alexa-setcap.service` — risk low–med, breaks voice only.

### Tier 5 — Non-essential vendor apps/features
| service | what it does | risk |
|---|---|---|
| `samsunghealth-service-tv.service` (+ `-atoken`) | Samsung Health (TV fitness) | low |
| `remote-shop-care-hub.service` | retail/demo store content | low |
| `samsung-easy-support.service` + `remote-management.service` (`rmdemon`) | remote tech-support / management | low–med |
| `spass-provider.service` + `fido.service` | Samsung Pass + FIDO auth | **med** (if you use app logins) |
| `billing-helper` / `coss` / `csa` (cloud server agent) | billing / commerce / cloud | **med** (in-TV purchases) |
| `register-device` / `registerav` / `registertv` | Samsung-account device registration | **med** (account features) |
| `ai-abr-download-manager` (+ `.timer`), `aifw-core-abm-service-tv`, `camera-conf-mgr-abm-tv` | AI picture/sound/camera model downloaders | **med** (stops AI-model updates; camera one is moot) |

### Tier 6 — Casting / mirroring / DLNA (only if you never cast/mirror/AirPlay/SmartThings)
`com.samsung.tv.multiscreen.service`, `msf-server.service`, `mde-framework.service` (SmartThings/MDE), `happycast-service.service`, `allshare-svc.service` (DLNA), `org.tizen.ScreenMirroring-daemon.service`, `screen_sharing.service`, `wfd-manager.service` (Wi-Fi Direct), `rvu-client.service`, `sddp.service`, `com.samsung.tv.waapp-contents-provider.service`, `pushd.service` (push; also some app notifications), `com.samsung.tv.airplay-service*`. Each one removes a sharing feature — risk med, safe only if unused.

---

## DO NOT TOUCH — disabling these risks bricking or breaking the TV
- **DRM / keys / secure storage (Netflix/Disney+/Prime need these):** `playready.service`, `secure-clock.service`, `central-key-manager.service` (+ sockets), `securestorage.service`, `webappenc-initializer.service`, `dta-agent.service`, `nagsam-daemon.service`.
- **Security framework:** `cynara.service`, `security-manager.service`, `security-server.service`, `security-tzdaemon.service`, everything under `etc/smack`.
- **Core daemons:** `deviced`, `resourced`, `dbus`, `buxton2`, `systemd-*`, `pulseaudio`, `sound-server`, `media-server`.
- **Display / input / UI / launcher:** `display-manager`, `display-rotator`, `focus-server`, `muse-server`, `scim` (input), `org.tizen.5-way-function`, `org.tizen.function-osd`, `starter.target`, `app-boot-manager`, `launchpad-process-pool`, `wrt_launchpad_daemon`, `vdtizen-bootseq-*`.
- **HDMI / CEC / sources / tuner:** `source-service`, `ContentServiceManager`, `cis.service` (ACR leans on it but it also drives channel/EPG — leave it), `tvs_deamon`, `tvs-ht`.
  - **Exception — `hdmicec-service`:** `diag.sh` (lines 74, 92–93) **intentionally** disables this so a powering-on HDMI source can't auto-switch away from Glass Home. It is *not* brick-risky; the trade-off is loss of HDMI-CEC / Anynet+ (one-remote control, power/volume passthrough, auto input-switch). Keep it disabled while the custom launcher is in use; re-enable if you want one-remote control back.
- **Networking:** `connman`, `net-config`, `vd-net-config`, `wpa_supplicant`, `stc-manager`, `network*.target`.
- **Update / recovery / packages:** `swu-service`, `swu-core-tv`, `swu-verifier-tv`, `swu-auto-upgrade.*`, `package-manager`, `pkgmgr_recovery`, `offline-update`, `bootmode-*`.

---

## Overlap with your existing diag.sh debloat sentinels
Per your Dec-6 persistence notes, diag.sh **already** kills many of these: `pisa-service`, `adagent-service`, `canalysis-service`, `ondevice-voice`, `happycast-service`, `voice-app`, `samsunghealth-service-tv`, `slive-provider-daemon`, `acr.service`/`acr.path`, `contents-recognition-service`, `kpi-logging`, `abnormal_user_behavior`, `vision-data-recognition-service`, `media-analytics-service`, plus `ghdaemon` / `dlogutil` / `data-service` / `sp-kpi`.

**Net-new candidates this analysis adds** (not in those notes — reconcile against the current diag.sh): `content-grab-service`, `tagpro-service-tv`, `preview-updater`, `content-tiles-provider`, `global-notif-service`, `ambient-ua-agent`/`ua-manager`, `context-aware-service`, `issue_report_agent`/`emergency-log-transmitter`, `sct-packet-dump`, `scs-agent`/`ssc-service`, `devicetracker`, `multi-assistant-service`/`alexa-setcap`, `remote-shop-care-hub`, `samsung-easy-support`/`remote-management`, and (by choice) the Tier-5/6 account, AI-downloader, and casting units.
