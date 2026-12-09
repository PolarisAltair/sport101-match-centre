#!/usr/bin/env bash
# The Sport101 Ref watch app on a Wear OS emulator, from the Terminal only (no Android Studio window).
#   bash scripts/wear.sh setup     once: the Wear OS system image and a round watch emulator (about 2 GB)
#   bash scripts/wear.sh run       starts the watch emulator if needed, builds the app, installs and opens it
#   bash scripts/wear.sh start     starts the watch emulator in this window
#   bash scripts/wear.sh stop      shuts the watch emulator down
#   bash scripts/wear.sh restart   restarts the app (after a code change, use run)
#   bash scripts/wear.sh logs      the app's log
#   bash scripts/wear.sh doctor    what is installed
#
# Run from the wear folder. Uses the same Android SDK and Java as officials/scripts/android.sh, and its own port
# (5556), so the phone emulator (5554) can run at the same time.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP_ID="ae.sport101.refwatch"
AVD="sport101_wear"
API=34
PORT=5556
SERIAL="emulator-$PORT"

# ---------- Java 21 (Android Studio's own, or Temurin) ----------
if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]] || ! "${JAVA_HOME}/bin/java" -version 2>&1 | grep -q '"21'; then
  for j in "$HOME"/Library/Java/JavaVirtualMachines/jbr-21*/Contents/Home \
           "/Applications/Android Studio.app/Contents/jbr/Contents/Home" \
           /Library/Java/JavaVirtualMachines/*21*/Contents/Home; do
    if [[ -x "$j/bin/java" ]]; then export JAVA_HOME="$j"; break; fi
  done
fi
[[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/java" ]] || { echo "No Java 21 found. Install one: brew install --cask temurin@21"; exit 1; }
export PATH="$JAVA_HOME/bin:$PATH"

# ---------- Android SDK ----------
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
SDKM="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
AVDM="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
ADB="$ANDROID_HOME/platform-tools/adb"
EMU="$ANDROID_HOME/emulator/emulator"
case "$(uname -m)" in arm64) ABI=arm64-v8a ;; *) ABI=x86_64 ;; esac
IMAGE="system-images;android-$API;android-wear;$ABI"
A() { "$ADB" -s "$SERIAL" "$@"; }

emu_running() { pgrep -f "emulator.*-avd $AVD|qemu.*$AVD" >/dev/null 2>&1; }
booted() { [[ "$(A shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]]; }
LOG="$HOME/Library/Logs/sport101-wear-emulator.log"
need_device() {
  [[ -x "$ADB" && -x "$EMU" ]] || { echo "Run setup first: bash scripts/wear.sh setup"; exit 1; }
  booted && return
  if ! emu_running; then
    "$AVDM" list avd -c 2>/dev/null | grep -qx "$AVD" || { echo "No watch emulator yet. Run: bash scripts/wear.sh setup"; exit 1; }
    echo "Starting the watch emulator in the background (log: $LOG)."
    mkdir -p "$(dirname "$LOG")"
    nohup "$EMU" -avd "$AVD" -port "$PORT" -no-snapshot-save -gpu auto >"$LOG" 2>&1 &
  fi
  echo -n "Waiting for Wear OS to finish starting (the first time takes a few minutes)"
  "$ADB" start-server >/dev/null 2>&1 || true
  for _ in $(seq 1 200); do
    if booted; then echo " ready."; sleep 3; A shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true; return; fi
    if ! emu_running; then echo; echo "The watch emulator stopped. Last lines of its log:"; tail -n 25 "$LOG" 2>/dev/null; exit 1; fi
    echo -n "."; sleep 3
  done
  echo; echo "Still not ready after 10 minutes. Last lines of the log:"; tail -n 25 "$LOG"; exit 1
}
launch() { A shell am force-stop "$APP_ID" >/dev/null 2>&1 || true; A shell am start -n "$APP_ID/.MainActivity" >/dev/null; echo "The Ref app is open on the watch emulator."; }

cmd="${1:-help}"; shift || true
case "$cmd" in
  setup)
    [[ -x "$SDKM" ]] || { echo "The Android command-line tools are missing. Run the phone setup first: cd ../officials && bash scripts/android.sh setup"; exit 1; }
    yes | "$SDKM" --licenses >/dev/null || true
    "$SDKM" --install "platform-tools" "emulator" "platforms;android-35" "build-tools;35.0.0" "$IMAGE"
    if ! "$AVDM" list avd -c | grep -qx "$AVD"; then
      echo no | "$AVDM" create avd -n "$AVD" -k "$IMAGE" -d wearos_small_round
      echo "hw.keyboard=yes" >> "$HOME/.android/avd/$AVD.avd/config.ini"   # type the pairing code from the Mac keyboard
    fi
    echo "sdk.dir=$ANDROID_HOME" > "$HERE/local.properties"
    echo; echo "Done. Next: bash scripts/wear.sh run"
    ;;
  start)
    [[ -x "$EMU" ]] || { echo "Run setup first: bash scripts/wear.sh setup"; exit 1; }
    if emu_running; then echo "The watch emulator is already running."; exit 0; fi
    exec "$EMU" -avd "$AVD" -port "$PORT" -no-snapshot-save -gpu auto "$@"
    ;;
  run)
    need_device
    echo "sdk.dir=$ANDROID_HOME" > "$HERE/local.properties"
    cd "$HERE"
    bash ./gradlew --quiet assembleDebug
    A install -r app/build/outputs/apk/debug/app-debug.apk >/dev/null
    launch
    ;;
  restart) need_device; launch ;;
  stop) A emu kill >/dev/null 2>&1 && echo "Watch emulator stopped." || echo "The watch emulator isn't running." ;;
  logs) A logcat --pid="$(A shell pidof -s "$APP_ID" | tr -d '\r')" ;;
  doctor)
    echo "Java:    $JAVA_HOME"; echo "SDK:     $ANDROID_HOME"; echo "Image:   $IMAGE"
    [[ -x "$AVDM" ]] && { echo "Emulators:"; "$AVDM" list avd -c | sed 's/^/  /'; }
    [[ -x "$ADB" ]] && { echo "Running:"; "$ADB" devices | sed '1d;/^$/d;s/^/  /'; }
    ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
