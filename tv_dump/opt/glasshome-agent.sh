#!/bin/sh
# Glass Home root agent — polls a PC relay for commands.
# Installed as a systemd service so it starts on every boot.

RELAY_PORT=18080
POLL_INTERVAL=1
LOGFILE=/opt/var/log/glasshome-agent.log

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $1" >> "$LOGFILE" 2>/dev/null; }

find_relay() {
  # Try common PC addresses on the local network
  for ip in $(ip route | awk '/default/{print $3}') \
            $(ip -4 addr show | awk '/inet /{print $2}' | sed 's|/.*||;s|\.[0-9]*$||' | sort -u | while read sub; do echo "${sub}.1"; done); do
    if curl -s -o /dev/null -m 2 "http://${ip}:${RELAY_PORT}/cmd" 2>/dev/null; then
      echo "$ip"
      return 0
    fi
  done
  return 1
}

main() {
  log "Agent starting, looking for relay on port ${RELAY_PORT}..."

  # Run debloat on every boot/exploit trigger
  if [ -f /opt/debloat.sh ]; then
    sh /opt/debloat.sh &
    log "Debloat script launched"
  fi

  RELAY_IP=""

  while true; do
    # Find the relay if we don't have it
    if [ -z "$RELAY_IP" ]; then
      RELAY_IP=$(find_relay)
      if [ -z "$RELAY_IP" ]; then
        sleep 10
        continue
      fi
      log "Found relay at ${RELAY_IP}:${RELAY_PORT}"
    fi

    # Poll for a command
    CMD=$(curl -s -m 5 "http://${RELAY_IP}:${RELAY_PORT}/cmd" 2>/dev/null)
    RC=$?
    if [ $RC -ne 0 ]; then
      log "Relay unreachable, will retry..."
      RELAY_IP=""
      sleep 5
      continue
    fi

    if [ -n "$CMD" ]; then
      # Execute and POST output back
      TMPF=$(mktemp)
      eval "$CMD" > "$TMPF" 2>&1
      curl -s -m 10 -X POST -d @"$TMPF" "http://${RELAY_IP}:${RELAY_PORT}/output" 2>/dev/null
      rm -f "$TMPF"
    fi

    sleep "$POLL_INTERVAL"
  done
}

main
