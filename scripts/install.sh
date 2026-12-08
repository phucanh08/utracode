#!/bin/sh
set -eu
command -v paseo >/dev/null || { echo 'Cần cài Paseo >=0.19.0.' >&2; exit 1; }
base="$HOME/.local/share/paseo-plugins"
d="$base/v0.2.0"
z=$(mktemp)
trap 'rm -f "$z"' EXIT
curl -fsSL https://github.com/phucanh08/utracode/releases/download/v0.2.0/utracode.zip -o "$z"
# Đã có plugin utracode: bản do script này cài (nằm dưới $base) thì gỡ để cài lại; bản khác (vd. cài từ repo) thì dừng.
if cur=$(paseo plugin ls utracode --json 2>/dev/null); then
  if printf '%s' "$cur" | grep -qF "\"path\": \"$base/"; then
    paseo plugin remove utracode >/dev/null
  else
    path=$(printf '%s' "$cur" | sed -n 's/.*"path": "\(.*\)",*$/\1/p' | head -n 1)
    echo "Plugin utracode đã được cài từ ${path:-nguồn khác}, không phải bản release." >&2
    echo 'Gỡ bằng "paseo plugin remove utracode" rồi chạy lại lệnh cài.' >&2
    exit 1
  fi
fi
mkdir -p "$d"
rm -rf "$d/utracode"
unzip -oq "$z" -d "$d"
paseo plugin install "$d/utracode"
