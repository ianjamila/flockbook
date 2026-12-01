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

# Build the new bundle BESIDE the old one and sign it there: a failing cp or codesign (set -e stops the script with that
# command's own stderr) leaves the installed app untouched. Only then is the old one moved aside and the new one moved in.
NEW="$APP.new"
OLD="$APP.old"
SWAPPED=no
# bootstrap fails with an I/O error while the old job is still going away (live 12-01: longer than 5 s, twice in a
# row): retry (every 0.5 s, the given number of times). Every failed attempt's stderr is printed (try N: ...), so a
# changing reason is not lost. 0 = started.
bootstrap_agent() {
  local tries=$1 i why
  for i in $(seq 1 "$tries"); do
    if why="$(launchctl bootstrap "$DOMAIN" "$PLIST" 2>&1)"; then
      AGENT=started
      if [ "$i" -gt 1 ]; then echo "launchd started it on try $i"; fi
      return 0
    fi
    echo "launchctl bootstrap, try $i: $why" >&2
    sleep 0.5
  done
  return 1
}
AGENT=running   # running -> stopped (after bootout) -> tried (the bootstrap loop below ran and prints its own manual line) -> started
cleanup() {   # runs on every exit: a half-built bundle never stays; a swap that did not finish puts the old app back
  local status=$?
  rm -rf "$NEW"
  if [ "$SWAPPED" = half ] && [ -d "$OLD" ]; then rm -rf "$APP"; mv "$OLD" "$APP"; fi
  # bootout ran but the agent never came back: do not leave the Mac without the notch. Restart it from the plist that
  # is on disk (the old one when the run died before writing the new one), waiting up to 10 s for the old job to go
  # away; the manual line is printed only when that fails too.
  if [ "$AGENT" = stopped ]; then
    if [ -f "$PLIST" ] && bootstrap_agent 20; then
      echo "restarted the previous version" >&2
    else
      echo "Flockbook Notch was stopped and is not running. Start it by hand:  launchctl bootstrap $DOMAIN $PLIST" >&2
    fi
  fi
  return $status
}
trap cleanup EXIT
rm -rf "$NEW"
if [ -d "$OLD" ]; then   # left by a run that was killed between the two mv: when the app is missing it IS the app
  if [ -d "$APP" ]; then rm -rf "$OLD"; else mv "$OLD" "$APP"; fi
fi
mkdir -p "$NEW/Contents/MacOS" "$NEW/Contents/Resources"
cp "$BIN/flockbook-notch" "$NEW/Contents/MacOS/flockbook-notch"
cp "$ROOT/scripts/notch/Info.plist" "$NEW/Contents/Info.plist"
codesign -s - --force "$NEW"

# Stop the running copy BEFORE its bundle is replaced (bootout is asynchronous: the retry below waits for it to finish).
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
AGENT=stopped
if [ -d "$APP" ]; then mv "$APP" "$OLD"; fi
SWAPPED=half
mv "$NEW" "$APP"
codesign --verify "$APP"   # a bundle that does not verify after the move counts as a failed swap: cleanup puts the old one back
SWAPPED=done
rm -rf "$OLD"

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

AGENT=tried
if ! bootstrap_agent 60; then   # up to 30 s
  echo "Flockbook Notch is installed but launchd would not start it within 30 s (last answer above). Try:  launchctl bootstrap $DOMAIN $PLIST" >&2
  exit 1
fi
echo "Flockbook Notch installed: $APP"
echo "Check:  launchctl print $DOMAIN/$LABEL | grep -E 'state|pid'   ·   log: $LOG"
