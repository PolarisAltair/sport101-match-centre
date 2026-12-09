#!/usr/bin/env bash
# Sport101 Officials on Android, from the Terminal only (no Android Studio window needed).
#
#   bash scripts/android.sh setup      once: SDK parts + an Android 16 emulator with Google Play
#   bash scripts/android.sh run        start the emulator if needed, build the debug app, install it and open it
#   bash scripts/android.sh start      only start the emulator, in this window
#   bash scripts/android.sh restart    close and reopen the app (no rebuild)
#   bash scripts/android.sh stop       shut the emulator down
#   bash scripts/android.sh lock       turn the emulator's screen off (as if locked in a pocket)
#   bash scripts/android.sh wake       turn it back on
#   bash scripts/android.sh button     press the earpiece play/pause button (push-to-talk)
#   bash scripts/android.sh record     record the screen (Ctrl+C to stop; saved to ~/Desktop)
#   bash scripts/android.sh logs       show the app's log (Ctrl+C to stop)
#   bash scripts/android.sh release 1 1.0   build the signed Play bundle (versionCode, versionName)
#   bash scripts/android.sh doctor     show what is installed
#
# Run from the officials folder. Needs the Java that Android Studio downloaded (JBR 21; JDK 25 breaks Gradle).
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
APP_ID="ae.sport101.officials"
AVD="sport101_api36"
API=36

# ---------- Java ----------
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
mkdir -p "$ANDROID_HOME"
SDKM="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
AVDM="$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
ADB="$ANDROID_HOME/platform-tools/adb"
EMU="$ANDROID_HOME/emulator/emulator"
case "$(uname -m)" in arm64) ABI=arm64-v8a ;; *) ABI=x86_64 ;; esac
IMAGE="system-images;android-$API;google_apis_playstore;$ABI"

need_cmdline_tools() {
  [[ -x "$SDKM" ]] && return
  echo "Getting the Android command-line tools…"
  if command -v brew >/dev/null; then
    brew install --cask android-commandlinetools
    local src; src="$(brew --prefix)/share/android-commandlinetools/cmdline-tools/latest"
    mkdir -p "$ANDROID_HOME/cmdline-tools"; rm -rf "$ANDROID_HOME/cmdline-tools/latest"; cp -R "$src" "$ANDROID_HOME/cmdline-tools/latest"
  else
    echo "Install Homebrew first (https://brew.sh), or download 'Command line tools only' for Mac from"
    echo "https://developer.android.com/studio#command-line-tools-only and unzip it so that this exists:"
    echo "  $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"; exit 1
  fi
}

write_local_properties() { echo "sdk.dir=$ANDROID_HOME" > "$HERE/android/local.properties"; }

emu_args() {
  EMU_ARGS=(-avd "$AVD" -no-snapshot-save -gpu auto)
  if "$EMU" -help 2>&1 | grep -q -- '-allow-host-audio'; then EMU_ARGS+=(-allow-host-audio); fi
}
emu_running() { pgrep -f "qemu.*$AVD|emulator.*-avd $AVD" >/dev/null 2>&1; }
booted() {
  "$ADB" devices 2>/dev/null | grep -q '^emulator-[0-9]*[[:space:]]*device$' &&
  [[ "$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]]
}
EMU_LOG="$HOME/Library/Logs/sport101-emulator.log"
# Starts the emulator in the background if needed, then waits until Android has finished booting.
need_device() {
  [[ -x "$ADB" && -x "$EMU" ]] || { echo "Run setup first: bash scripts/android.sh setup"; exit 1; }
  booted && return
  if ! emu_running; then
    "$AVDM" list avd -c 2>/dev/null | grep -qx "$AVD" || { echo "No emulator made yet. Run: bash scripts/android.sh setup"; exit 1; }
    echo "Starting the emulator in the background (log: $EMU_LOG)."
    echo "If macOS asks whether qemu may use the microphone, allow it."
    mkdir -p "$(dirname "$EMU_LOG")"; emu_args
    nohup "$EMU" "${EMU_ARGS[@]}" >"$EMU_LOG" 2>&1 &
  fi
  echo -n "Waiting for Android to finish starting (the first time takes a few minutes)"
  "$ADB" start-server >/dev/null 2>&1 || true
  for _ in $(seq 1 200); do
    if booted; then echo " ready."; sleep 3; "$ADB" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true; "$ADB" shell wm dismiss-keyguard >/dev/null 2>&1 || true; return; fi
    if ! emu_running; then echo; echo "The emulator stopped. Last lines of its log:"; tail -n 25 "$EMU_LOG" 2>/dev/null; exit 1; fi
    echo -n "."; sleep 3
  done
  echo; echo "Still not ready after 10 minutes. Last lines of the log:"; tail -n 25 "$EMU_LOG" 2>/dev/null; exit 1
}

cmd="${1:-help}"; shift || true
case "$cmd" in
  setup)
    need_cmdline_tools
    yes | "$SDKM" --licenses >/dev/null || true
    "$SDKM" --install "platform-tools" "emulator" "platforms;android-$API" "build-tools;$API.0.0" "$IMAGE"
    if ! "$AVDM" list avd -c | grep -qx "$AVD"; then
      echo no | "$AVDM" create avd -n "$AVD" -k "$IMAGE" -d pixel_8
      # a phone-sized screen, hardware keys, keyboard from the Mac
      cfg="$HOME/.android/avd/$AVD.avd/config.ini"
      { echo "hw.keyboard=yes"; echo "hw.audioInput=yes"; echo "hw.audioOutput=yes"; } >> "$cfg"
    fi
    write_local_properties
    echo; echo "Done. Next: bash scripts/android.sh start   (then, in a second Terminal tab: bash scripts/android.sh run)"
    ;;
  start)
    [[ -x "$EMU" ]] || { echo "Run setup first: bash scripts/android.sh setup"; exit 1; }
    if emu_running; then echo "The emulator is already running."; exit 0; fi
    echo "Starting the emulator in this window (or just use 'run', which starts it in the background)."
    echo "macOS may ask whether qemu may use the microphone: allow it, for the voice test."
    emu_args; exec "$EMU" "${EMU_ARGS[@]}" "$@"
    ;;
  run)
    need_device
    write_local_properties
    cd "$HERE"; npm run sync
    cd android; ./gradlew --stop >/dev/null 2>&1 || true
    ./gradlew installDebug
    "$ADB" shell pm grant "$APP_ID" android.permission.RECORD_AUDIO 2>/dev/null || true
    "$ADB" shell pm grant "$APP_ID" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
    "$ADB" shell am force-stop "$APP_ID"     # so the new version opens, not the copy still in memory
    "$ADB" shell monkey -p "$APP_ID" -c android.intent.category.LAUNCHER 1 >/dev/null
    echo "Installed and opened on the emulator."
    ;;
  restart) need_device; "$ADB" shell am force-stop "$APP_ID"; "$ADB" shell monkey -p "$APP_ID" -c android.intent.category.LAUNCHER 1 >/dev/null; echo "App restarted." ;;
  stop)  "$ADB" emu kill >/dev/null 2>&1 && echo "Emulator shut down." || echo "No emulator running." ;;
  lock)  need_device; "$ADB" shell input keyevent KEYCODE_SLEEP; echo "Screen off." ;;
  wake)  need_device; "$ADB" shell input keyevent KEYCODE_WAKEUP; echo "Screen on (swipe up on the emulator if it shows the lock screen)." ;;
  button)
    need_device
    # goes to the app's media session, the same path as a Bluetooth earpiece's play/pause button
    "$ADB" shell cmd media_session dispatch play-pause && echo "Play/pause pressed."
    ;;
  record)
    need_device
    out="$HOME/Desktop/sport101-officials-$(date +%Y%m%d-%H%M%S).mp4"
    echo "Recording (up to 3 minutes). Press Ctrl+C to stop."
    trap 'sleep 2; "$ADB" pull /sdcard/sport101-rec.mp4 "$out" >/dev/null && "$ADB" shell rm /sdcard/sport101-rec.mp4; echo "Saved: $out"; exit 0' INT
    "$ADB" shell screenrecord --time-limit 180 /sdcard/sport101-rec.mp4 || true
    "$ADB" pull /sdcard/sport101-rec.mp4 "$out" >/dev/null && "$ADB" shell rm /sdcard/sport101-rec.mp4; echo "Saved: $out"
    ;;
  logs)
    need_device
    pid="$("$ADB" shell pidof "$APP_ID" | tr -d '\r')"
    [[ -n "$pid" ]] || { echo "The app isn't running. Open it first: bash scripts/android.sh run"; exit 1; }
    "$ADB" logcat --pid "$pid"
    ;;
  release)
    code="${1:?versionCode, e.g. bash scripts/android.sh release 1 1.0}"; name="${2:?versionName, e.g. 1.0}"
    export UPLOAD_KEYSTORE="${UPLOAD_KEYSTORE:-$HOME/.android-keys/sport101-upload.jks}"
    [[ -f "$UPLOAD_KEYSTORE" ]] || { echo "Upload key not found at $UPLOAD_KEYSTORE"; exit 1; }
    if [[ -z "${UPLOAD_KEY_PASSWORD:-}" ]]; then read -rsp "Upload key password: " UPLOAD_KEY_PASSWORD; echo; export UPLOAD_KEY_PASSWORD; fi
    write_local_properties
    cd "$HERE"; npm run sync
    cd android; ./gradlew --stop >/dev/null 2>&1 || true
    ./gradlew bundleRelease -PversionCode="$code" -PversionName="$name"
    unset UPLOAD_KEY_PASSWORD
    echo "Bundle: $HERE/android/app/build/outputs/bundle/release/app-release.aab"
    open "$HERE/android/app/build/outputs/bundle/release/" 2>/dev/null || true
    ;;
  doctor)
    echo "Java:        $JAVA_HOME"; java -version 2>&1 | head -1
    echo "Android SDK: $ANDROID_HOME"
    for t in "$SDKM" "$ADB" "$EMU"; do printf '  %-60s %s\n' "$t" "$([[ -x $t ]] && echo ok || echo missing)"; done
    [[ -x "$AVDM" ]] && { echo "Emulators:"; "$AVDM" list avd -c | sed 's/^/  /'; }
    [[ -x "$ADB" ]] && { echo "Running devices:"; "$ADB" devices | tail -n +2 | sed 's/^/  /'; }
    ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
