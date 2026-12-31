#!/system/bin/sh
# Glass Home — Pre-trigger readiness check
# Run via: adb shell su -c "sh /sdcard/verify_ready.sh"
# Checks every piece of the boot chain is in place before the TV trigger.

ROOT=/data/local/tmp/alpine
FILES=/sdcard/Android/data/au.glasshome.framesync/files
export PATH=/system/bin:/system/xbin:/sbin

PASS=0
FAIL=0
WARN=0

ok()   { PASS=$((PASS+1)); echo "  [OK]   $1"; }
fail() { FAIL=$((FAIL+1)); echo "  [FAIL] $1"; }
warn() { WARN=$((WARN+1)); echo "  [WARN] $1"; }

# Is a TCP port being listened on? Try ss first (modern busybox/Alpine), then
# netstat. busybox/toybox may lack one or the other, and their column spacing
# varies, so match ':<port>' not far from a trailing space/end-of-field.
port_listening() {
    p=$1
    if command -v ss >/dev/null 2>&1; then
        ss -ltn 2>/dev/null | grep -Eq "[:.]$p([^0-9]|$)" && return 0
    fi
    if command -v netstat >/dev/null 2>&1; then
        netstat -ltn 2>/dev/null | grep -Eq "[:.]$p([^0-9]|$)" && return 0
    fi
    return 1
}

echo "=== Glass Home Pre-Trigger Readiness Check ==="
echo ""

# 1. Alpine chroot
echo "1. Alpine Chroot"
[ -x "$ROOT/bin/busybox" ] && ok "Alpine chroot at $ROOT" || fail "Alpine chroot missing at $ROOT"

# 2. Boot persistence hook
echo "2. Boot Persistence"
grep -q "alpine-boot.sh" /system/bin/install-recovery.sh 2>/dev/null && ok "install-recovery.sh hooked" || fail "install-recovery.sh not hooked"
[ -x /data/local/tmp/alpine-boot.sh ] && ok "alpine-boot.sh exists and executable" || fail "alpine-boot.sh missing"

# 3. Samba
echo "3. Samba (port 445)"
port_listening 445 && ok "Samba listening on :445" || fail "Samba NOT listening on :445"
chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; pidof smbd >/dev/null" 2>/dev/null && ok "smbd running" || fail "smbd not running"
chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; pidof samba-dcerpcd >/dev/null" 2>/dev/null && ok "samba-dcerpcd running" || fail "samba-dcerpcd not running"
[ -d "$ROOT/srv/tiz0wn" ] && ok "TIZ0WN share directory exists" || fail "TIZ0WN share directory missing"

# 4. Samba password format
echo "4. Samba Credential Verification"
chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; pdbedit -L 2>/dev/null | grep -q '^tv:'" 2>/dev/null && ok "Samba user 'tv' exists in passdb" || fail "Samba user 'tv' missing from passdb"

# 5. xrdp
echo "5. xrdp (port 3389)"
port_listening 3389 && ok "xrdp listening on :3389" || fail "xrdp NOT listening on :3389"
chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; pidof xrdp >/dev/null" 2>/dev/null && ok "xrdp running" || fail "xrdp not running"
chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; pidof xrdp-sesman >/dev/null" 2>/dev/null && ok "xrdp-sesman running" || fail "xrdp-sesman not running"
grep -q "rdpdr=true" "$ROOT/etc/xrdp/xrdp.ini" 2>/dev/null && ok "rdpdr=true in xrdp.ini" || fail "rdpdr not set to true"
grep -q "pam_permit" "$ROOT/etc/pam.d/xrdp-sesman" 2>/dev/null && ok "PAM permit-all configured" || fail "PAM not configured for permit-all"

# 6. GlassHomeSync relay
echo "6. GlassHomeSync Relay (port 18080)"
port_listening 18080 && ok "Relay listening on :18080" || fail "Relay NOT listening on :18080"

# 7. diag.sh in place
echo "7. diag.sh Availability"
[ -f "$FILES/diag.sh" ] && ok "diag.sh at $FILES/diag.sh" || fail "diag.sh missing from $FILES/diag.sh"
if [ -f "$FILES/diag.sh" ]; then
    SZ=$(wc -c < "$FILES/diag.sh" 2>/dev/null)
    [ -z "$SZ" ] && SZ=0
    [ "$SZ" -gt 5000 ] && ok "diag.sh size $SZ bytes (looks complete)" || warn "diag.sh only $SZ bytes (expected >5000)"
fi

# 8. Test relay serves diag.sh
echo "8. Relay Fetch Test"
if command -v wget >/dev/null 2>&1; then
    FETCH=$(wget -qO- http://127.0.0.1:18080/d 2>/dev/null | head -1)
elif command -v curl >/dev/null 2>&1; then
    FETCH=$(curl -s http://127.0.0.1:18080/d 2>/dev/null | head -1)
else
    FETCH=""
    warn "No wget or curl to test relay"
fi
if [ -n "$FETCH" ]; then
    echo "$FETCH" | grep -q "^#!/bin/sh" && ok "Relay /d serves diag.sh (starts with #!/bin/sh)" || fail "Relay /d content unexpected: $FETCH"
else
    [ -z "$FETCH" ] && fail "Relay /d returned empty or unreachable"
fi

# 9. Samba share enumeration test
echo "9. Samba Share Enumeration"
SHARES=$(chroot "$ROOT" /bin/sh -c "export PATH=/usr/sbin:/usr/bin:/sbin:/bin; smbclient -L 127.0.0.1 -N -m SMB3 2>/dev/null" | grep -i tiz0wn)
[ -n "$SHARES" ] && ok "TIZ0WN share visible in smbclient listing" || fail "TIZ0WN share NOT visible"

# 10. smb.conf sanity
echo "10. Samba Configuration"
grep -q "map to guest = Bad Password" "$ROOT/etc/samba/smb.conf" 2>/dev/null && ok "map to guest = Bad Password" || fail "map to guest setting incorrect"
grep -q "ntlm auth" "$ROOT/etc/samba/smb.conf" 2>/dev/null && ok "NTLM auth enabled" || warn "NTLM auth not explicitly set"
grep -q "rpc start on demand helpers = no" "$ROOT/etc/samba/smb.conf" 2>/dev/null && ok "RPC helpers persistent (not on-demand)" || warn "RPC helpers may be on-demand"

echo ""
echo "=== Results ==="
echo "  Passed: $PASS"
echo "  Failed: $FAIL"
echo "  Warnings: $WARN"
echo ""
if [ "$FAIL" -eq 0 ]; then
    echo "  ALL CHECKS PASSED — Ready for TV trigger."
    echo ""
    echo "  Next: On the TV remote, open Remote PC and configure:"
    echo "    Address:  192.168.0.139"
    echo "    Username: tv"
    echo "    Password: (see HANDOVER.md Section 4)"
    echo "    Remember credentials: ON"
    echo "  Then: Connect -> Shared Folder -> click TIZ0WN"
else
    echo "  $FAIL CHECK(S) FAILED — Fix before attempting TV trigger."
fi
