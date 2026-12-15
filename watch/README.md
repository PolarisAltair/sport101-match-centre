# Ref — Apple Watch app

Native SwiftUI app for watchOS 10+. It records the match on the wrist and uploads to the same API as the phone app, so results, tables, discipline and the PDF report all update the same way.

**Status:** runs in the Xcode watch simulator against app.sport101.ae. Real watches need TestFlight (Apple Developer Program).

## What it does

- Pair once with a 6-digit code from the phone app (Menu → Pair Apple Watch). No typing an email on the watch.
- Downloads assigned matches with team sheets and the competition rules.
- Clock: kick-off, stop/go, end period, full time. Haptic when the period time is up.
- Swipe up/down between pages: clock and sin bins → home actions → away actions → match log.
- Try (with 90-second conversion countdown, made/missed), penalty goal, drop goal, penalty try.
- Yellow, red and 20-minute red cards with a live sin-bin countdown and haptics when the player can return.
- Substitutions (off, then on), undo last.
- Everything is saved on the watch first and uploaded when there is a connection (watch Wi-Fi/cellular or via the iPhone). Submit the report at full time; it goes when the last event has uploaded.
- **New match** (no fixture needed, works before pairing): choose 7s/15s, half length and the two jersey colours; teams are named by colour and players by shirt number. At full time "Save result" uploads it once the watch is paired and online, to a private list only the referee (phone app) and referee managers (Admin → Referees → Unscheduled matches) can see. Unscheduled matches stay on the watch for 30 days, then delete themselves.
- Runs as a Rugby workout so it stays alive with the wrist down for the whole match, and logs heart rate and distance to Apple Health. Referees who record their match in another fitness app (watchOS runs one workout at a time) turn on **Use my own fitness app** at the bottom of the Matches list.
- After full time it sends the referee's steps, distance and heart rate for the match (read from Apple Health) to their referee page (phone app → My fitness).

## Build it in Xcode

1. Xcode → File → New → Project → watchOS → **App**. Product name `RugbyRefWatch`, organisation identifier `ae.sport101`, SwiftUI, Watch-only App. Save it **outside** the `rugby-match-centre` folder (e.g. next to it), so updating the code never touches the Xcode project.
2. Delete the generated `ContentView.swift` and `RugbyRefWatchApp.swift` (Move to Trash).
3. Drag the five `.swift` files from this folder onto the project; target **RugbyRefWatch Watch App**. If Xcode offers only Copy or Move, choose Copy.
4. Optional, for a real watch: Signing & Capabilities → **+ HealthKit** and **+ Background Modes → Workout processing**; Info tab: `NSHealthShareUsageDescription` and `NSHealthUpdateUsageDescription`. Without these the app still works, but may sleep with the wrist down.
5. Choose an Apple Watch simulator and press Run. Pair with the code from the phone app (Menu → Pair watch).

**Updating the code:** after unpacking a new version over `rugby-match-centre`, copy the files into the Xcode project and build again:

```bash
cp rugby-match-centre/watch/RugbyRefWatch/*.swift "RugbyRefWatch/RugbyRefWatch Watch App/"
```

## TestFlight (real watches)

1. **Icon:** in the Xcode project open `Assets` → **AppIcon** and drag `watch/AppIcon-1024.png` into the 1024 slot (App Store Connect refuses an upload without it).
2. **Signing:** target **RugbyRefWatch Watch App** → Signing & Capabilities → Team: the paid developer team (not "Personal Team"). Keep **HealthKit** and **Background Modes → Workout processing**, and the two Health descriptions in the Info tab (step 4 above): an upload without them is refused.
3. **Version:** General tab → Version `1.0`, Build `1`. Raise Build for every upload.
4. **App record:** App Store Connect → Apps → **+ New App** → platform iOS (watch-only apps are listed under iOS), name "Sport101 Ref Watch", bundle ID as shown in the General tab, SKU e.g. `sport101-ref-watch`.
5. **Upload:** destination **Any watchOS Device (arm64)** → Product → **Archive** → Distribute App → **App Store Connect** → Upload. Export compliance: no non-exempt encryption.
6. **Testers:** App Store Connect → the app → **TestFlight** → Internal Testing → add yourself. Install the TestFlight app on the iPhone paired with the watch; the watch app installs from there.

## Files

| File | What it holds |
| --- | --- |
| `Models.swift` | Fixture, rules and event types; match state saved on the watch; unscheduled matches |
| `APIClient.swift` | Pairing, fixture download, event upload, report submit, unscheduled match upload |
| `MatchStore.swift` | Clock, recording, sin bins, haptics, offline queue and sync, 30-day clean-up |
| `WorkoutKeeper.swift` | Rugby workout session that keeps the app running |
| `Views.swift` | All screens |

The Android watch app (Wear OS) is in `../wear` and behaves the same way.
