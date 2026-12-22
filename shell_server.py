"""Polling-based root shell relay for the TV."""
import http.server
import threading
import os
import time
from datetime import datetime

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
AGENT_SCRIPT = os.path.join(SCRIPT_DIR, "diag.sh")
OUTPUT_FILE = os.path.join(SCRIPT_DIR, "shell_output.txt")
CMD_FILE = os.path.join(SCRIPT_DIR, "shell_cmd.txt")
INVEST_FILE = os.path.join(SCRIPT_DIR, "investigation.txt")

cmd_queue = []
cmd_lock = threading.Lock()
output_event = threading.Event()
agent_alive = 0

# Clear investigation file on start
with open(INVEST_FILE, "w", encoding="utf-8") as f:
    f.write("")

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global agent_alive
        if self.path == "/d":
            with open(AGENT_SCRIPT, "rb") as f:
                data = f.read().replace(b"\r\n", b"\n")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            t = datetime.now().strftime('%H:%M:%S')
            print(f"\n[{t}] Agent script fetched by {self.client_address[0]}")
        elif self.path == "/cmd":
            agent_alive = time.time()
            with cmd_lock:
                cmd = cmd_queue.pop(0) if cmd_queue else ""
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            data = cmd.encode()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        global agent_alive
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = 0
        body = self.rfile.read(max(0, length)).decode("utf-8", errors="replace")
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ok")
        agent_alive = time.time()
        t = datetime.now().strftime('%H:%M:%S')

        if self.path == "/output":
            # Append to investigation log AND overwrite shell_output for cmd responses
            with open(INVEST_FILE, "a", encoding="utf-8") as f:
                f.write(f"[{t}] {body}\n")
            with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
                f.write(body)
            output_event.set()
            print(f"\n[{t}] output: {body[:200]}")
        elif self.path == "/report":
            with open(INVEST_FILE, "a", encoding="utf-8") as f:
                f.write(f"[{t}] REPORT: {body}\n")
            print(f"\n[{t}] Report: {body}")
        else:
            print(f"\n[{t}] POST {self.path}: {body[:200]}")

    def log_message(self, format, *args):
        return

def file_watcher():
    tmp_cmd = CMD_FILE + ".tmp"
    while True:
        if os.path.exists(CMD_FILE):
            try:
                os.replace(CMD_FILE, tmp_cmd)
                with open(tmp_cmd, "r", encoding="utf-8-sig") as f:
                    cmd = f.read().strip()
                os.remove(tmp_cmd)
                if cmd:
                    output_event.clear()
                    with cmd_lock:
                        cmd_queue.append(cmd)
                    output_event.wait(timeout=2)
            except PermissionError:
                pass
            except Exception:
                pass
        time.sleep(0.3)

if __name__ == "__main__":
    port = 18080
    srv = http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Shell relay on :{port} - waiting for TV agent...")

    fw = threading.Thread(target=file_watcher, daemon=True)
    fw.start()

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
