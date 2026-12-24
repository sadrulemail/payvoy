#!/bin/sh
# The demo chain in Docker, and its copy on the volume.
#
# Anvil can save itself every few seconds, but it rewrites the whole file each time, for the demo about 190 GB a day,
# and a power cut halfway leaves half a file. So it saves to memory, and a complete copy goes to the volume only when
# something happened. The chain must survive whatever the database survives, or the API refuses to start.
set -u
live=/run/anvil/state.json
saved=/data/anvil-state.json

if [ -f "$saved" ]; then
  cp "$saved" "$live"
  start=
else
  # A new chain begins 176 days ago, so the demo data can tell its story with real dates. The API brings it up to date.
  start=--timestamp=$(($(date +%s) - 176 * 86400))
fi

# Nothing needs the states of old blocks, which would fill the disk: hence --prune-history.
anvil --host=0.0.0.0 --chain-id=31337 --state="$live" --state-interval=3 --prune-history $start &
anvil=$!

save() {
  [ -s "$live" ] || return
  cmp -s "$live" "$saved" && return
  cp "$live" "$saved.new"
  sleep "$1"
  # Still the same: the copy was not made while Anvil was writing.
  cmp -s "$live" "$saved.new" && sync && mv "$saved.new" "$saved"
}

# Anvil writes its state once more when it stops.
stop() {
  kill "$anvil"
  wait "$anvil"
  save 0
  exit 0
}
trap stop TERM INT

while kill -0 "$anvil" 2>/dev/null; do
  # Waiting for a background sleep lets the signal through at once.
  sleep 3 &
  wait $!
  save 1
done
exit 1
