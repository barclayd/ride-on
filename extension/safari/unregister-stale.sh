#!/bin/sh
# Safari runs every registered copy of the extension at once, each with its own background but one
# shared storage.local. Builds left in another DerivedData folder, a worktree, an archive or a
# -derivedDataPath scratch folder then fail the current build's writes (SQLITE_BUSY), draw their
# own, older Journeys strip and answer each other's sign-in, so a fix looks like it never landed.
# This keeps one copy: the app given, or else the newest registered build that isn't an archive's.
# Unregistering alone doesn't last: macOS registers a copy again while it's still on disk. So other
# builds' copies (anything under Build/Products) are deleted too; their next build makes them again.
# Usage: unregister-stale.sh [path/to/RideOn.app]
set -eu
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
appex=/Contents/PlugIns/RideOnExtension.appex
real() { (cd "$1" 2>/dev/null && pwd -P) || true; }

# Each line ends "<registered at>\t<path>"; newest first.
registered=$(pluginkit -m -A -D -v -i com.danbarclay.rideon.Extension |
  awk -F'\t' '/\.appex$/ { print $(NF-1) "\t" $NF }' | sort -r | cut -f2)
# Unregistered copies still on disk, which macOS can register again.
on_disk=$({
  mdfind 'kMDItemFSName == "RideOn.app"' 2>/dev/null || true
  ls -d "$HOME"/Library/Developer/Xcode/DerivedData/*/Build/Products/*/RideOn.app 2>/dev/null || true
} | while IFS= read -r app; do
  if [ -d "$app$appex" ]; then printf '%s\n' "$app$appex"; fi
done)

if [ $# -gt 0 ]; then
  keep=$(real "$1")
else
  newest=$(printf '%s\n' "$registered" | grep -v -e '/ArchiveIntermediates/' -e '\.xcarchive/' | head -n 1)
  [ -n "$newest" ] || newest=$(printf '%s\n' "$registered" | head -n 1)
  [ -n "$newest" ] || exit 0
  keep=$(real "${newest%"$appex"}")
fi
[ -n "$keep" ] || { echo "No app to keep at ${1:-$newest}" >&2; exit 1; }

printf '%s\n%s\n' "$registered" "$on_disk" | while IFS= read -r copy; do
  [ -n "$copy" ] || continue
  resolved=$(real "$copy")
  printf '%s\n' "${resolved:-$copy}"
done | sort -u | while IFS= read -r copy; do
  app=${copy%"$appex"}
  [ "$app" = "$keep" ] && continue
  pluginkit -r "$copy" 2>/dev/null || true
  "$lsregister" -u "$app" 2>/dev/null || true
  case $app in
    "$copy") echo "Unregistered the Safari extension in $copy" ;;
    */Build/Products/*/RideOn.app)
      rm -rf "$app"
      echo "Deleted the older Ride On build in $app"
      ;;
    *) echo "Unregistered the Safari extension in $app (delete it, or macOS can register it again)" ;;
  esac
done
echo "Safari runs Ride On from $keep"
