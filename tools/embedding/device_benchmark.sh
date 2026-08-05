#!/bin/sh
set -eu

usage() {
  echo "usage: $0 launch <ios|android> <device-id-or-name>" >&2
  echo "       $0 collect <ios|android> <device-id-or-name> <new-output-path>" >&2
  echo "       $0 collect-power <ios|android> <device-id-or-name> <new-output-path>" >&2
  exit 64
}

[ "$#" -ge 3 ] || usage
action=$1
platform=$2
device=$3

if [ "$action" = "launch" ]; then
  [ "$#" -eq 3 ] || usage
  if [ "$platform" = "ios" ]; then
    exec xcrun devicectl device process launch \
      --device "$device" \
      --terminate-existing \
      --payload-url "xrend://benchmark/embedding" \
      app.xrend
  fi
  if [ "$platform" = "android" ]; then
    adb -s "$device" shell am force-stop app.xrend
    exec adb -s "$device" shell am start -W \
      -a android.intent.action.VIEW \
      -d "xrend://benchmark/embedding" \
      app.xrend
  fi
  usage
fi

if [ "$action" = "collect" ] || [ "$action" = "collect-power" ]; then
  [ "$#" -eq 4 ] || usage
  output=$4
  if [ -e "$output" ]; then
    echo "refusing to overwrite existing report: $output" >&2
    exit 73
  fi
  if [ "$action" = "collect" ]; then
    device_source="embedding-benchmark/device-report.json"
  else
    device_source="embedding-benchmark/power-workload.json"
  fi
  if [ "$platform" = "ios" ]; then
    exec xcrun devicectl device copy from \
      --device "$device" \
      --domain-type appDataContainer \
      --domain-identifier app.xrend \
      --source "Documents/$device_source" \
      --destination "$output"
  fi
  if [ "$platform" = "android" ]; then
    partial="$output.partial.$$"
    trap 'rm -f "$partial"' EXIT HUP INT TERM
    adb -s "$device" exec-out \
      cat "/sdcard/Android/data/app.xrend/files/$device_source" > "$partial"
    [ -s "$partial" ] || {
      echo "device report was empty" >&2
      exit 74
    }
    mv "$partial" "$output"
    trap - EXIT HUP INT TERM
    exit 0
  fi
  usage
fi

usage
