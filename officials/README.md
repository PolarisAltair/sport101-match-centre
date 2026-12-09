# Sport101 Officials (iPhone and Android)

One installed app for match officials, built from the website's own code so both always match:

- **Referee or assistant referee**: the referee app (`/ref/`)
- **4th or 5th official**: the 4th official app (`/fourth/`)
- **Pitch hub**: the phone at halfway with the referee's lapel mic receiver (`/voice/hub.html`)

The first start asks which one; the app then opens it directly. Switch from the menu (referee and 4th official) or the hub screen.

What the installed app adds to the web versions:

| | Web app | Installed app |
| --- | --- | --- |
| Voice with the screen locked | Stops | Android: keeps running (a "Match Comms" notification shows). iPhone: background audio is switched on; **to be confirmed on a real iPhone** (see Testing) |
| Earpiece button | Only while the app is on screen, on some phones | Pressing the earpiece's play/pause button starts and stops push-to-talk, also from the lock screen |
| Bluetooth earpiece microphone | Phone's choice | Call audio, preferring the Bluetooth headset's microphone |
| Screen on during voice | Only where the browser allows | Always |

Pages come from inside the app; it talks to `https://app.sport101.ae` (the server allows the app's origins for `/api` only). Change the server with `SPORT101_API=https://… npm run build`.

## Build and run on your Mac

You need Node.js 22 and **Xcode** (current version). Android needs no Android Studio window: `scripts/android.sh` does everything from the Terminal, on an emulator (no Android phone needed).

```bash
cd ~/Documents/1.Business/2.Sports-101/rugby-match-centre/officials
npm install
```

After any change to the website's referee app, hub or voice files, run `npm run sync` to copy them into both apps (`android.sh run` and `release` do it for you).

### Android, from the Terminal (emulator)

```bash
bash scripts/android.sh setup     # once: command-line tools (Homebrew), SDK 36, a Pixel 8 emulator with Google Play
bash scripts/android.sh run       # starts the emulator if needed and waits for it, builds the debug app, installs and opens it
```

Also: `stop` (shut the emulator down), `start` (run the emulator in this window instead of the background; its log is otherwise in `~/Library/Logs/sport101-emulator.log`), `lock` / `wake` (screen off and on), `button` (the earpiece's play/pause button, sent to the app's media session like a Bluetooth earpiece), `record` (screen video to the Desktop, Ctrl+C to stop), `logs`, `doctor` (what's installed), `release <versionCode> <versionName>` (signed Play bundle). It finds Android Studio's JBR 21 Java by itself and writes `android/local.properties` (not in the project).

The emulator uses the Mac's microphone (`-allow-host-audio`; allow it when macOS asks). It can't test a Bluetooth earpiece, the Lark receiver or the real lock-screen behaviour of a particular phone: ask one closed tester with an Android phone to run Testing checklist 2 to 4.

This is a separate app from the watch app (`ae.sport101.officials`, not `ae.sport101.refwatch`), so it doesn't touch the watch app's Play listing.

### iPhone

```bash
npm run ios              # builds the web files, copies them in, opens Xcode
```

In Xcode: select the **App** target → **Signing & Capabilities** → **Team**: your Apple ID. Until the developer account is approved, your free "Personal Team" works for your own iPhone (the app then needs re-installing every 7 days). If Xcode says the bundle identifier is taken, change it to e.g. `ae.sport101.officials.emil`. Connect the iPhone, choose it at the top, press **Run ▶**. On the iPhone, the first time: **Settings → General → VPN & Device Management** → trust your developer certificate.

### Google Play release bundle

Signed with the same Google Play upload key as the watch app (`~/.android-keys/sport101-upload.jks`; the file and its password stay in your password manager, never in the project). Raise `versionCode` for every upload.

```bash
cd ~/Documents/1.Business/2.Sports-101/rugby-match-centre/officials
bash scripts/android.sh release 1 1.0     # asks for the upload key password (nothing shows as you type)
```

Store graphics (icon 512, feature graphic 1024×500, phone screenshots 1080×1920) are made from the demo data; the full Play Console walk-through is in the project's step guide.

## Testing checklist

1. **Start screen** → Referee → sign in (demo referees: `demo.refNN@example.com`, PIN 246810). The match list loads; restart the app and it opens the referee app straight away.
2. **Voice, AR with the screen locked** (the main reason for the installed app): in the admin switch voice on for a match where your test account is AR1, AR2 or 4th official; on the Mac open **Listen live**. In the app open the match → **Join**, pair a Bluetooth earpiece, **lock the phone**, press the earpiece's play/pause button: rising beep, the Mac hears you; press again: falling beep.
3. **Referee hearing with the screen locked**: join as the referee, lock the phone, talk from the AR phone: the referee hears it in the earpiece.
4. **Pitch hub**: choose Pitch hub, paste the hub link, plug in the Lark receiver, **Start**. The screen stays on.

If on the iPhone the sound stops when the phone is locked (Apple can pause the web view's microphone in the background), the next step is a native voice module for iPhone, using LiveKit's own iOS library behind the same buttons. Android doesn't need it.

## Where things are

| | |
| --- | --- |
| `scripts/build-web.mjs` | Builds `www/` from `../public/ref` and `../public/voice`: start screen, `referee.html`, `fourth.html`, `hub.html` |
| `android/app/src/main/java/ae/sport101/officials/` | `OfficialsAudioPlugin` (voice in the background, earpiece button), `VoiceService` (the notification that keeps it running) |
| `ios/App/App/AppDelegate.swift` | `OfficialsAudioPlugin` and `MainViewController` (kept in this file so the Xcode project needs no changes) |
| `ios/App/App/Info.plist` | Microphone and Bluetooth wording; background mode "audio" |
| `assets/` | Icon and splash sources (`npx @capacitor/assets generate` remakes all sizes) |
