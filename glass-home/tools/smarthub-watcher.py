#!/usr/bin/env python3
"""
Optional Windows/LAN helper for Glass Home (UA75TU8000WXXY):
- --wake:  Send Wake-on-LAN, wait for port 8001, and launch GlassHome1.GlassHome.
- --watch: Poll Samsung's local API and redirect Smart Hub (org.tizen.homescreen)
           back to Glass Home without touching active streaming apps.
"""
import argparse
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request

DEFAULT_IP = os.environ.get("TV_IP", "192.168.0.122")
DEFAULT_MAC = os.environ.get("TV_MAC", "38:68:A4:A8:02:0A")
GLASS_HOME_ID = os.environ.get("APP_ID", "GlassHome1.GlassHome")
SMARTHUB_IDS = ("org.tizen.homescreen", "com.samsung.tv.smarthub")


def http_json(method, url, timeout=3.0):
    req = urllib.request.Request(url, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", "replace").strip()
        return resp.status, (json.loads(raw) if raw else {})


def send_wol(mac, broadcast="255.255.255.255", port=9):
    cleaned = mac.replace(":", "").replace("-", "").strip()
    if len(cleaned) != 12:
        raise ValueError(f"Invalid MAC address: {mac}")
    packet = b"\xff" * 6 + bytes.fromhex(cleaned) * 16
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(packet, (broadcast, port))


def get_app_status(ip, app_id, timeout=2.5):
    try:
        _, data = http_json("GET", f"http://{ip}:8001/api/v2/applications/{app_id}", timeout)
        return data
    except Exception:
        return None


def launch_glass_home(ip):
    try:
        status, _ = http_json("POST", f"http://{ip}:8001/api/v2/applications/{GLASS_HOME_ID}", 4.0)
        return 200 <= status < 300
    except Exception as exc:
        print(f"Launch failed: {exc}", file=sys.stderr)
        return False


def wake_and_open(ip, mac, wait_sec=25):
    print(f"Sending WOL to {mac}...")
    send_wol(mac)
    deadline = time.time() + wait_sec
    while time.time() < deadline:
        try:
            _, info = http_json("GET", f"http://{ip}:8001/api/v2/", 2.0)
            if info.get("device", {}).get("PowerState", "").lower() == "on":
                print("TV is online; launching Glass Home...")
                return 0 if launch_glass_home(ip) else 1
        except Exception:
            pass
        time.sleep(1.5)
    print("Timed out waiting for TV port 8001.", file=sys.stderr)
    return 1


def watch_loop(ip, interval=2.0, cooldown=8.0):
    print(f"Watching {ip} for Smart Hub (Ctrl-C to stop)...")
    last_launch = 0.0
    try:
        while True:
            try:
                gh = get_app_status(ip, GLASS_HOME_ID)
                gh_visible = bool(gh and gh.get("visible"))
                if not gh_visible and (time.time() - last_launch) >= cooldown:
                    for hub_id in SMARTHUB_IDS:
                        hub = get_app_status(ip, hub_id)
                        if hub and hub.get("visible"):
                            print(f"[{time.strftime('%H:%M:%S')}] Smart Hub visible ({hub_id}); opening Glass Home")
                            if launch_glass_home(ip):
                                last_launch = time.time()
                            break
            except Exception as e:
                # Don't die on a transient poll error (TV asleep, bad JSON), but
                # don't swallow it silently either — a persistent fault should show.
                print(f"[{time.strftime('%H:%M:%S')}] poll error: {e}", file=sys.stderr)
            time.sleep(interval)
    except KeyboardInterrupt:
        print("\nStopped.")
        return 0


def main():
    ap = argparse.ArgumentParser(description="Glass Home WOL & Smart Hub watcher")
    ap.add_argument("--ip", default=DEFAULT_IP)
    ap.add_argument("--mac", default=DEFAULT_MAC)
    ap.add_argument("--wake", action="store_true", help="Wake TV and open Glass Home")
    ap.add_argument("--watch", action="store_true", help="Redirect Smart Hub back to Glass Home")
    ap.add_argument("--interval", type=float, default=2.0, help="Poll interval in seconds")
    args = ap.parse_args()
    if args.wake:
        rc = wake_and_open(args.ip, args.mac)
        if not args.watch:
            return rc
    if args.watch:
        return watch_loop(args.ip, interval=args.interval)
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
