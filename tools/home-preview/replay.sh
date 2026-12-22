#!/bin/sh
# Writes /live/latest.json every minute from two recordings in turn, as the collector does on staging, and
# then /live/traffic.json from the traffic picture of the same recording, as the traffic reader does, and
# /live/issues.json, as the issues reader does.
# npm run recorded-signs makes the recordings; @now@ in them becomes the current time.
set -eu
while :; do
  now=$(date +%s)
  at=$(date -u -d "@$now" +%Y-%m-%dT%H:%M:00Z)
  turn=$((now / 60 % 2))
  sed "s/@now@/$at/g" "/live/recording-$turn.json" > /live/latest.new
  mv /live/latest.new /live/latest.json
  sed "s/@now@/$at/g" "/live/traffic-$turn.json" > /live/traffic.new
  mv /live/traffic.new /live/traffic.json
  sed "s/@now@/$at/g" "/live/issues-$turn.json" > /live/issues.new
  mv /live/issues.new /live/issues.json
  # Made by npm run roadworks -- preview; without it the map has none.
  if [ -f /live/roadworks/recorded.json ]; then
    sed "s/@now@/$at/g" /live/roadworks/recorded.json > /live/roadworks/index.new
    mv /live/roadworks/index.new /live/roadworks/index.json
  fi
  sleep $((60 - now % 60))
done
