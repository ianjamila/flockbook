#!/usr/bin/env bash
# Runs the NotchKit unit tests of a worktree without touching its own Package.swift: builds a throwaway Swift package
# whose Sources/NotchKit and Tests/NotchKitTests are fresh COPIES of that worktree's folders (replaced on every run, so
# the run tests exactly the tree it was given and nothing links back into the worktree), then runs `swift test` there.
# The build dir's .build is kept between runs, so builds stay incremental.
#   scripts/notch-swiftcheck.sh <worktree-path> [build-dir]
# build-dir defaults to ${TMPDIR:-/tmp}/notch-swiftcheck; it is large, so keep it OUT of any repo or notes folder. It is
# made absolute first and refused (exit 2) when it is the worktree, holds it, sits inside it, holds a .git, or is a
# non-empty folder without this script's `.notch-swiftcheck` marker (written on first use).
# Toolchain: the package needs Swift tools >= 6.2. The system swift may be older (6.0.3 here); swiftly's 6.2.x is reached
# through $HOME/.swiftly/bin, which this script puts first on PATH. It fails with a clear message when swift is still < 6.2.
# The test target links the Command Line Tools' Testing frameworks (same -F flags as the scratch package it is modelled on).
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ]; then echo "usage: ${0##*/} <worktree-path> [build-dir]" >&2; exit 2; fi
WT="$(cd "$1" 2>/dev/null && pwd -P)" || { echo "not a folder: $1" >&2; exit 2; }
if ! git -C "$WT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then echo "not a git worktree: $WT" >&2; exit 2; fi
if [ ! -d "$WT/Sources/NotchKit" ]; then echo "no Sources/NotchKit in $WT: not the flockbook-plus worktree" >&2; exit 2; fi
if [ ! -d "$WT/Tests/NotchKitTests" ]; then echo "no Tests/NotchKitTests in $WT" >&2; exit 2; fi

export PATH="$HOME/.swiftly/bin:$PATH"
VERSION_LINE="$(swift --version 2>&1 | head -n 1 || true)"
VERSION="$(printf '%s' "$VERSION_LINE" | sed -n 's/.*Swift version \([0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')"
MAJOR="${VERSION%%.*}"
MINOR="${VERSION#*.}"
OLD=yes
if [ -n "$VERSION" ]; then
  if [ "$MAJOR" -gt 6 ]; then OLD=no; fi
  if [ "$MAJOR" -eq 6 ] && [ "$MINOR" -ge 2 ]; then OLD=no; fi
fi
if [ "$OLD" = yes ]; then
  echo "Swift 6.2 or newer is needed (found: ${VERSION_LINE:-none}). Install it with swiftly (it lives in \$HOME/.swiftly/bin) and rerun." >&2
  exit 1
fi

PKG="${2:-${TMPDIR:-/tmp}/notch-swiftcheck}"
mkdir -p "$PKG"
PKG="$(cd "$PKG" && pwd -P)"   # absolute, symlinks resolved: the checks below compare real paths
# The build dir gets `rm -rf` on two of its folders on every run: it must never be, hold or sit inside the worktree
# (or any git checkout), and a folder that is not this script's own (marker file) is refused unless it is empty.
case "$PKG/" in "$WT/"*) echo "build dir $PKG is the worktree or inside it: pick a folder outside" >&2; exit 2 ;; esac
case "$WT/" in "$PKG/"*) echo "build dir $PKG holds the worktree $WT: pick a folder outside" >&2; exit 2 ;; esac
if [ -e "$PKG/.git" ]; then echo "build dir $PKG holds a .git: pick a folder that is not a checkout" >&2; exit 2; fi
if [ ! -e "$PKG/.notch-swiftcheck" ]; then
  if [ -n "$(ls -A "$PKG")" ]; then echo "build dir $PKG is not empty and has no .notch-swiftcheck marker (not made by this script): pick an empty or new folder" >&2; exit 2; fi
  touch "$PKG/.notch-swiftcheck"
fi
mkdir -p "$PKG/Sources" "$PKG/Tests"
rm -rf "$PKG/Sources/NotchKit" "$PKG/Tests/NotchKitTests"
cp -R "$WT/Sources/NotchKit" "$PKG/Sources/NotchKit"
cp -R "$WT/Tests/NotchKitTests" "$PKG/Tests/NotchKitTests"
cd "$PKG"
FW=/Library/Developer/CommandLineTools/Library/Developer/Frameworks
cat > Package.swift <<PKGEOF
// swift-tools-version: 6.2
import PackageDescription

// Made by scripts/notch-swiftcheck.sh: builds the worktree's NotchKit + NotchKitTests from copies of its folders.
let package = Package(
    name: "NotchSwiftCheck",
    platforms: [.macOS("15.0")],
    targets: [
        .target(name: "NotchKit"),
        .testTarget(
            name: "NotchKitTests",
            dependencies: ["NotchKit"],
            swiftSettings: [.unsafeFlags(["-F", "$FW"])],
            linkerSettings: [.unsafeFlags(["-F", "$FW", "-Xlinker", "-rpath", "-Xlinker", "$FW"])]
        ),
    ]
)
PKGEOF

swift test --disable-keychain --disable-netrc
