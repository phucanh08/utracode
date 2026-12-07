#!/bin/sh
set -eu
command -v paseo >/dev/null || { echo 'Cần cài Paseo >=0.19.0.' >&2; exit 1; }
d="$HOME/.local/share/paseo-plugins/v0.1.0"
z=$(mktemp)
trap 'rm -f "$z"' EXIT
curl -fsSL https://github.com/phucanh08/utracode/releases/download/v0.1.0/utracode.zip -o "$z"
mkdir -p "$d"
unzip -oq "$z" -d "$d"
paseo plugin install "$d/utracode"
