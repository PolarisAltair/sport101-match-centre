# Ref for Wear OS (Android watches)

The Android-watch version of the referee app, with the same features as the Apple Watch app:
pairing code, 15s/7s setup (half length, sin bin and 20-minute red times, count up or down, jersey colours),
kick-off / time off / time on, two team buttons in jersey colours, try → conversion shot clock → kicker
(made or missed), penalty and drop goals, cards, Tactical / Injury / HIA (12 min real time) / Blood
(15 min match time) replacements with **Back on**, greyed-out players who aren't on the pitch,
a big **Say number** voice button, undo, the match log, full-time notes and submit.
Everything is saved on the watch first and uploads when there's signal; one device records each match.

Runs on Wear OS 3 and later: Samsung Galaxy Watch 4 and newer, Google Pixel Watch, TicWatch, etc.
It doesn't need a phone app: it uses the watch's own Wi-Fi/LTE or the paired phone's connection.

**New match** (no fixture, works before pairing) behaves exactly as on the Apple Watch: colours and shirt numbers only, uploads at full time once paired, deleted from the watch after 30 days. Long-press an unscheduled match in the list to delete it (before kick-off or once uploaded).

## Build and try it on your Mac (emulator)

**From the Terminal (no Android Studio):** in this `wear` folder, `bash scripts/wear.sh setup` once (needs the Android command-line tools from `officials/scripts/android.sh setup`), then `bash scripts/wear.sh run`: it starts a round Wear OS emulator (port 5556, so the phone emulator can run too), builds the app, installs and opens it. `stop`, `restart`, `logs`, `doctor` as for the phone. Then pair as in step 5 below.

**With Android Studio:**

1. Install **Android Studio** (free) from developer.android.com/studio. Choose the **Mac with Intel chip** download.
2. **File → Open** and choose this `wear` folder. Let it finish "Gradle sync". If it offers to install a missing SDK
   platform (Android 15 / API 35), accept. If it offers to upgrade the Android Gradle plugin, it is safe to decline.
3. **Tools → Device Manager → Create virtual device → Wear OS → Wear OS Small Round** → pick the newest
   **x86_64** system image → Finish. Press ▶ to start it.
4. Press the green **Run** ▶ at the top. The app ("Ref") opens on the emulator.
5. Pair it:
   - **Against your Mac's demo server** (recommended for testing): start the server on the Mac (`npm start` in
     `rugby-match-centre`), then on the watch tap **Server: app.sport101.ae** at the bottom of the pair screen so it
     says **Server: Mac (testing)**. On the Mac, open `http://localhost:3000/ref/`, sign in as
     `sara.ref@example.com` / `123456`, **Menu → Pair watch**, and type the code on the watch.
   - **Against the live site**: leave the server as app.sport101.ae and pair from `https://app.sport101.ae/ref/`.
     Matches recorded this way are real data.

Voice input ("Say number") needs a watch or emulator image with Google speech services; on some emulators it shows
"Voice input isn't available". The number buttons always work.

## Install on a real Android watch (for testing)

1. On the watch: **Settings → About watch → Software information → tap Software version** several times (Galaxy) or tap
   **Build number** (others) to enable Developer options. Then **Developer options → ADB debugging** and **Wireless debugging** on.
2. In Android Studio: **Device Manager → Pair devices using Wi-Fi**, and follow the code shown on the watch
   (the watch and Mac must be on the same Wi-Fi).
3. Choose the watch in the device list and press **Run**.

## Give it to referees (Google Play)

Store text, graphics and the answers for every Play Console form are in `store/PLAY-LISTING.md`.

**1. Create the upload key (once).** Keep the file and its password in your password manager; never put them in the project.

```bash
mkdir -p ~/.android-keys
"$(/usr/libexec/java_home -v 21)/bin/keytool" -genkeypair -v -keystore ~/.android-keys/sport101-upload.jks \
  -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

**2. Build the release bundle** (from this `wear` folder). Raise the version number for every upload:

```bash
export JAVA_HOME=$(/usr/libexec/java_home -v 21)
export UPLOAD_KEYSTORE=~/.android-keys/sport101-upload.jks
read -s UPLOAD_KEY_PASSWORD; export UPLOAD_KEY_PASSWORD      # type the key password, then Enter
./gradlew bundleRelease -PversionCode=1 -PversionName=1.0
open app/build/outputs/bundle/release/
```

Upload `app-release.aab` in Play Console. On the first upload accept **Play App Signing** (Google keeps the real signing key; yours is only the upload key).

**3. Screenshots** (square, from the running emulator):

```bash
~/Library/Android/sdk/platform-tools/adb exec-out screencap -p > ~/Desktop/ref-1.png
```

Take 3–5: match list, match clock with score, number picker, card or sin bin, full time.

## How it's put together

| File | What it does |
| --- | --- |
| `core/MatchStore.kt` | All match logic: clock, setup, scoring, cards, replacements, sin bins, HIA/blood timers, who's on the pitch, upload and submit. Same rules as the Apple Watch app. |
| `core/Models.kt` | The server's data (fixtures, rules, events) and how each match is saved on the watch. |
| `core/UrlHttp.kt` | Talks to `https://app.sport101.ae` (or the Mac when testing). |
| `MatchService.kt` | Runs from kick-off to full time: keeps the watch awake with the screen off and shows the match on the watch face. |
| `ui/` | The screens (Compose for Wear OS). |
| `tools/CoreTest.kt` | Plays a full match through the logic without Android; `tools/LiveTest.kt` plays one against a running server. |

The `core` folder has no Android code, so it was tested before release: a whole simulated match (7s laws, custom
half and sin bin, time off, sin bin expiry and buzz, HIA and blood timers, return, undo, end-of-half buzz, restart
mid-match, submit, one-recorder lock-out, spoken numbers), every event checked by the server's own validator, and
a live match played against the real server.

## Referee fitness

During a match the app reads the step counter and heart-rate sensor (it asks for the activity and body sensor permissions once). It doesn't start a workout, so the referee's own fitness app can run at the same time. After full time it sends steps, distance (estimated from steps) and heart rate to the referee page (phone app → My fitness).
