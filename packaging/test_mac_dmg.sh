#!/bin/bash
# Install Jace Browser from a downloaded .dmg like a person would, run its
# self-test, and remove it. Used by both the full and the quick Mac builds.
#   JACE_SELF_TEST_OUT=... packaging/test_mac_dmg.sh dist/JaceBrowser-*.dmg
set -ex
DMG="$1"
# The Intel build runs through Rosetta on this Apple Silicon machine.
if [ "$JACE_MAC_ARCH" = x86_64 ]; then softwareupdate --install-rosetta --agree-to-license || true; fi
# mark it as downloaded from the internet, like Safari does
xattr -w com.apple.quarantine "0081;$(printf %x $(date +%s));Safari;" "$DMG"
hdiutil attach -nobrowse -mountpoint /Volumes/JaceBrowser "$DMG"
test -L /Volumes/JaceBrowser/Applications
ditto "/Volumes/JaceBrowser/Jace Browser.app" "/Applications/Jace Browser.app"
hdiutil detach /Volumes/JaceBrowser
APP="/Applications/Jace Browser.app"
codesign --verify --deep --strict "$APP"
test -x "$APP/Contents/Resources/jacebrowser/bin/jace-usb-helper"
test -f "$APP/Contents/Resources/distribution/policies.json"
mkdir -p "$RUNNER_TEMP/profile"
# (macOS has no `timeout` command; perl's alarm does the same)
perl -e 'alarm 300; exec @ARGV' "$APP/Contents/MacOS/jace" --headless -no-remote -profile "$RUNNER_TEMP/profile" || true
cat "$JACE_SELF_TEST_OUT"
grep -q "SELF-TEST OK" "$JACE_SELF_TEST_OUT"
rm -rf "$APP"
echo "MAC INSTALLER OK"
