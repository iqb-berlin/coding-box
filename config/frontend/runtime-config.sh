#!/bin/sh
set -eu

backend_url=${BACKEND_URL:-/api/}
# The config is an external JavaScript file. Quote it as a string, including
# for IPv6 hosts and reverse-proxy paths containing URL punctuation.
case "$backend_url" in
  *'
'*) echo 'BACKEND_URL must fit on one line.' >&2; exit 1 ;;
esac
if printf '%s' "$backend_url" | LC_ALL=C grep -q '[[:cntrl:]]'; then
  echo 'BACKEND_URL contains a control character.' >&2
  exit 1
fi
escaped_url=$(printf '%s' "$backend_url" | sed 's/[\\"]/\\&/g')
printf 'window.RUNTIME_CONFIG = { backendUrl: "%s" };\n' "$escaped_url" \
  > /usr/share/nginx/html/assets/config/runtime-config.js
