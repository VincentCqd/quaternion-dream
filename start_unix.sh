#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
printf '%s\n' 'QJ/OS local server: http://127.0.0.1:8765/' 'Press Ctrl+C to stop.'
python3 -m http.server 8765 --bind 127.0.0.1
