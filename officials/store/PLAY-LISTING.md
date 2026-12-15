# Sport101 Officials — Google Play listing and Console answers

Package: `ae.sport101.officials` · Account: Polaris Altair (organization)

## Store listing (Grow users → Store presence → Main store listing)

**App name** (30 max): Sport101 Officials

**Short description** (80 max):
Referee, 4th official and match comms app for Sport101 competitions.

**Full description** (4000 max):

Sport101 Officials is the app for match officials in competitions run on the Sport101 Match Centre: referees, assistant referees, 4th and 5th officials and referee coaches. Rugby, netball, basketball, football and cricket.

RECORD THE MATCH
• Match clock, scores, cards, sin bins and replacements, with HIA and blood timers
• Works without signal: everything is stored on the phone and uploads when it reconnects, never counted twice
• Correct an event's time or delete it before the report is submitted
• Submit the match report; results, tables and the official PDF update straight away
• Pair a Wear OS or Apple Watch with a 6-digit code and referee from the wrist

MATCH COMMS
• Push-to-talk for assistant referees and the 4th official; open mic for the referee
• Keeps working with the screen locked in an armband
• Bluetooth earpiece microphone and the earpiece button, or a Bluetooth clicker, as the talk button

YOUR APPOINTMENTS
• Accept or decline appointments; tournament invitations
• Mark the days you're unavailable
• Card reports, game plans, coach reviews and your season plan
• My dues: fees earned and paid; My fitness from your watch
• World Rugby certificates with expiry reminders

Accounts are created by your referee manager. Sign in with the email and PIN they give you.

**App icon (512 × 512):** store/play-icon-512.png
**Feature graphic (1024 × 500):** reuse `wear/store/play-feature-1024x500.png`
**Phone screenshots:** 2–8, from the emulator (`bash scripts/android.sh run`, then the emulator's camera button or `adb exec-out screencap -p > ~/Desktop/officials-1.png`): match list, match screen with score, card sin bin, Match Comms bar, My appointments.
**Category:** Sports
**Contact email:** info@sport101.ae · **Website:** https://sport101.net
**Privacy policy:** https://app.sport101.ae/privacy

## App content (Policy → App content)

| Form | Answer |
| --- | --- |
| Privacy policy | https://app.sport101.ae/privacy |
| Ads | No |
| App access | All or some functionality is restricted → the same "Google Play Review" referee login as Sport101 Ref (email and PIN typed in Play Console only). Instructions: "Open the app and sign in with the email and PIN below. The appointed test match is listed; open it to see the match screen. Match Comms is switched on for that match." |
| Content rating | "All other app types"; No to violence, sexual content, gambling, controlled substances. **User-generated content / users interact: Yes** (officials talk to each other in Match Comms; match notes and reports), not shared publicly. Expected: Everyone / PEGI 3 |
| Target audience | 18 and over. Not designed for children |
| News app | No |
| Government app | No |
| Financial features | None (fees are shown, not paid through the app) |
| Health apps | No (fitness figures come from the watch apps) |
| Foreground service | **Microphone** and **Media playback**: "Match officials' voice comms (push-to-talk and the referee's open mic) during a match, kept running when the phone is locked in an armband. Starts when the official joins the match's voice channel, stops when they leave." Video if asked: emulator recording (`bash scripts/android.sh record`) joining voice, locking the screen, talking. |

## Data safety
- Collects user data: **Yes**. Shares: **No** (match results are published by the league, which is the service's purpose, not sharing with third parties).
- Encrypted in transit: **Yes**. Deletion on request: **Yes** (info@sport101.ae).
- Collected, purpose **App functionality** (and **Account management** where marked), not processed ephemerally:
  - **Personal info → Name, Email address** (Required; Account management).
  - **Personal info → Phone number, Address** (Optional; the official's profile for fees and travel).
  - **Audio → Voice or sound recordings** (Optional; Match Comms recordings kept for referee managers).
  - **Files and docs** (Optional; certificate PDFs or photos the official uploads).
  - **App activity → Other user-generated content** (Required; match events, notes, card reports, game plans, availability).
  - **Device or other IDs** (Required; device identifier for safe uploads and one recorder per match).
- Not collected: location, contacts, photos/videos (certificate photos go under Files and docs), health and fitness (sent by the watch apps), financial info, web history.

## Release (Test and release → Testing → Internal testing)
Build: `bash scripts/android.sh release <versionCode> <versionName>` (raise versionCode every upload). First upload: 1 (1.0), 15 Dec 2026.
