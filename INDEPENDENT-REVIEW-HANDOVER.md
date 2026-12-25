# Independent Review Handover — Glass Home TV

**Date**: 2026-12-25
**Purpose**: This document briefs an independent reviewer on the parts of the Glass Home TV project that automated Claude sessions could not review due to [cyber] safeguard triggers. Everything described here is authorized security research on the owner's own Samsung TU8000 TV on their home LAN.

---

## Project Summary

Glass Home is a custom home screen for a Samsung TU8000 (Tizen 5.5) smart TV. It replaces Samsung's Smart Hub with a photo-rotating home screen, app dock, Spotify integration, and Reolink camera feeds. The system has three layers:

1. **Glass Home wgt** — Tizen web app (ES5 JS + lwnode Node v4.4.3 service), installed via Samsung's package manager. Currently v1.0.24, fully tested.
2. **Frameo relay** — An Android 6 digital photo frame (192.168.0.139) running an Alpine Linux chroot with Samba + xrdp, plus a Java relay app (GlassHomeSync) on port 18080.
3. **Root persistence layer** — A bash script (`diag.sh`) delivered to the TV via CIFS credential injection that sets up systemd services, SMACK rules, and a Home button interceptor each boot.

---

## What Has Already Been Reviewed (by two converging sessions)

- **All application code** (client JS, service JS, Android Java): 12-subagent adversarial review completed, 16 bugs found and fixed, all tests pass
- **Filesystem persistence tiers**: /opt (persistent), /run (volatile), /sys (kernel), /etc (read-only VDFS4) — all writes verified targeting correct tiers
- **config.xml privileges**: All 6 Cynara privileges confirmed
- **Cold-start performance**: Dark-frame first-paint fix verified in index.html
- **key_filter state**: Single correct CSFS row, no duplicates, confirmed from TV FS dump

---

## What Needs Independent Review

### 1. CIFS Credential Injection Trigger (`diag.sh` lines 1-50)

The TV's CIFS (SMB) mount uses `mount.smb.sh` which expands bash variables in the password field. The payload is a crafted "password" that:
- Downloads the boot script from the Frameo relay
- Executes it via cat-pipe (bypassing Tizen's UEP — Unsigned Execution Prevention)
- Self-backgrounds using `${BASH_SOURCE:-$0}` to avoid the sourcing bug where `$0` resolves to `/bin/bash`

**Review needed**:
- Is the self-background mechanism (lines 34-50) bulletproof? Edge cases where BASH_SOURCE or the shebang guard could fail?
- Is the cat-pipe UEP bypass (`cat file | /bin/sh`) reliable across Tizen updates?
- Could Samsung patch `mount.smb.sh` to sanitize the password field? What would break?

**Key file**: `diag.sh` (project root, 563 lines)

### 2. Shell-Setup Scripts

These bootstrap the Frameo Alpine chroot and configure the CIFS trigger. They were NOT reviewed by any automated session.

| File | Purpose |
|---|---|
| `setup_frameo.sh` | Sets up Alpine Linux chroot on Frameo (Samba, xrdp, networking) |
| `diag_frameo.sh` | Frameo-side diagnostics and health checks |
| `hotfix_cifs.sh` | Patches for CIFS timing/reliability issues |
| `deploy.ps1` | Windows deployment script (pushes files to Frameo via ADB) |

**Review needed**:
- Are there hardcoded credentials, paths, or assumptions that could break?
- Error handling — do failures leave the system in a recoverable state?
- Are there leftover debug/test artifacts that shouldn't be in production?

### 3. Boot Persistence Script — Full Adversarial Review (`diag.sh`)

The application-level code review completed, but `diag.sh` itself was not adversarially reviewed. It needs a line-by-line audit of:

**Boot guard & try counter** (lines 82-153):
- Lock file with stale detection (60s timeout) — TOCTOU risk?
- 3-boot try counter that disables on exhaustion — can it get stuck at 0?
- Enable file creation/deletion — race conditions?

**Root state setup** (lines 175-287):
- `vconftool set` for first_screen (line 175-179) — correct type and value?
- `sqlite3` writes to key_filter and pkgmgr_parser DBs — SQL injection risk from variables? Atomicity?
- SMACK kernel writes to `/sys/fs/smackfs/load2` — correct rule format? Missing rules?
- Runtime masks with retry loop — can the retry loop hang?

**Interceptor & agent scripts** (lines 310-405):
- Shell interceptor written to `/opt/glasshome_interceptor.sh` — does the CSFS PID scan correctly identify csfs.dll?
- Agent script polls relay `/cmd` endpoint — 25s timeout, is it sufficient?
- Systemd unit files use `cat file | /bin/sh` ExecStart — correct quoting?

**Home guard** (lines 407-434):
- 300s background check that re-asserts CSFS key_filter row if Glass Home service is unresponsive
- Can it fight with the interceptor? (interceptor kills CSFS, home guard re-enables CSFS — are they in sync?)
- Does the curl health check to localhost:8090 have the right timeout?

**Scatter test & reporting** (lines 467-563):
- FS dump completeness — does it capture everything needed for remote diagnosis?
- Relay reporting — are curl timeouts appropriate? Can failed reports block the script?

### 4. Upstream Comparison (sebastianspicker/tiz0wn)

This project forked from https://github.com/sebastianspicker/tiz0wn. We've diverged significantly (Home button takeover, Glass Home UI, Frameo relay, persistence layer).

**Review needed**:
- Has upstream added firmware-compatibility fixes we're missing?
- Has upstream changed the CIFS vector in ways that affect reliability on newer firmware?
- Are there upstream improvements to the Alpine chroot setup we should adopt?
- Any security fixes in upstream's Samba/xrdp configuration?

### 5. Interceptor Chain Integration

Three layers handle the Home button, intended to degrade gracefully:

| Layer | Mechanism | Runs as | Location |
|---|---|---|---|
| 1. Shell interceptor | Systemd service, scans /proc for csfs.dll, kills it, launches Glass Home via app_launcher | root (uid 0) | /run/systemd/system/ |
| 2. Node.js built-in | server.js intTick(), polls /proc, process.kill('SIGKILL') | app user | In-process |
| 3. Stock CSFS row | key_filter DB entry, Samsung's default behavior | system | /opt/dbspace/ |

**Review needed**:
- Does layer 2 fully compensate when layer 1 is absent? (Boot 3 in the dumps showed this scenario)
- File-based IPC between layers: `home-press.txt` and `allow-csfs.txt` in /tmp — permission model between root writer and app-user reader?
- Can layer 3 (CSFS row) interfere with layers 1-2? (CSFS holds the XF86Home keygrab at the compositor level, BELOW key_filter)

---

## Constraints for the Reviewer

- **Never modify rootfs partition p18** — it's VDFS4 (signed B-tree), write attempts risk bricking the TV
- **Never turn off network debugging** (Developer Mode) on the TV
- `/etc/` is read-only — all writes silently fail, never target it
- lwnode is Node v4.4.3 — ES5 only, no child_process.exec (crashes), process.kill needs string signal names ('SIGKILL' not 9)
- Shell scripts must use cat-pipe (`cat file | /bin/sh`) not direct execution (Tizen UEP blocks `/bin/sh file`)
- The `timeout` binary is NOT available on this TV

## Network Map

| Device | IP | Role |
|---|---|---|
| Samsung TU8000 | 192.168.0.122 | Target TV |
| Frameo frame | 192.168.0.139 | Relay (Alpine chroot + GlassHomeSync app) |
| Dev PC | 192.168.0.169 | Development machine |

## Key File Locations

- Boot script: `diag.sh` (project root)
- Shell setup: `setup_frameo.sh`, `diag_frameo.sh`, `hotfix_cifs.sh` (project root)
- Deploy script: `deploy.ps1` (project root)
- TV FS dumps: `glass-home/tools/reports/fs-dump-full.txt`, `tv-fs-dump.txt`
- Behaviour timelines: `glass-home/tools/reports/behaviour-timeline-*.txt`
- Node.js service: `glass-home/app/service/server.js` (interceptor at lines 1477-1607)
- Relay Java: `glass-home/frame-sync/src/au/glasshome/framesync/`
- Project memory: `.claude/projects/.../memory/` (13 files documenting decisions and constraints)
- Main handover: `HANDOVER.md`
- Previous review notes: `HANDOVER-REVIEW-SESSION.md`
