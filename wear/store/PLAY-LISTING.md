# Sport101 Ref — Google Play listing and Console answers

## Store listing (Grow users → Store presence → Main store listing)

**App name** (30 max): Sport101 Ref

**Short description** (80 max):
Rugby referee watch app: clock, scores, cards and sin bins on your wrist.

**Full description** (4000 max):

Sport101 Ref puts the match on the referee's wrist. Built for rugby union (15s and 7s), it keeps the match clock, scores, cards and replacements, and sends the match record to the Sport101 Match Centre, where results, league tables and the official match report are produced.

ON THE PITCH
• Match clock counting up or down, with a buzz at the end of each half
• Tries, conversions, penalties and drop goals by shirt number, with conversion and penalty shot clocks
• Yellow cards with sin-bin countdowns, 20-minute and full red cards
• Tactical, injury, HIA and blood replacements, with HIA and blood timers
• Tracks who is on the pitch, so you can only pick players who are actually playing
• Undo for any mistake
• "Say number" to speak a shirt number instead of tapping

WORKS WITHOUT SIGNAL
Everything is stored on the watch and uploads automatically when the watch reconnects. Uploads can be repeated safely; nothing is ever counted twice.

SCHEDULED OR UNSCHEDULED
Pair the watch with your referee account to see your appointed matches, with team sheets. Or start a New match with just two jersey colours and shirt numbers, for friendlies and training; the result goes to your private list.

FOR LEAGUES AND SCHOOLS
Sport101 Ref works with the Sport101 Match Centre used by rugby competitions in the UAE. Referee accounts are created by your referee manager. Without an account you can still run unscheduled matches on the watch.

Requires a Wear OS 3 watch or later (Galaxy Watch 4 onwards, Pixel Watch and others).

**App icon:** store/play-icon-512.png
**Feature graphic:** store/play-feature-1024x500.png
**Wear OS screenshots:** at least 1, square (1:1), app screen only, no frame. Take them from the emulator (see README).
**Category:** Sports
**Contact email:** info@sport101.ae · **Website:** https://sport101.net
**Privacy policy:** https://app.sport101.ae/privacy

## App content (Policy → App content)

| Form | Answer |
| --- | --- |
| Privacy policy | https://app.sport101.ae/privacy |
| Ads | No, the app contains no ads |
| App access | All or some functionality is restricted → give the reviewer a test referee login (see below) |
| Content rating | Questionnaire: category "Reference, News, or Educational"/"All other app types"; answer No to violence, sexual content, gambling, etc. User-generated content: No. Expected rating: Everyone / PEGI 3 |
| Target audience | 18 and over (referees). Not designed for children |
| News app | No |
| Government app | No |
| Financial features | None |
| Health apps | Yes: **Activity and fitness** (the referee's own steps, distance and heart rate during a match, sent to their private referee profile). Not a medical device, no diagnosis |
| Health permissions (if asked) | Heart rate (`health.READ_HEART_RATE` / Body sensors): "Records the referee's heart rate (lowest, highest, average) during the match they officiate, shown only to them and their referee managers." Activity recognition: "Counts the referee's steps during the match." |
| Foreground service | **Special use**: "Rugby referee match timer: keeps the match clock, sin-bin and head-injury timers and their vibration alerts running with the screen off during a match. Starts at kick-off, stops at full time." **Health**: "Reads the step counter and heart-rate sensor during the match for the referee's own fitness record." Video link if asked: record the emulator (see README) |

### App access: reviewer login
Create a referee called "Google Play Review" in Admin → Referees, with its own email and PIN, appointed to one test fixture. In Play: "All or some functionality is restricted" → add instructions:

> On a phone or computer, open https://app.sport101.ae/ref/ and sign in with email ___ and PIN ___. Tap Menu → Pair watch and enter the 6-digit code on the watch. The watch then lists the appointed test match. Without signing in, "New match" on the watch works with no account.

### Data safety
- Does the app collect or share user data? **Yes, collects** (not shared).
- Encrypted in transit: **Yes** (HTTPS only). Users can request deletion: **Yes** (info@sport101.ae).
- Data types collected, all "Required", purpose **App functionality**, not shared, not processed ephemerally:
  - **App activity → Other user-generated content**: match events (scores, cards, replacements by shirt number) and referee notes.
  - **App info and performance → none.**
  - **Device or other IDs → Device or other IDs**: random device identifier created when the watch is paired (used to prevent duplicate uploads).
  - **Health and fitness → Health info**: heart rate during the match (lowest, highest, average). **Optional** (the referee can refuse the permission), purpose App functionality, not shared.
  - **Health and fitness → Fitness info**: steps and distance during the match. **Optional**, App functionality, not shared.
- Not collected: location, personal info (name/email are entered in the referee's web account, not in the watch app), contacts, audio (speech recognition is done by the watch's own speech service; only the recognised number reaches the app), photos, financial info.

## Release (Test and release → Testing → Internal testing)
1. Create a tester list (email list) with the referees' Google account addresses.
2. Create a release → upload `app-release.aab` → release name "1.0 (1)" → notes: "First test release."
3. Save, review, roll out. Share the opt-in link with the testers; they accept on their phone, then install Sport101 Ref from the Play Store on the watch (or from the phone's Play Store → choose the watch).
