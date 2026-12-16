# Sport101 Ref for Garmin watches (Connect IQ)

The referee app for Garmin watches: the match essentials.

- **Pairing:** the same 6-digit code from the phone's referee app.
- **The referee's matches:** downloaded through the phone's Garmin Connect app.
- **15s or 7s laws and half length,** chosen before kick-off.
- **Clock:** kick-off, time off and time on, end of half, full time and extra time (knockout matches only, when level). It counts up or down and buzzes at the end of each half.
- **Recording:** tries with the conversion shot clock (made or missed, and the kicker), penalty kicks at goal, drop goals, penalty tries, cards and replacements (tactical, injury, HIA and blood timers). Number lists show each player's name from the team sheet (fetched once when a match is opened); players on the pitch come first, the others are marked "off" (for the player coming on, the bench comes first). Unscheduled matches: shirt numbers only.
- **Sin bins:** a countdown on screen, with a buzz when the player can return; the match menu then offers **Back on** (or the line clears itself a minute later).
- **Undo** of the last score or card.
- **Submit** at full time.

Everything is saved on the watch first. A Garmin has no internet of its own, so uploads go through the phone (Bluetooth and the Garmin Connect app). With the phone out of reach, the match carries on and uploads when the phone is back. Resending is always safe.

It also records the match as an activity ("Rugby referee", with GPS), saved to Garmin Connect at full time (a Garmin can't run its own activity next to a Connect IQ app; Match menu → **Activity** turns it off), and sends the referee's steps, distance, calories and heart rate (lowest, highest, average) to their referee page.

Not on Garmin (the watch can't): saying a number by voice and dictated notes (add notes on the phone). Card reports stay on the phone app.

**Watches:** Connect IQ 3.1 or later: fēnix 5 / 5 Plus and later, Forerunner 245 and later (745, 945, 255, 265, 955, 965), epix (Gen 2) and epix Pro, Venu 2 / 3, vívoactive 4 / 5, Instinct 2 (`manifest.xml`). Each must be downloaded in the SDK Manager (Devices) to build or export for it.

## Buttons

| Button | On the match screen |
| --- | --- |
| START (top right) | Kick-off, time off / time on, start the 2nd half; at full time, submit |
| UP | Home team: Try, Penalty kick, Drop goal, Penalty try (confirm 7 points), Card, Replacement (tactical, injury, HIA, blood: player off, then player on). Points need the clock running: with time off it offers **Time on & record** |
| DOWN | Away team: the same |
| BACK | Match menu: end of half, full time, extra time (knockout matches, when level), Back on / Stays off (HIA / blood replacements), Match log, undo, count up/down, laws, half length, sin-bin and 20-min red minutes, jersey colours (before kick-off), leave the match |

On a touchscreen (Venu, vivoactive, Forerunner 265/965): tap the clock for START, the left score for home, the right score for away.

A try opens the scorer's number, then the conversion shot clock (START made, DOWN missed), then the kicker. "No number" is always at the top of the list.

## Build it on the Mac (once)

1. **Get the tools.**
   - Install **Visual Studio Code** (code.visualstudio.com).
   - Download the **Connect IQ SDK Manager** from developer.garmin.com/connect-iq/sdk and open it. Sign in with a Garmin account; a free developer account is the same login.
   - In the SDK Manager, download the latest SDK and choose **Use as current SDK**. Under **Devices**, download every watch you want to support, or at least one to test with.
2. **Add the Monkey C extension.** In VS Code: **Extensions** → search **Monkey C** → install Garmin's extension. Then press ⌘⇧P and run **Monkey C: Verify Installation**.
3. **Make your developer key.** Press ⌘⇧P → **Monkey C: Generate a Developer Key**, and save it in a safe folder such as `~/.garmin-keys`.
   - It signs every build and every store upload. **Keep a copy in your password manager. If you lose it, you can't update the store app.**
   - Never put it in the project folder.
4. **Open the project.** **File → Open Folder** → `rugby-match-centre/garmin`.
5. **Choose the watches.** The project already lists 17 watches (`manifest.xml`). To add more (e.g. fēnix 8 and 9, Forerunner 570 and 970), ⌘⇧P → **Monkey C: Edit Products** and tick them; download each one in the SDK Manager (Devices tab, grouped by API level) to test it.

## Try it in the simulator

1. Press **F5**, or **Run → Run Without Debugging**, and pick a watch. The simulator opens with "Sport101 Ref".
2. **Pair against the live site:**
   - On your phone: https://app.sport101.ae/ref/ → sign in with your own referee account → **Menu → Pair watch**.
   - Matches to test with: on the server, `src/watch-test.ts add <your email> [HH:MM]` adds a league match and a knockout match today with you as referee.
   - In the simulator: enter the code with UP/DOWN and START.
3. **Or test against the Mac's own demo server:**
   - Set `server` in `resources/properties.xml` to `http://localhost:3000/` and start the server with `npm start`.
   - In the simulator: **Settings** → untick **Use Device HTTPS Requirements**.
   - Pair from `http://localhost:3000/ref/`.
   - **Put `server` back** before building for a watch.
4. Use the on-screen buttons to play a match, then check the score on the match page.

If the build shows errors, copy the **Problems** panel to Claude: the code was written without the SDK at hand, so the first build may need a small fix or two.

## Put it on a real watch (testing, no store)

1. ⌘⇧P → **Monkey C: Build for Device** → pick the watch model → choose a folder. It makes a `.prg` file.
2. Connect the watch to the Mac by USB.
   - Newer Garmins don't show up in Finder. Use the free **OpenMTP** app (openmtp.ganeshrvel.com) to open the watch.
3. Copy the `.prg` file into the watch's **GARMIN/APPS** folder, then unplug. "Sport101 Ref" is now in the watch's app list.
4. The watch needs the **Garmin Connect** app on the phone, connected over Bluetooth, to download matches and upload.

## Publish on the Connect IQ Store

1. **Raise the version** each time: ⌘⇧P → **Monkey C: Edit Application** (or `version` in `manifest.xml`).
2. ⌘⇧P → **Monkey C: Export Project**. It makes one `.iq` file for every watch ticked, signed with your developer key.
3. Go to apps.garmin.com → **Developer dashboard** → **Upload an app** → choose the `.iq` file.
   - Fill in the listing from `STORE.md`.
   - Category: **Apps → Sports / Fitness**.
   - Add 3–5 screenshots: in the simulator, **File → Save Screen Capture**.
4. **Beta first (recommended).** Tick **Beta app**. Only your account sees it, and you can install it on your own watch from the dashboard without waiting for review. When it works, upload again as a normal app.
5. Garmin reviews each app before it appears in the store. They say up to three days, but reviews have been taking weeks since October 2026, so submit well before you need it. While waiting, referees can test with the USB copy.
6. **If an upload fails with many watches ticked,** upload with a few watches first. Once it's published, add the rest as an update.


### Unscheduled matches (no fixture)

**New match** is at the top of the match list; before pairing, press BACK on the code screen to reach it. Before kick-off the match menu (BACK) sets 7s or 15s, half length and each team's jersey colour (teams are named after their colours, players are shirt numbers only), or deletes the match. It records like any match (scores, cards, replacements, undo; extra time is the referee's call when level). At full time **START: save result** uploads the whole match in one go (`POST /api/quick-matches`) once the watch is paired and online; until then it waits on the watch and stays in the match list. Uploaded matches, and any older than 30 days, are removed from the watch the next time the app starts. The referee sees them in the phone app (Unscheduled matches) and referee managers in Admin → Referees → Unscheduled matches.

## How it's put together

| File | What it does |
| --- | --- |
| `source/Store.mc` | All match logic: clock, periods, scores, cards, sin bins, undo, saving, uploads (`/api/pair/claim`, `/api/watch/fixtures`, `/api/fixtures/<id>/events`, `/submit`) |
| `source/Match.mc` | Match screen, team actions, number picker, kick shot clock, match menu, confirmations |
| `source/Home.mc` | Home screen, match list, helpers |
| `source/PairView.mc` | Entering the 6-digit pairing code |
| `source/RefApp.mc` | Starts the app and the once-a-second tick |
| `resources/properties.xml` | Which Match Centre the watch talks to |

The server gives the watch a small match list (`/api/watch/fixtures`): no team sheets, and the laws for 15s and 7s once. A Garmin has little memory, and replies pass through the phone.
