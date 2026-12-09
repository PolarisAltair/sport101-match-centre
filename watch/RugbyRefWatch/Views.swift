import SwiftUI
import WatchKit

@main
struct RugbyRefWatchApp: App {
  @StateObject private var store = MatchStore()
  var body: some Scene {
    WindowGroup {
      RootView()
        .environmentObject(store)
        .onAppear { store.workout.requestAuthorisation() }
    }
  }
}

struct RootView: View {
  @EnvironmentObject var store: MatchStore
  var body: some View {
    NavigationStack {
      if store.current != nil {
        if store.state?.ended == true { FullTimeView() } else { MatchView() }
      } else if !store.isPaired {
        PairView()
      } else {
        FixtureListView()
      }
    }
  }
}

// MARK: Shared helpers
// Colours are always written as `Color` so the compiler never has to guess a type.

private func mmss(_ ms: Int) -> String {
  let t = max(0, ms / 1000)
  return String(format: "%02d:%02d", t / 60, t % 60)
}
private let quietColour = Color.secondary

extension Color {
  /// "#d32f2f" -> Color
  init(hex: String) {
    let v = UInt32(hex.dropFirst(), radix: 16) ?? 0x888888
    self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
  }
}

private func isLight(_ hex: String) -> Bool {
  let v = UInt32(hex.dropFirst(), radix: 16) ?? 0x888888
  let r = Double((v >> 16) & 0xff), g = Double((v >> 8) & 0xff), b = Double(v & 0xff)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6
}

extension MatchStore {
  /// The team's jersey colour for this match.
  func colour(_ side: Side) -> Color { Color(hex: colourHex(side)) }
  /// Text colour that reads on top of the jersey colour.
  func ink(_ side: Side) -> Color { isLight(colourHex(side)) ? Color.black : Color.white }
}

extension View {
  /// A filled team-coloured shape with a light outline, so black or navy jerseys still show on the black screen.
  func teamFill(_ fill: Color, ink: Color, radius: CGFloat = 14) -> some View {
    self
      .foregroundStyle(ink)
      .background(RoundedRectangle(cornerRadius: radius).fill(fill))
      .overlay(RoundedRectangle(cornerRadius: radius).stroke(Color.white.opacity(0.3), lineWidth: 1))
  }
}

// MARK: Pairing — the referee taps "Pair Apple Watch" in the phone app and types the code here.
struct PairView: View {
  @EnvironmentObject var store: MatchStore
  @State private var code = ""
  @State private var busy = false
  private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "⌫", "0", "OK"]
  private let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 3)

  var body: some View {
    ScrollView {
    VStack(spacing: 4) {
      Text(code.isEmpty ? "Pair code" : code)
        .font(.title3.monospacedDigit())
        .foregroundStyle(code.isEmpty ? quietColour : Color.primary)
      if let e = store.lastError {
        Text(e).font(.footnote).foregroundStyle(Color.red)
      }
      LazyVGrid(columns: columns, spacing: 4) {
        ForEach(keys, id: \.self) { k in
          Button(k) { tap(k) }
            .disabled(busy || (k == "OK" && code.count != 6))
            .font(.body.bold())
        }
      }
      // A referee can run a match without pairing; it uploads once the watch is paired.
      Button("New match") { store.newQuickMatch() }
        .buttonStyle(.borderedProminent)
        .tint(Color.green)
        .padding(.top, 6)
      if !store.quickMatches.isEmpty {
        Text("Unscheduled").font(.caption).foregroundStyle(quietColour).padding(.top, 6)
        QuickMatchRows()
      }
    }
    }
    .navigationTitle("Ref")
  }

  private func tap(_ k: String) {
    if k == "⌫" {
      _ = code.popLast()
    } else if k == "OK" {
      busy = true
      Task {
        _ = await store.pair(code: code)
        busy = false
        code = ""
      }
    } else if code.count < 6 {
      code.append(k)
    }
  }
}

struct FixtureListView: View {
  @EnvironmentObject var store: MatchStore
  @State private var confirmUnpair = false
  @AppStorage("ownFitnessApp") private var ownFitnessApp = false
  var body: some View {
    List {
      Button { store.newQuickMatch() } label: {
        Label("New match", systemImage: "plus.circle.fill").font(.headline)
      }
      .listItemTint(Color.green)
      if store.fixtures.isEmpty {
        Text("No matches assigned").foregroundStyle(quietColour)
      }
      if !store.online {
        Text("Offline: showing saved matches").font(.caption2).foregroundStyle(Color.orange)
      }
      if let e = store.lastError {
        Text(e).font(.caption2).foregroundStyle(Color.orange)
      }
      ForEach(store.fixtures) { f in
        Button { store.open(f) } label: { FixtureRow(fixture: f) }
      }
      if !store.quickMatches.isEmpty {
        Section("Unscheduled") { QuickMatchRows() }
      }
      Button("Refresh") { Task { await store.refresh() } }
      Section {
        Toggle("Use my own fitness app", isOn: $ownFitnessApp)
      } footer: {
        Text(ownFitnessApp
          ? "Start your workout in Strava or the Workout app; this app won't start one (a watch runs one workout at a time). With the wrist down, half-time and sin-bin buzzes wait until you raise it."
          : "This app records the match as a Rugby workout in Apple Health. Your steps, distance and heart rate for each match go to your referee page.")
      }
      Button("Unpair this watch") { confirmUnpair = true }
        .font(.footnote)
        .foregroundStyle(quietColour)
    }
    .confirmationDialog("Unpair this watch?", isPresented: $confirmUnpair) {
      Button("Unpair", role: .destructive) { store.unpair() }
    } message: {
      Text("Use this when another referee will use the watch. Matches not yet uploaded stay on the watch.")
    }
    .navigationTitle("Matches")
    .task { await store.refresh() }
  }
}

struct FixtureRow: View {
  let fixture: Fixture
  var body: some View {
    VStack(alignment: .leading) {
      Text("\(fixture.home.label) v \(fixture.away.label)").font(.headline)
      Text(String(fixture.kickoff.prefix(16)).replacingOccurrences(of: "T", with: " ") + " · " + (fixture.rules.format ?? "15s"))
        .font(.caption2)
        .foregroundStyle(quietColour)
    }
  }
}

/// Unscheduled matches on this watch. Swipe left to delete one that hasn't started or has uploaded.
struct QuickMatchRows: View {
  @EnvironmentObject var store: MatchStore
  var body: some View {
    ForEach(store.quickMatches, id: \.fixtureId) { m in
      Button { store.openQuick(m) } label: { QuickRow(match: m) }
        .swipeActions {
          if m.period == 0 || m.submitState == "done" {
            Button("Delete", role: .destructive) { store.deleteQuick(m) }
          }
        }
    }
    Text("Kept on this watch for \(MatchStore.quickKeepDays) days")
      .font(.system(size: 10)).foregroundStyle(quietColour)
  }
}

struct QuickRow: View {
  let match: MatchState
  var body: some View {
    let f = match.quick!
    VStack(alignment: .leading) {
      Text("\(f.home.label) v \(f.away.label)").font(.headline)
      Text(String(f.kickoff.prefix(16)).replacingOccurrences(of: "T", with: " ") + " · " + status)
        .font(.caption2)
        .foregroundStyle(match.submitState == "done" ? Color.green : quietColour)
    }
  }
  private var status: String {
    switch match.submitState {
    case "done": return "uploaded"
    case "pending": return "to upload"
    case "rejected": return "not accepted"
    default: return match.ended ? "full time" : match.period > 0 ? "in progress" : "not started"
    }
  }
}

// MARK: Match — swipe up/down between: clock, the two team buttons, log.
struct MatchView: View {
  @EnvironmentObject var store: MatchStore
  @State private var page = 0
  var body: some View {
    // All three pages always exist: adding pages mid-match can leave the crown unable to scroll.
    TabView(selection: $page) {
      ClockPage(showEvents: { page = 1 }, showLog: { page = 2 }).tag(0)
      TeamsPage(showLog: { page = 2 }).tag(1)
      LogPage(showClock: { page = 0 }).tag(2)
    }
    .tabViewStyle(.verticalPage)
    // A score in extra time: offer full time (golden try). The referee decides.
    // Changes are made after the alert has closed, never while SwiftUI is redrawing (avoids
    // "Publishing changes from within view updates").
    .alert("Score in extra time", isPresented: Binding(get: { store.goldenPrompt != nil },
                                                       set: { shown in if !shown { DispatchQueue.main.async { store.goldenPrompt = nil } } })) {
      Button("Full time", role: .destructive) { DispatchQueue.main.async { store.goldenPrompt = nil; store.endMatch() } }
      Button("Play on", role: .cancel) {}
    } message: {
      Text("Golden try: the first score wins. End the match now?")
    }
  }
}

struct ClockPage: View {
  @EnvironmentObject var store: MatchStore
  var showEvents: () -> Void = {}
  var showLog: () -> Void = {}
  @State private var confirmEnd = false
  @State private var showSetup = false

  var body: some View {
    VStack(spacing: 2) {
      if store.recordedElsewhere && (store.state?.period ?? 0) > 0 {
        Text("Another device records this match").font(.caption2.bold()).foregroundStyle(Color.orange)
      }
      ScoreLine()
      ClockText()
      ForEach(store.bins) { b in BinRow(bin: b) }
      ForEach(store.tempSubs) { t in TempSubRow(sub: t) }
      ClockControls(confirmEnd: $confirmEnd, showSetup: $showSetup)
      HStack {
        UploadStatus()
        Spacer()
        if (store.state?.period ?? 0) > 0 {
          Button("Log", action: showLog)
            .font(.caption2.bold())
            .buttonStyle(.bordered)
            .controlSize(.mini)
          Button("Events ›", action: showEvents)
            .font(.caption2.bold())
            .buttonStyle(.bordered)
            .controlSize(.mini)
        }
      }
    }
    .confirmationDialog("Full time?", isPresented: $confirmEnd) {
      Button("Full time", role: .destructive) { store.endMatch() }
    }
    .sheet(isPresented: $showSetup) {
      SetupView().environmentObject(store)
    }
    .onAppear {
      // A new unscheduled match starts on Setup: laws, half length and the two jersey colours.
      if store.isQuick, store.state?.period == 0, store.state?.setup == nil { showSetup = true }
    }
  }
}

struct ScoreLine: View {
  @EnvironmentObject var store: MatchStore
  var body: some View {
    HStack {
      ScoreChip(side: .home)
      Spacer()
      Text(periodLabel).font(.caption2).foregroundStyle(timeOff ? Color.orange : quietColour)
      Spacer()
      ScoreChip(side: .away)
    }
  }
  private var timeOff: Bool {
    let period = store.state?.period ?? 0
    return period > 0 && !(store.state?.running ?? false) && !store.betweenPeriods
  }
  private var periodLabel: String {
    let period = store.state?.period ?? 0
    if period == 0 { return store.setup.format + " · " + String(store.setup.periodMinutes) + "'" }
    return timeOff ? "TIME OFF" : store.periodTag(period)
  }
}

struct ScoreChip: View {
  @EnvironmentObject var store: MatchStore
  let side: Side
  var body: some View {
    Text(String(store.points(side)))
      .font(.title3.bold().monospacedDigit())
      .padding(.horizontal, 8)
      .teamFill(store.colour(side), ink: store.ink(side), radius: 8)
  }
}

struct ClockText: View {
  @EnvironmentObject var store: MatchStore
  /// Count up (elapsed) or down (remaining, then +added time). Saved on the watch; display only.
  @AppStorage("countDown") private var countDown = false
  var size: CGFloat = 44
  var body: some View {
    Text(display)
      .font(.system(size: size, weight: .heavy).monospacedDigit())
      .foregroundStyle(clockColour)
      .onTapGesture { countDown.toggle() }   // tap the clock to switch
  }
  private var display: String {
    let elapsed = store.clockMs
    guard countDown else { return mmss(elapsed) }
    let left = store.periodMs - elapsed
    return left >= 0 ? mmss(left + 999) : "+" + mmss(-left)
  }
  private var clockColour: Color {
    guard let s = store.state else { return quietColour }
    if store.clockMs >= store.periodMs { return Color.orange }
    return s.running ? Color.primary : quietColour
  }
}

struct BinRow: View {
  @EnvironmentObject var store: MatchStore
  let bin: MatchStore.Bin
  var body: some View {
    HStack {
      Text(label).font(.caption2)
      Spacer()
      if bin.remainingMs > 0 {
        Text(mmss(bin.remainingMs)).font(.caption.bold().monospacedDigit())
      } else {
        Button("Back on") { store.dismissBin(bin.id) }.font(.caption2).tint(Color.green)
      }
    }
    .padding(.horizontal, 4)
    .background(background, in: RoundedRectangle(cornerRadius: 6))
  }
  private var label: String {
    let team = store.current?.team(bin.side).label ?? ""
    let number = bin.player.map { String($0) } ?? "?"
    return "\(team) #\(number)"
  }
  private var background: Color {
    bin.colour == "yellow" ? Color.yellow.opacity(0.25) : Color.red.opacity(0.3)
  }
}

/// An HIA (real time) or blood (match time) replacement. Tap it when the player comes back, or to make it permanent.
struct TempSubRow: View {
  @EnvironmentObject var store: MatchStore
  let sub: MatchStore.TempSub
  @State private var ask = false
  var body: some View {
    Button { ask = true } label: {
      HStack {
        Text(label).font(.caption2)
        Spacer()
        Text(sub.remainingMs > 0 ? mmss(sub.remainingMs) : "Time up").font(.caption.bold().monospacedDigit())
      }
      .padding(.horizontal, 4)
      .background(background, in: RoundedRectangle(cornerRadius: 6))
    }
    .buttonStyle(.plain)
    .confirmationDialog(label, isPresented: $ask) {
      Button("Back on") { store.returnPlayer(sub) }
      Button("Stays off") { store.dismissBin(sub.id) }
    }
  }
  private var label: String {
    let team = store.current?.team(sub.side).label ?? ""
    return team + " " + (sub.kind == "hia" ? "HIA" : "Blood") + " #" + String(sub.off)
  }
  private var background: Color {
    if sub.kind == "hia" { return Color.blue.opacity(0.3) }
    return Color.red.opacity(sub.remainingMs <= 0 ? 0.5 : 0.25)
  }
}

struct ClockControls: View {
  @EnvironmentObject var store: MatchStore
  @Binding var confirmEnd: Bool
  @Binding var showSetup: Bool
  var body: some View {
    let period = store.state?.period ?? 0
    let running = store.state?.running ?? false
    if store.recordedElsewhere && period == 0 {
      Text("Being recorded on another device. Nothing here would count.")
        .font(.caption2)
        .foregroundStyle(Color.orange)
        .multilineTextAlignment(.center)
    } else if period == 0 {
      HStack {
        Button("Setup") { showSetup = true }
        Button("Kick-off") { store.startPeriod() }
          .buttonStyle(.borderedProminent)
          .tint(Color.green)
      }
    } else if store.betweenPeriods {
      HStack {
        if store.nextPeriodAllowed {
          Button(store.periodTag(period + 1)) { store.startPeriod() }
            .buttonStyle(.borderedProminent)
            .tint(Color.green)
        }
        Button("FT") { confirmEnd = true }
          .buttonStyle(.borderedProminent)
          .tint(Color.red)
      }
    } else {
      HStack {
        // Time off stops the match clock (injury, TMO, anything); Time on restarts it.
        Button(running ? "Time off" : "Time on") { store.toggleClock() }
          .buttonStyle(.borderedProminent)
          .tint(running ? Color.orange : Color.green)
        Button("End") { store.endPeriod() }
      }
    }
  }
}

struct UploadStatus: View {
  @EnvironmentObject var store: MatchStore
  var body: some View {
    let n = store.pendingCount
    if store.isQuick {
      Text(store.state?.submitState == "done" ? "Uploaded" : "On watch")
        .font(.system(size: 10))
        .foregroundStyle(store.state?.submitState == "done" ? Color.green : quietColour)
    } else {
    Text(n > 0 ? "\(n) to upload" : "Uploaded")
      .font(.system(size: 10))
      .foregroundStyle(n > 0 ? Color.orange : Color.green)
    }
  }
}

// MARK: Setup — before kick-off: laws, half length, jersey colours
struct SetupView: View {
  @EnvironmentObject var store: MatchStore
  @Environment(\.dismiss) private var dismiss
  @AppStorage("countDown") private var countDown = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        Text("Laws").font(.caption).foregroundStyle(quietColour)
        HStack {
          FormatButton(format: "15s")
          FormatButton(format: "7s")
        }
        Text("Half length").font(.caption).foregroundStyle(quietColour)
        HStack {
          Button("−") { store.changeHalf(by: -1) }
          Text(String(store.setup.periodMinutes) + " min")
            .font(.headline.monospacedDigit())
            .frame(minWidth: 60)
          Button("+") { store.changeHalf(by: 1) }
        }
        Text(summary).font(.system(size: 11)).foregroundStyle(quietColour)
        CardMinutesRow(title: "Sin bin (yellow)", colour: "yellow")
        if store.rules.cards["red20"] != nil {
          CardMinutesRow(title: "20-min red", colour: "red20")
        }
        Toggle("Count down", isOn: $countDown)
        Text(countDown ? "Shows time left, then +added time" : "Shows time played")
          .font(.system(size: 11)).foregroundStyle(quietColour)
        Text("Jersey colours").font(.caption).foregroundStyle(quietColour)
        ColourRow(side: .home)
        ColourRow(side: .away)
        Button("Done") { dismiss() }
          .buttonStyle(.borderedProminent)
          .tint(Color.green)
      }
    }
  }

  private var summary: String {
    let r = store.rules
    let bin = r.cards["yellow"]?.minutes ?? 10
    let pen = r.penaltyKickSeconds ?? 60
    return "\(r.squad.starters)+\(r.squad.bench) players · sin bin \(bin) min · conversion \(r.conversionSeconds)s · penalty \(pen)s"
  }
}

struct CardMinutesRow: View {
  @EnvironmentObject var store: MatchStore
  let title: String
  let colour: String
  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(title).font(.caption).foregroundStyle(quietColour)
      HStack {
        Button("−") { store.changeCardMinutes(colour, by: -1) }
        Text(String(store.rules.cards[colour]?.minutes ?? 0) + " min")
          .font(.headline.monospacedDigit())
          .frame(minWidth: 60)
        Button("+") { store.changeCardMinutes(colour, by: 1) }
      }
    }
  }
}

struct FormatButton: View {
  @EnvironmentObject var store: MatchStore
  let format: String
  var body: some View {
    let selected = store.setup.format == format
    Button(format) { store.setFormat(format) }
      .buttonStyle(.borderedProminent)
      .tint(selected ? Color.green : Color.gray)
  }
}

struct ColourRow: View {
  @EnvironmentObject var store: MatchStore
  let side: Side
  @State private var open = false
  private let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 4)

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button { open.toggle() } label: {
        HStack {
          Circle().fill(store.colour(side)).frame(width: 20, height: 20)
            .overlay(Circle().stroke(Color.white.opacity(0.5), lineWidth: 1))
          Text(store.current?.team(side).label ?? "")
          Spacer()
          Text(open ? "Close" : "Change").font(.caption2).foregroundStyle(quietColour)
        }
      }
      if open {
        LazyVGrid(columns: columns, spacing: 4) {
          ForEach(store.palette, id: \.hex) { c in
            Button { store.setColour(side, c.hex); open = false } label: { Swatch(hex: c.hex, selected: c.hex == store.colourHex(side)) }
              .buttonStyle(.plain)
          }
        }
      }
    }
  }
}

struct Swatch: View {
  let hex: String
  let selected: Bool
  var body: some View {
    Circle()
      .fill(Color(hex: hex))
      .frame(width: 30, height: 30)
      .overlay(Circle().stroke(Color.white.opacity(selected ? 1.0 : 0.3), lineWidth: selected ? 3 : 1))
  }
}

// MARK: Scoring, cards and subs
enum Pick: Identifiable {
  case score(String), card(String), subOff(String), subOn(String, Int)
  var id: String {
    switch self {
    case .score(let k): return "s" + k
    case .card(let c): return "c" + c
    case .subOff(let k): return "o" + k
    case .subOn(let k, let n): return "n" + k + String(n)
    }
  }
  var title: String {
    switch self {
    case .score(let k): return k.replacingOccurrences(of: "_", with: " ").capitalized
    case .card(let c): return c.capitalized + " card"
    case .subOff: return "Off"
    case .subOn(_, let n): return "#" + String(n) + " off · On"
    }
  }
}

extension Side: Identifiable { var id: String { rawValue } }

/// Two big buttons in the teams' jersey colours. Tap the team the event is for, then the event.
struct TeamsPage: View {
  @EnvironmentObject var store: MatchStore
  var showLog: () -> Void = {}
  @State private var selected: Side?
  var body: some View {
    if (store.state?.period ?? 0) == 0 {
      Text("Kick off first, then record events here.")
        .font(.caption)
        .foregroundStyle(quietColour)
        .multilineTextAlignment(.center)
    } else {
      teams
    }
  }
  private var teams: some View {
    VStack(spacing: 6) {
      HStack(spacing: 6) {
        if store.timeOff {
          Text("TIME OFF").font(.caption2.bold()).foregroundStyle(Color.orange)
        }
        ClockText(size: 26)
      }
      TeamButton(side: .home) { selected = .home }
      TeamButton(side: .away) { selected = .away }
      Button("Log · Undo", action: showLog)
        .font(.caption2.bold())
        .buttonStyle(.bordered)
        .controlSize(.mini)
    }
    .padding(.horizontal, 4)
    .sheet(item: $selected) { side in
      EventSheet(side: side).environmentObject(store)
    }
  }
}

struct TeamButton: View {
  @EnvironmentObject var store: MatchStore
  let side: Side
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      VStack(spacing: 2) {
        Text(store.current?.team(side).label ?? "").font(.title3.bold())
        Text(String(store.points(side))).font(.title2.bold().monospacedDigit())
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .teamFill(store.colour(side), ink: store.ink(side))
    }
    .buttonStyle(.plain)
  }
}

/// Everything that can happen for one team, step by step inside one sheet.
struct EventSheet: View {
  @EnvironmentObject var store: MatchStore
  @Environment(\.dismiss) private var dismiss
  let side: Side

  indirect enum Step {
    case menu
    case pick(Pick)
    case kick(String)            // "conversion" or "penalty_goal": shot clock, then made/missed
    case kicker(String, Bool)    // kind, made — who kicked it
    case subKind                 // tactical, injury, HIA, blood
    case penaltyTry
    case confirmTimeOn(Step)     // points need the clock running
  }
  @State private var step: Step = .menu

  var body: some View {
    switch step {
    case .menu:
      menu
    case .pick(let p):
      NumberPicker(team: team, maxShirt: maxShirt, starters: store.rules.squad.starters, title: p.title, enabled: allowed(p)) { n in chose(p, n) }
    case .kick(let kind):
      KickTimerView(title: kind == "conversion" ? "Conversion" : "Penalty kick",
                    seconds: kickSeconds(kind)) { made in step = .kicker(kind, made) }
    case .subKind:
      SubKindView { kind in step = .pick(.subOff(kind)) }
    case .penaltyTry:
      VStack(spacing: 6) {
        Text(team.label + ": penalty try?").font(.headline)
        Button("Award 7 points") { store.score("penalty_try", side, player: nil); dismiss() }
          .buttonStyle(.borderedProminent)
          .tint(Color.green)
        Button("Cancel") { dismiss() }
      }
    case .confirmTimeOn(let next):
      TimeOnPrompt(
        confirm: { store.toggleClock(); proceed(next) },
        cancel: { dismiss() })
    case .kicker(let kind, let made):
      NumberPicker(team: team, maxShirt: maxShirt, starters: store.rules.squad.starters,
                   title: made ? "Kicked by" : "Missed by", enabled: store.onField(side)) { n in
        if made { store.score(kind, side, player: n) } else { store.kickMissed(kind, side, player: n) }
        dismiss()
      }
    }
  }

  private var menu: some View {
    ScrollView {
      VStack(spacing: 4) {
        Text(team.label).font(.headline)
        Button { go(.pick(.score("try"))) } label: {
          Text("Try").font(.title3.bold()).frame(maxWidth: .infinity, minHeight: 44)
            .teamFill(store.colour(side), ink: store.ink(side), radius: 22)
        }
        .buttonStyle(.plain)
        .disabled(store.betweenPeriods)
        HStack {
          Button("Pen") { go(.kick("penalty_goal")) }
          Button("Drop") { go(.pick(.score("drop_goal"))) }
        }
        .disabled(store.betweenPeriods)
        HStack {
          Button("Yellow") { step = .pick(.card("yellow")) }.tint(Color.yellow)
          Button("Red") { step = .pick(.card("red")) }.tint(Color.red)
        }
        if store.rules.cards["red20"] != nil {
          Button("Red 20") { step = .pick(.card("red20")) }.tint(Color.red)
        }
        Button("Sub") { step = .subKind }
        Button("Penalty try") { go(.penaltyTry) }
          .font(.footnote)
          .disabled(store.betweenPeriods)
      }
    }
  }

  private var team: TeamInfo { store.current!.team(side) }
  private var maxShirt: Int { store.rules.squad.starters + store.rules.squad.bench }

  /// Scorers, kickers and players coming off must be on the pitch; players coming on must not be.
  /// Cards can go to anyone, including replacements on the bench.
  private func allowed(_ p: Pick) -> Set<Int>? {
    switch p {
    case .score, .subOff: return store.onField(side)
    case .subOn: return store.available(side)
    case .card: return nil
    }
  }

  /// Points can only be recorded with the clock running: ask first if time is off.
  private func go(_ next: Step) {
    if store.timeOff { step = .confirmTimeOn(next) } else { proceed(next) }
  }
  private func proceed(_ next: Step) { step = next }
  private func kickSeconds(_ kind: String) -> Int {
    kind == "conversion" ? store.rules.conversionSeconds : (store.rules.penaltyKickSeconds ?? 60)
  }

  private func chose(_ p: Pick, _ n: Int?) {
    switch p {
    case .score(let kind):
      store.score(kind, side, player: n)
      if kind == "try" { step = .kick("conversion") } else { dismiss() }
    case .card(let c):
      store.card(c, side, player: n)
      dismiss()
    case .subOff(let k):
      if let n { step = .pick(.subOn(k, n)) } else { dismiss() }
    case .subOn(let k, let off):
      if let n { store.sub(side, off: off, on: n, kind: k) }
      dismiss()
    }
  }
}

struct SubKindView: View {
  @EnvironmentObject var store: MatchStore
  let chose: (String) -> Void
  var body: some View {
    ScrollView {
      VStack(spacing: 4) {
        Text("Replacement").font(.headline)
        Button("Tactical") { chose("tactical") }
        Button("Injury") { chose("injury") }
        Button("HIA · " + String(store.rules.hiaMinutes ?? 12) + " min") { chose("hia") }.tint(Color.blue)
        Button("Blood · " + String(store.rules.bloodMinutes ?? 15) + " min") { chose("blood") }.tint(Color.red)
      }
    }
  }
}

struct TimeOnPrompt: View {
  let confirm: () -> Void
  let cancel: () -> Void
  var body: some View {
    VStack(spacing: 6) {
      Text("Time is off").font(.headline).foregroundStyle(Color.orange)
      Text("Points need the clock running.").font(.caption2).foregroundStyle(quietColour)
      Button("Time on & record", action: confirm)
        .buttonStyle(.borderedProminent)
        .tint(Color.green)
      Button("Cancel", action: cancel)
    }
  }
}

struct NumberPicker: View {
  let team: TeamInfo
  let maxShirt: Int
  let starters: Int
  let title: String
  var enabled: Set<Int>? = nil   // greyed out = can't be picked here (e.g. not on the pitch)
  let done: (Int?) -> Void
  @State private var problem: String?
  private let columns = Array(repeating: GridItem(.flexible(), spacing: 3), count: 4)

  var body: some View {
    ScrollView {
      // Big voice button for referees who'd rather say the number than find a small button.
      TextFieldLink(prompt: Text("Say the shirt number")) {
        Label("Say number", systemImage: "mic.fill")
          .font(.title3.bold())
          .frame(maxWidth: .infinity, minHeight: 52)
      } onSubmit: { text in
        heard(text)
      }
      .buttonStyle(.borderedProminent)
      .tint(Color.blue)
      if let problem {
        Text(problem).font(.headline).foregroundStyle(Color.orange).multilineTextAlignment(.center)
      }
      Text(title).font(.caption).foregroundStyle(quietColour)
      LazyVGrid(columns: columns, spacing: 3) {
        ForEach(Array(1...maxShirt), id: \.self) { n in
          Button { done(n) } label: { ShirtLabel(number: n, name: team.surname(n) ?? "") }
            .buttonStyle(.bordered)
            .disabled(!canPick(n))
            .opacity(canPick(n) ? (n > starters ? 0.75 : 1.0) : 0.2)
        }
      }
      Button("Not sure") { done(nil) }.font(.footnote)
    }
  }

  private func canPick(_ n: Int) -> Bool { enabled?.contains(n) ?? true }

  private func heard(_ text: String) {
    guard let n = spokenShirtNumber(text), n >= 1, n <= maxShirt else {
      problem = "Didn't catch a number: \"" + text + "\""
      return
    }
    guard canPick(n) else {
      problem = "#" + String(n) + " isn't on the pitch"
      return
    }
    WKInterfaceDevice.current().play(.click)
    done(n)
  }
}

/// "10", "ten", "number seven", "twenty-three", and common mishearings ("for" = 4, "to" = 2, "ate" = 8).
func spokenShirtNumber(_ text: String) -> Int? {
  let lower = text.lowercased()
  if let r = lower.range(of: "[0-9]{1,2}", options: .regularExpression) { return Int(lower[r]) }
  let tokens = lower.components(separatedBy: CharacterSet.letters.inverted).filter { !$0.isEmpty }
  let units: [String: Int] = ["one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9]
  let words: [String: Int] = ["ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
                              "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19]
  for (i, t) in tokens.enumerated() {
    if t == "twenty" {
      if i + 1 < tokens.count, let u = units[tokens[i + 1]] { return 20 + u }
      return 20
    }
    if let v = words[t] { return v }
    if let v = units[t] { return v }
  }
  // Only if nothing clearer was heard: words dictation often swaps in for numbers.
  let soundAlikes: [String: Int] = ["won": 1, "to": 2, "too": 2, "tree": 3, "for": 4, "fore": 4, "sex": 6, "ate": 8, "tin": 10]
  for t in tokens { if let v = soundAlikes[t] { return v } }
  return nil
}

struct ShirtLabel: View {
  let number: Int
  let name: String
  var body: some View {
    VStack(spacing: 0) {
      Text(String(number)).font(.body.bold())
      Text(name).font(.system(size: 8)).lineLimit(1)
    }
  }
}

/// Shot clock for a kick at goal; buzzes when time is up.
struct KickTimerView: View {
  let title: String
  let seconds: Int
  let result: (Bool) -> Void
  @State private var end = Date()
  @State private var warned = false

  var body: some View {
    TimelineView(.periodic(from: .now, by: 0.5)) { ctx in
      let left = Int(end.timeIntervalSince(ctx.date) * 1000)
      VStack {
        Text(title).font(.caption)
        Text(mmss(left))
          .font(.system(size: 36, weight: .heavy).monospacedDigit())
          .foregroundStyle(left <= 0 ? Color.red : Color.primary)
        HStack {
          Button("Made") { result(true) }.tint(Color.green)
          Button("Miss") { result(false) }.tint(Color.red)
        }
      }
      .onChange(of: left <= 0) { _, expired in
        if expired && !warned { warned = true; WKInterfaceDevice.current().play(.notification) }
      }
    }
    .onAppear { end = Date().addingTimeInterval(TimeInterval(seconds)) }
  }
}

// MARK: Match log
struct LogPage: View {
  @EnvironmentObject var store: MatchStore
  var showClock: () -> Void = {}
  var body: some View {
    List {
      Button("‹ Clock", action: showClock)
      Button("Undo last") { store.undoLast() }.foregroundStyle(Color.orange)
      ForEach(shownEvents) { e in LogRow(event: e) }
      Button("Back to matches") { store.close() }.font(.footnote)
    }
  }
  private var shownEvents: [MatchEvent] {
    let hidden: Set<String> = ["clock_pause", "clock_resume", "setup"]
    return Array(store.live.filter { !hidden.contains($0.type) }.reversed())
  }
}

struct LogRow: View {
  @EnvironmentObject var store: MatchStore
  let event: MatchEvent
  var body: some View {
    HStack(spacing: 4) {
      Circle().fill(dotColour).frame(width: 7, height: 7)
      Text(minute).font(.caption2.monospacedDigit()).foregroundStyle(quietColour)
      Text(describe).font(.caption)
    }
  }
  private var dotColour: Color {
    guard let t = event.team else { return Color.clear }
    return store.colour(t)
  }
  private var minute: String {
    store.minuteOf(event.period, event.clockMs)
  }
  private var describe: String {
    let who = event.player.map { " #" + String($0) } ?? ""
    switch event.type {
    case "score":
      return (event.data["kind"]?.string ?? "").replacingOccurrences(of: "_", with: " ").capitalized + who
    case "card":
      return (event.data["colour"]?.string ?? "").capitalized + " card" + who
    case "sub":
      let on = event.data["on"]?.int ?? 0
      let off = event.data["off"]?.int ?? 0
      let kind = event.data["kind"]?.string ?? "tactical"
      if kind == "return" { return "#" + String(on) + " back, #" + String(off) + " off" }
      let prefix = kind == "hia" ? "HIA " : kind == "blood" ? "Blood " : kind == "injury" ? "Injury " : ""
      return prefix + "Sub #" + String(on) + " on, #" + String(off) + " off"
    case "conversion_missed":
      return "Conversion missed" + who
    case "penalty_missed":
      return "Penalty missed" + who
    case "period_start":
      return "Period " + String(event.period) + " start"
    case "period_end":
      return "Period " + String(event.period) + " end"
    default:
      return event.type
    }
  }
}

// MARK: Full time
struct FullTimeView: View {
  @EnvironmentObject var store: MatchStore
  @State private var notes = ""
  var body: some View {
    ScrollView {
      VStack(spacing: 6) {
        Text("Full time").font(.caption).foregroundStyle(quietColour)
        Text("\(store.points(.home)) – \(store.points(.away))").font(.title.bold().monospacedDigit())
        Text(teams).font(.caption2)
        submitSection
        Button("Back to matches") { store.close() }.font(.footnote)
      }
    }
  }
  private var teams: String {
    guard let f = store.current else { return "" }
    return f.home.label + " v " + f.away.label
  }
  @ViewBuilder private var submitSection: some View {
    let state = store.state?.submitState
    if store.isQuick {
      if state == "done" {
        Label("Uploaded to your referee app", systemImage: "checkmark.circle.fill").foregroundStyle(Color.green)
      } else if state == "pending" {
        Text(store.isPaired ? "Uploads when online" : "Saved on this watch. Pair it to upload.")
          .font(.footnote).foregroundStyle(Color.orange)
      } else if state == "rejected" {
        Text("The server didn't accept this match. It stays on the watch.").font(.footnote).foregroundStyle(Color.orange)
      } else {
        TextField("Notes (dictate)", text: $notes)
        Button("Save result") { store.submit(notes: notes) }.tint(Color.green)
      }
      Text("Kept on this watch for \(MatchStore.quickKeepDays) days").font(.system(size: 10)).foregroundStyle(quietColour)
    } else if state == "done" {
      Label("Report submitted", systemImage: "checkmark.circle.fill").foregroundStyle(Color.green)
    } else if state == "pending" {
      Text("Will submit when online (\(store.pendingCount) to upload)")
        .font(.footnote)
        .foregroundStyle(Color.orange)
    } else {
      TextField("Notes (dictate)", text: $notes)
      Button("Submit report") { store.submit(notes: notes) }.tint(Color.green)
    }
  }
}
