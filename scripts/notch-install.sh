#!/usr/bin/env bash
# Builds Flockbook Notch, wraps it into ~/Applications/Flockbook Notch.app (ad-hoc signed) and starts it with a
# LaunchAgent (dev.flockbook.notch: RunAtLoad, KeepAlive, log ~/Library/Logs/flockbook-notch.log).
#   scripts/notch-install.sh            build + install + (re)start
#   scripts/notch-install.sh --remove   stop it and delete the LaunchAgent and the app
# The app only needs NotchKit (Foundation) + AppKit/SwiftUI; it does not build HerdrKit.
set -euo pipefail
ROOT="${0%/*}/.."

LABEL="dev.flockbook.notch"
APP="$HOME/Applications/Flockbook Notch.app"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/flockbook-notch.log"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  rm -rf "$APP"
  echo "Flockbook Notch removed (app and LaunchAgent). Its folder and logs were left alone."
  exit 0
fi

# Swift 6.2 is needed (Package.swift): prefer swiftly's when the one on PATH is older.
export PATH="$HOME/.swiftly/bin:$PATH"   # swiftly's Swift first when installed; otherwise the one already on PATH
FLAGS=(--disable-keychain --disable-netrc)

swift build --package-path "$ROOT" -c release --product flockbook-notch "${FLAGS[@]}"
BIN="$(swift build --package-path "$ROOT" -c release --show-bin-path "${FLAGS[@]}")"

mkdir -p "$HOME/Applications" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/flockbook-notch" "$APP/Contents/MacOS/flockbook-notch"
cp "$ROOT/scripts/notch/Info.plist" "$APP/Contents/Info.plist"
codesign -s - --force "$APP"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Made by scripts/notch-install.sh: scripts/notch-install.sh --remove deletes this file. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$APP/Contents/MacOS/flockbook-notch</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Flockbook Notch installed: $APP"
echo "Check:  launchctl print $DOMAIN/$LABEL | grep -E 'state|pid'   ·   log: $LOG"
