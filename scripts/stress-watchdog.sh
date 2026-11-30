#!/usr/bin/env bash
# The host side of scripts/stress.ts: every 5 s it samples the box and the Loaner under test, appends a CSV line, and
# writes STOP_FILE (which stress.ts reads between steps) at the first sign of strain:
#   memory pressure (PSI "some" avg10 above 1%), less than MIN_FREE_MB available, the Loaner under test above 90% of
#   its memory cap, or any WATCH url (a neighbour's health) answering slower than 1 s twice in a row.
# Run it on the box, as root:  CONTAINER=loaner-stress WATCH="http://a/health http://b/" bash stress-watchdog.sh
set -uo pipefail
container=${CONTAINER:?the Loaner under test}
dir=${STRESS_DIR:-/tmp/stress}
min_free=${MIN_FREE_MB:-1024}
mkdir -p "$dir"; rm -f "$dir/stop"
csv="$dir/samples.csv"
echo "time,available_mb,psi_some_avg10,loaner_mem_pct,loaner_cpu_pct,load1,watch_ms" > "$csv"
declare -A slow
stop() { [ -e "$dir/stop" ] || { echo "$1" > "$dir/stop"; echo "STOP: $1"; }; }
while true; do
  available=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  psi=$(awk '/^some/ {split($2, a, "="); print a[2]}' /proc/pressure/memory)
  read -r mem cpu < <(docker stats --no-stream --format '{{.MemPerc}} {{.CPUPerc}}' "$container" | tr -d '%')
  load=$(cut -d' ' -f1 /proc/loadavg)
  times=""
  for url in ${WATCH:-}; do
    ms=$(curl -sk -o /dev/null -m 5 -w '%{time_total}' "$url" | awk '{print int($1*1000)}')
    times+="$url=$ms "
    if [ "${ms:-5000}" -gt 1000 ]; then slow[$url]=$(( ${slow[$url]:-0} + 1 )); else slow[$url]=0; fi
    [ "${slow[$url]}" -ge 2 ] && stop "$url answered in ${ms} ms twice in a row"
  done
  echo "$(date -u +%T),$available,$psi,$mem,$cpu,$load,${times% }" >> "$csv"
  awk -v p="$psi" 'BEGIN {exit !(p > 1)}' && stop "memory pressure: PSI some avg10 $psi"
  [ "$available" -lt "$min_free" ] && stop "only ${available} MB available"
  awk -v m="$mem" 'BEGIN {exit !(m > 90)}' && stop "$container at ${mem}% of its memory cap"
  sleep 5
done
