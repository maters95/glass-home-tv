# Handover: Review Session → diag.sh v4 Session

**Date:** 23 December 2026  
**From:** Review session (diag.sh + memory audit)  
**To:** [Continue from here and update diag.sh](local_a3777b29-a9cf-4574-8bb8-ce12fd7c5603)

---

## What This Session Did

Deep review of `diag.sh` (committed version + working tree v4 diff), all 9 memory files, `HANDOVER.md`, the Node.js interceptor in `glass-home/app/service/server.js`, and the `setup_frameo.sh` changes.

---

## What the v4 Diff Already Got Right ✓

The working-tree `diag.sh` already addresses the three critical bugs found in the committed version:

1. **`/etc` is read-only VDFS** — v4 uses `/run/systemd/system/` (volatile but in systemd's UnitPath) instead of `/etc/systemd/system/`. Agent and interceptor now use `cat-pipe` ExecStart for UEP bypass. ✓
2. **SMACK persistent writes** — v4 only tries `/opt/etc/smack/accesses2.d` (skips read-only `/etc/smack/`). ✓
3. **Direct Home key routing** — v4 routes `XF86Home` to `package:GlassHome1` in `key_filter` and keeps CSFS row as fallback. ✓
4. **`app_onboot` for both apps** — v4 sets `GlassHome1.GlassHome` to `true` (was `false`; only `Photos` had it). ✓
5. **Scatter test** — v4 dumps key_filter, app_onboot, SMACK, systemd, vconftool, sentinels, runtime masks into `scatter-test.txt` for reboot verification. ✓

---

## Remaining Issues to Address

### 1. CSFS Keygrab May Override key_filter (RISK — needs physical TV test)

Memory `tv-home-button-fix` documents that **direct routing was tried and failed before**:
> "Routing XF86Home to Glass Home via key_filter DB results in 'does nothing' — amd can't launch it as a partial overlay"

The theory is that `app_onboot=true` fixes this (Glass Home is already running, so it's a resume not a cold launch). **This must be tested physically.** If it fails, the interceptor is the fallback — and the v4 diff already starts the interceptor as a systemd service, so this is covered.

**Action:** When the scatter test report comes back after a TV reboot, check:
- Does `home=GlassHome1.GlassHome` appear in the status report?
- Does pressing Home physically bring up Glass Home?
- If not, the CSFS interceptor service should be catching it as backup

### 2. Home Guard Doesn't Fully Restore on Direct-Routing Failure

The v4 home guard (300s timeout) runs `UPDATE key_filter ... WHERE appid='com.samsung.tv.csfs'` — this updates the existing CSFS row. But the v4 also adds Glass Home as a SEPARATE row. After the home guard fires, **both rows exist**: Glass Home AND CSFS both handle `XF86Home`. This may cause unpredictable behavior (which fires first?).

**Fix:** The home guard should DELETE the Glass Home row when restoring CSFS:
```sql
DELETE FROM key_filter WHERE key='XF86Home' AND appid='GlassHome1.GlassHome' AND (longpress='' OR longpress IS NULL);
```

### 3. Interceptor Service Still Needs SMACK Rules

The v4 starts the shell interceptor as a systemd service (backup). But the shell interceptor scans `/proc/<pid>/cmdline` for `csfs.dll` — this needs SMACK rule `User::Pkg::GlassHome1 → User::Pkg::com.samsung.tv.csfs`. The volatile kernel SMACK rules are loaded by diag.sh on CIFS boots, so the interceptor works THIS boot. But `/opt/etc/smack/` persistence is unverified — if `smack-utils` doesn't read from `/opt/etc/`, the interceptor is blind on non-CIFS boots.

**Note:** The shell interceptor runs as root (from diag.sh/systemd), so it may not need SMACK rules at all — root (uid 0) can read any `/proc/<pid>/cmdline` regardless of SMACK labels. Only the Node.js interceptor (running as `User::Pkg::GlassHome1`) is SMACK-gated. **Verify this.**

### 4. Node.js Interceptor Interaction with Direct Routing

`server.js` line 1576 (`startInterceptorWatch`) starts the built-in Node.js CSFS interceptor when the shell interceptor isn't running. With v4's direct routing:
- If direct routing works → CSFS never launches → Node.js interceptor never fires → harmless ✓
- If direct routing fails → CSFS launches → Node.js interceptor tries to kill it → needs SMACK rules → may fail without them

No code change needed — just awareness that the Node.js interceptor is a third layer of defense that depends on SMACK.

### 5. Duplicate key_filter Rows

The v4 SQL does:
```sql
DELETE FROM key_filter WHERE key='XF86Home' AND (longpress='' OR longpress IS NULL);
INSERT ... VALUES ('GlassHome1.GlassHome', ...);
INSERT OR IGNORE ... VALUES ('com.samsung.tv.csfs', ...);
```

The DELETE removes all short-press Home entries, then re-inserts both Glass Home and CSFS. Having **two rows** for the same key means amd's behavior is undefined — it may launch the first row, both, or neither. Consider keeping ONLY Glass Home in key_filter and relying on the interceptor systemd service as the CSFS backup instead.

---

## Memory Files That Need Updating

### Must update:

| File | Issue |
|---|---|
| `tv-home-button-fix.md` | Says systemd units at `/run/systemd/system/` (correct now!) but also says "Routing XF86Home to Glass Home via key_filter DB results in 'does nothing'" — needs note that this is being re-tested with `app_onboot=true` |
| `tv-interceptor-smack-fix.md` | Says SMACK is "volatile only — lost on reboot". v4 now writes to `/opt/etc/smack/`. Add note about shell interceptor running as root (may not need SMACK at all) |
| `tv-cifs-exploit-persistence.md` | Says "agent uses systemd watchdog on :8091". Agent has no port binding — it polls relay `/cmd`. Also needs v4 architecture update (direct Home routing, `/run/` units, scatter test) |
| `tv-outstanding-tasks.md` | Lists "SMACK denial" as possible agent-death cause. Root cause identified: `/etc` read-only. Update with v4 fix status and remaining physical test items |

### Consider updating:
| File | Issue |
|---|---|
| `tv-network-tooling.md` | Add note about `:8091` being dead/unused (agent has no listening port) |

---

## setup_frameo.sh Changes (also in the diff)

The v4 session also added:
- **OOM killer protection** — Alpine chroot daemons get `oom_score_adj = -800` to survive Android's Low Memory Killer
- **60s self-healing watchdog** — Respawns samba/xrdp/SyncService if any die

These look correct. The watchdog uses a lock dir to prevent double-spawning. No issues found.

---

## Recommended Next Steps (in order)

1. **Verify diag.sh v4 syntax** — `sh -n diag.sh` (the v4 is significantly restructured)
2. **Deploy v4 to Frameo** — Push to GlassHomeSync relay so the TV fetches it on next CIFS trigger
3. **Physical TV test** — Cold reboot, check scatter test output, verify Home button behavior
4. **Based on scatter test results:**
   - If `home=GlassHome1.GlassHome` and Home works → direct routing confirmed, can remove CSFS fallback row
   - If Home does nothing → revert to CSFS-only routing + interceptor (the proven approach)
   - If `onboot=true` persists → Glass Home auto-starts without root ✓
   - If SMACK in `/opt/etc/` persists → interceptor works without root ✓
5. **Update memory files** with test results
6. **Commit** — stage diag.sh, setup_frameo.sh, HANDOVER.md changes

---

## Key Architecture Insight

The v4 design separates concerns into **persistent** (survives reboot without root) and **volatile** (needs CIFS trigger each boot):

| What | Where | Persists? |
|---|---|---|
| Home key → Glass Home | `/opt/dbspace/.app-context.db` | ✅ Yes |
| `app_onboot=true` | `/opt/dbspace/.pkgmgr_parser.db` | ✅ Yes |
| `first_screen` vconftool | vconf DB (varies) | ✅ Probably |
| Debloat sentinels | `/opt/usr/share/systemd/system/` | ✅ Yes |
| Scripts on /opt | `/opt/glasshome_*.sh` | ✅ Yes |
| Agent systemd service | `/run/systemd/system/` | ❌ No (tmpfs) |
| Interceptor systemd service | `/run/systemd/system/` | ❌ No (tmpfs) |
| Runtime masks | systemd runtime | ❌ No |
| SMACK kernel rules | `/sys/fs/smackfs/load2` | ❌ No |
| SMACK persistent rules | `/opt/etc/smack/accesses2.d/` | ❓ Unknown |

**The core Glass Home experience (first screen + Home button + auto-start) should work without root after a single CIFS trigger.** The agent and interceptor need root each boot but are non-essential for the user experience.
