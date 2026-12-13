#!/bin/sh
# Loads each mod once in the Herdr app's checker (a hidden window) and fails on the first
# error. Needs the Herdr desktop app installed (`herdr-app` on PATH). Run after install.mjs: the tab bar is generated there.
set -e
cd "$(dirname "$0")/.."
status=0
for m in pending-panel mergequeue-panel tabs-pending; do
  if out=$(herdr-app check "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/$m" 2>&1); then echo "check $m: ok"; else echo "check $m: FAILED"; echo "$out"; status=1; fi
done
exit $status
