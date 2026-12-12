#!/usr/bin/env bash
# Installs the `keyuser` command globally (needs Node 18+).
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js 18+ is required: https://nodejs.org"; exit 1; }
if npm link >/dev/null 2>&1; then
  echo "✓ Installed with npm link. Run: keyuser"
else
  mkdir -p "$HOME/.local/bin"
  ln -sf "$PWD/bin/keyuser.js" "$HOME/.local/bin/keyuser"
  chmod +x "$PWD/bin/keyuser.js"
  echo "✓ Linked to ~/.local/bin/keyuser (make sure ~/.local/bin is on your PATH). Run: keyuser"
fi
