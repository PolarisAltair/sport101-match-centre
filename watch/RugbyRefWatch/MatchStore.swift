import Foundation
import Combine
import WatchKit
import Network

/// Owns the match on the wrist. Every action is saved to disk first and
/// uploaded later; the server ignores duplicates, so retrying is always safe.
@MainActor
final class MatchStore: ObservableObject {
  @Published var fixtures: [Fixture] = []
  @Published var current: Fixture?
  @Published var state: MatchState?
  @Published var online = true
  @Published var lastError: String?
  @Published var now = Date()
  /// Unscheduled matches kept on the watch (newest first). Deleted automatically after 30 days.
  @Published var quickMatches: [MatchState] = []
  /// Set when someone scores in extra time; the match screen asks whether to end the match (golden try).
  @Published var goldenPrompt: Side?
  static let quickKeepDays = 30

  let api = APIClient()
  let workout = WorkoutKeeper()
  private let deviceId: String
  private var ticker: Timer?
  private var syncing = false
  private let monitor = NWPathMonitor()

  var isPaired: Bool { api.token != nil }

  /// One recorder per match: true when another phone or watch is already recording it.
  var recordedElsewhere: Bool {
    if state?.lockedOut == true { return true }
    guard let r = current?.recorder else { return false }
    return r != deviceId
  }

  init() {
    if let d = UserDefaults.standard.string(forKey: "deviceId") { deviceId = d }
    else { deviceId = "watch-" + UUID().uuidString.prefix(8).lowercased(); UserDefaults.standard.set(deviceId, forKey: "deviceId") }
    fixtures = Self.load([Fixture].self, "fixtures.json") ?? []
    purgeOldQuickMatches()
    monitor.pathUpdateHandler = { [weak self] path in
      let isOnline = path.status == .satisfied
      Task { @MainActor [weak self] in
        self?.online = isOnline
        if isOnline { await self?.sync() }
      }
    }
    monitor.start(queue: .global(qos: .utility))
    // Timers run on the main thread, so they can call into this @MainActor class directly.
    ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.startSync() }
    }
  }

  private func startSync() { Task { await sync() } }

  // MARK: Persistence
  private static func url(_ name: String) -> URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent(name) }
  private static func load<T: Decodable>(_ t: T.Type, _ name: String) -> T? { try? JSONDecoder().decode(t, from: Data(contentsOf: url(name))) }
  private static func store<T: Encodable>(_ v: T, _ name: String) { try? JSONEncoder().encode(v).write(to: url(name), options: .atomic) }
  private func save() { if let s = state { Self.store(s, "match-\(s.fixtureId).json") } }
  private func allSavedMatches() -> [MatchState] {
    let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let files = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
    return files.filter { $0.hasPrefix("match-") }.compactMap { Self.load(MatchState.self, $0) }
  }

  // MARK: Unscheduled matches (no fixture: colours and shirt numbers only)
  var isQuick: Bool { current?.isQuick == true }
  /// Start a match with no fixture. Works before pairing; it uploads once the watch is paired and online.
  func newQuickMatch() {
    var id = -Int(Date().timeIntervalSince1970)
    while FileManager.default.fileExists(atPath: Self.url("match-\(id).json").path) { id -= 1 }   // two taps in one second
    let f = Fixture.quick(id: id)
    current = f
    state = MatchState(fixtureId: f.id, quick: f)
    save(); reloadQuickMatches()
  }
  func reloadQuickMatches() {
    quickMatches = allSavedMatches().filter { $0.quick != nil }.sorted { $0.fixtureId < $1.fixtureId }
  }
  /// Remove an unscheduled match from the watch (only before kick-off, from the list).
  func deleteQuick(_ m: MatchState) {
    try? FileManager.default.removeItem(at: Self.url("match-\(m.fixtureId).json"))
    reloadQuickMatches()
  }
  /// Unscheduled matches stay on the watch for 30 days, then delete themselves.
  private func purgeOldQuickMatches() {
    let cutoff = Int(Date().timeIntervalSince1970) - Self.quickKeepDays * 86_400
    for m in allSavedMatches() where m.quick != nil && -m.fixtureId < cutoff {
      try? FileManager.default.removeItem(at: Self.url("match-\(m.fixtureId).json"))
    }
    reloadQuickMatches()
  }
  /// In an unscheduled match the teams are named after their jersey colours.
  private func renameQuickTeams() {
    guard let f = current, f.isQuick, var s = state else { return }
    let q = Fixture.quick(id: f.id, homeColour: setup.homeColour, awayColour: setup.awayColour, rules: f.rules)
    current = q; s.quick = q; state = s; save()
  }

  // MARK: Fixtures
  func pair(code: String) async -> Bool {
    do { _ = try await api.pair(code: code); await refresh(); return true }
    catch { lastError = (error as? APIClient.APIError)?.code == "bad_code" ? "Code not recognised" : "No connection"; return false }
  }
  func refresh() async {
    do {
      fixtures = try await api.fixtures(); Self.store(fixtures, "fixtures.json"); lastError = nil; online = true
      if let c = current, let f = fixtures.first(where: { $0.id == c.id }) { current = f }   // e.g. recorder changed
    }
    catch let e as APIClient.APIError where e.status == 401 { api.token = nil; lastError = "Pair again" }
    catch let e as APIClient.APIError { lastError = "Server said \(e.status) \(e.code)" }
    catch is DecodingError { lastError = "Couldn't read matches from the server" }
    catch { online = false; lastError = "No connection" }
  }
  /// Forget the pairing (e.g. a different referee uses this watch). Matches not yet uploaded stay on the watch.
  func unpair() {
    api.token = nil
    UserDefaults.standard.removeObject(forKey: "officialName")
    lastError = nil
    close()
    fixtures = []
  }
  func open(_ f: Fixture) {
    current = f
    state = Self.load(MatchState.self, "match-\(f.id).json") ?? MatchState(fixtureId: f.id)
    save()
  }
  func openQuick(_ m: MatchState) {
    guard let f = m.quick else { return }
    current = f; state = Self.load(MatchState.self, "match-\(m.fixtureId).json") ?? m
  }
  func close() { current = nil; state = nil; reloadQuickMatches() }

  // MARK: Setup (before kick-off): 7s/15s, half length, jersey colours
  var setup: MatchSetup { state?.setup ?? defaultSetup }
  private var defaultSetup: MatchSetup {
    let f = current
    return MatchSetup(format: f?.rules.format ?? "15s",
                      periodMinutes: f?.rules.periodMinutes ?? 40,
                      homeColour: f?.home.colour ?? "#5aa9ff",
                      awayColour: f?.away.colour ?? "#ffb35a")
  }
  private func baseRules(for format: String) -> Rules {
    guard let f = current else { return Rules.fallback }
    if format != (f.rules.format ?? "15s"), let preset = f.presets?[format] { return preset }
    return f.rules
  }
  /// The rules for this match: the competition's, changed by the referee's setup.
  var rules: Rules {
    var r = baseRules(for: setup.format)
    r.periodMinutes = setup.periodMinutes
    // Card times the referee set (e.g. shorter sin bins in youth rugby).
    if let y = setup.yellowMinutes, let c = r.cards["yellow"] {
      r.cards["yellow"] = CardRule(label: c.label, minutes: y, replaceAfter: c.replaceAfter)
    }
    if let m = setup.red20Minutes, let c = r.cards["red20"] {
      r.cards["red20"] = CardRule(label: c.label, minutes: m, replaceAfter: c.replaceAfter)
    }
    return r
  }
  func changeCardMinutes(_ colour: String, by delta: Int) {
    var su = setup
    let now = rules.cards[colour]?.minutes ?? 10
    let next = min(30, max(1, now + delta))
    if colour == "red20" { su.red20Minutes = next } else { su.yellowMinutes = next }
    state?.setup = su; save()
  }
  func setFormat(_ format: String) {
    var su = setup
    su.format = format
    su.periodMinutes = baseRules(for: format).periodMinutes
    su.yellowMinutes = nil
    su.red20Minutes = nil
    state?.setup = su; save()
  }
  func changeHalf(by delta: Int) {
    var su = setup
    su.periodMinutes = min(60, max(1, su.periodMinutes + delta))
    state?.setup = su; save()
  }
  func setColour(_ side: Side, _ hex: String) {
    var su = setup
    if side == .home { su.homeColour = hex } else { su.awayColour = hex }
    state?.setup = su; save()
    renameQuickTeams()
  }
  func colourHex(_ side: Side) -> String { side == .home ? setup.homeColour : setup.awayColour }
  var palette: [JerseyColour] { current?.colours ?? JerseyColour.defaults }

  // MARK: Clock
  var clockMs: Int { guard let s = state else { return 0 }; return s.accMs + (s.running ? Int(now.timeIntervalSince(s.since ?? now) * 1000) : 0) }
  private func cumBefore(_ period: Int) -> Int { (state?.periodLens.prefix(max(0, period - 1)).reduce(0, +)) ?? 0 }
  private var cumNow: Int { cumBefore(state?.period ?? 0) + clockMs }
  /// Clock stopped mid-period (not half time).
  var timeOff: Bool { guard let s = state, s.period > 0 else { return false }; return !s.running && !betweenPeriods }
  var betweenPeriods: Bool { guard let s = state, s.period > 0 else { return false }; return !s.running && s.periodLens.count >= s.period }

  func startPeriod() {
    if state?.period == 0 {
      // Record what the referee set up, so the website and report use the same rules.
      let su = setup
      var data: [String: DataValue] = ["format": .string(su.format), "periodMinutes": .int(su.periodMinutes),
                                       "homeColour": .string(su.homeColour), "awayColour": .string(su.awayColour)]
      if let y = rules.cards["yellow"]?.minutes { data["yellowMinutes"] = .int(y) }
      if let r = rules.cards["red20"]?.minutes { data["red20Minutes"] = .int(r) }
      record("setup", data: data)
    }
    guard var s = state else { return }
    if s.kickedOffAt == nil { s.kickedOffAt = Date() }
    s.period += 1; s.accMs = 0; s.running = true; s.since = Date(); state = s
    record("period_start"); workout.start(); haptic(.start)
  }
  func toggleClock() {
    guard var s = state else { return }
    if s.running { s.accMs += Int(Date().timeIntervalSince(s.since ?? Date()) * 1000); s.running = false; state = s; record("clock_pause"); haptic(.stop) }
    else { s.since = Date(); s.running = true; state = s; record("clock_resume"); haptic(.start) }
  }
  func endPeriod() {
    guard var s = state else { return }
    if s.running { s.accMs += Int(Date().timeIntervalSince(s.since ?? Date()) * 1000); s.running = false }
    s.periodLens.append(s.accMs); state = s
    record("period_end"); haptic(.stop)
  }
  func endMatch() { record("match_end"); state?.ended = true; state?.endedAt = Date(); save(); workout.stop() }

  // MARK: Recording
  @discardableResult
  func record(_ type: String, team: Side? = nil, player: Int? = nil, data: [String: DataValue] = [:]) -> MatchEvent? {
    guard var s = state else { return nil }
    let e = MatchEvent(id: UUID().uuidString.lowercased(), fixtureId: s.fixtureId, seq: s.seq, type: type, team: team, player: player,
                       data: data, period: max(1, s.period), clockMs: clockMs, at: ISO8601DateFormatter().string(from: Date()), deviceId: deviceId)
    s.seq += 1; s.events.append(e); state = s; save()
    Task { await sync() }
    return e
  }
  func score(_ kind: String, _ team: Side, player: Int?) {
    record("score", team: team, player: player, data: ["kind": .string(kind)]); haptic(.click)
    // Score in extra time: offer full time (golden try). After a try, wait for the conversion first.
    if isExtra(state?.period ?? 0) && kind != "try" { goldenPrompt = team; haptic(.notification) }
  }

  // MARK: Extra time: periods after the last regular one, shorter (7s: 5 minutes each way, 15s: 10)
  var extraMinutes: Int { rules.extraTimeMinutes ?? (rules.format == "7s" ? 5 : 10) }
  func isExtra(_ period: Int) -> Bool { period > rules.periods }
  /// The next period may be started: always in normal time; extra time only in a knockout match level at full time
  /// (pool and league matches can be drawn). Unscheduled matches: the referee's call when level.
  var nextPeriodAllowed: Bool {
    guard let s = state else { return false }
    if !isExtra(s.period + 1) { return true }
    if current?.knockout == false { return false }
    return s.period > rules.periods || points(.home) == points(.away)
  }
  func periodMinutesOf(_ period: Int) -> Int { isExtra(period) ? extraMinutes : rules.periodMinutes }
  /// Length of the period being played now, in milliseconds.
  var periodMs: Int { periodMinutesOf(max(1, state?.period ?? 1)) * 60_000 }
  /// "ET1" for the first period of extra time, "P2" otherwise.
  func periodTag(_ period: Int) -> String { isExtra(period) ? "ET\(period - rules.periods)" : "P\(period)" }
  /// Match minute as on the website: cumulative, extra time continuing the count, +added time.
  func minuteOf(_ period: Int, _ clockMs: Int) -> String {
    let r = rules
    let len = periodMinutesOf(period)
    let base = isExtra(period) ? r.periods * r.periodMinutes + (period - r.periods - 1) * extraMinutes : (period - 1) * r.periodMinutes
    let n = clockMs / 60_000
    return n >= len ? "\(base + len)+\(n - len + 1)'" : "\(base + n + 1)'"
  }
  /// A missed kick at goal still records the kicker (World Rugby statistics).
  func kickMissed(_ kind: String, _ team: Side, player: Int?) {
    record(kind == "conversion" ? "conversion_missed" : "penalty_missed", team: team, player: player)
    haptic(.click)
    if kind == "conversion" && isExtra(state?.period ?? 0) { goldenPrompt = team; haptic(.notification) }
  }
  func card(_ colour: String, _ team: Side, player: Int?) { record("card", team: team, player: player, data: ["colour": .string(colour)]); haptic(.click) }
  func sub(_ team: Side, off: Int, on: Int, kind: String) { record("sub", team: team, data: ["off": .int(off), "on": .int(on), "kind": .string(kind)]) }
  /// The original player comes back on for a temporary (HIA or blood) replacement.
  func returnPlayer(_ t: TempSub) {
    record("sub", team: t.side, data: ["kind": .string("return"), "off": .int(t.on), "on": .int(t.off), "ref": .string(t.id)])
    haptic(.click)
  }
  func undoLast() {
    guard let last = live.last(where: { ["score", "card", "sub", "conversion_missed", "penalty_missed"].contains($0.type) }) else { return }
    record("void", data: ["target": .string(last.id)]); haptic(.retry)
  }
  func dismissBin(_ id: String) { state?.dismissed.insert(id); save() }

  // MARK: Derived
  var live: [MatchEvent] {
    guard let s = state else { return [] }
    let voided = Set(s.events.filter { $0.type == "void" }.compactMap { $0.data["target"]?.string })
    return s.events.filter { $0.type != "void" && !voided.contains($0.id) }
  }
  func points(_ side: Side) -> Int {
    let scoring = rules.scoring
    return live.filter { $0.type == "score" && $0.team == side }.reduce(0) { $0 + (scoring[$1.data["kind"]?.string ?? ""] ?? 0) }
  }
  struct Bin: Identifiable { let id: String; let side: Side; let player: Int?; let colour: String; let remainingMs: Int }
  var bins: [Bin] {
    guard current != nil, let s = state else { return [] }
    let cards = rules.cards
    return live.compactMap { e in
      guard e.type == "card", let colour = e.data["colour"]?.string, let mins = cards[colour]?.minutes, !s.dismissed.contains(e.id), let side = e.team else { return nil }
      let end = cumBefore(e.period) + e.clockMs + mins * 60_000
      return Bin(id: e.id, side: side, player: e.player, colour: colour, remainingMs: end - cumNow)
    }
  }
  struct TempSub: Identifiable { let id: String; let side: Side; let kind: String; let off: Int; let on: Int; let remainingMs: Int }
  /// Open HIA (real time) and blood (match time) replacements.
  var tempSubs: [TempSub] {
    guard current != nil, let s = state else { return [] }
    let events = live
    let returned = Set(events.filter { $0.type == "sub" && $0.data["kind"]?.string == "return" }.compactMap { $0.data["ref"]?.string })
    let hiaMs = (rules.hiaMinutes ?? 12) * 60_000
    let bloodMs = (rules.bloodMinutes ?? 15) * 60_000
    let iso = ISO8601DateFormatter()
    return events.compactMap { e in
      guard e.type == "sub", let kind = e.data["kind"]?.string, kind == "hia" || kind == "blood",
            let side = e.team, !s.dismissed.contains(e.id), !returned.contains(e.id) else { return nil }
      let remaining: Int
      if kind == "hia" {
        let started = iso.date(from: e.at) ?? now
        remaining = Int(started.addingTimeInterval(Double(hiaMs) / 1000).timeIntervalSince(now) * 1000)
      } else {
        remaining = cumBefore(e.period) + e.clockMs + bloodMs - cumNow
      }
      return TempSub(id: e.id, side: side, kind: kind, off: e.data["off"]?.int ?? 0, on: e.data["on"]?.int ?? 0, remainingMs: remaining)
    }
  }
  /// Shirt numbers on the pitch: starters, adjusted by replacements and returns,
  /// minus anyone sent off or in the sin bin. nil when there is no team sheet.
  func onField(_ side: Side) -> Set<Int>? { pitch(side)?.on }
  /// Who can come on: not on the pitch, not sent off, not in the sin bin.
  func available(_ side: Side) -> Set<Int>? {
    guard let p = pitch(side) else { return nil }
    return p.all.subtracting(p.on).subtracting(p.out)
  }
  private func pitch(_ side: Side) -> (on: Set<Int>, out: Set<Int>, all: Set<Int>)? {
    guard let team = current?.team(side) else { return nil }
    // No team sheet: an unscheduled match assumes the usual numbering (1–15 or 1–7 start, the rest on the bench).
    let numbered = team.sheet.isEmpty && current?.isQuick == true
    if team.sheet.isEmpty && !numbered { return nil }
    let sq = rules.squad
    var on = numbered ? Set(1...sq.starters) : Set(team.sheet.filter { $0.starter }.map { $0.shirt })
    let all = numbered ? Set(1...(sq.starters + sq.bench)) : Set(team.sheet.map { $0.shirt })
    var out = Set<Int>()
    for e in live where e.team == side {
      if e.type == "sub", let off = e.data["off"]?.int, let into = e.data["on"]?.int { on.remove(off); on.insert(into) }
      if e.type == "card", let c = e.data["colour"]?.string, c == "red" || c == "red20", let n = e.player { on.remove(n); out.insert(n) }
    }
    for b in bins where b.side == side && b.colour == "yellow" && b.remainingMs > 0 {
      if let n = b.player { on.remove(n); out.insert(n) }
    }
    return (on, out, all)
  }

  var pendingCount: Int { guard let s = state else { return 0 }; if s.quick != nil { return s.submitState == "done" ? 0 : 1 }; return s.events.filter { !s.sent.contains($0.id) && !s.rejected.contains($0.id) }.count }

  // MARK: Alerts
  private func tick() {
    now = Date()
    guard current != nil, var s = state, s.period > 0 else { return }
    if s.running, clockMs >= periodMs, !s.alerted.contains("p\(s.period)") {
      s.alerted.insert("p\(s.period)"); state = s; save(); buzz(times: 3)
    }
    for b in bins where b.remainingMs <= 0 && !(state?.alerted.contains(b.id) ?? true) {
      state?.alerted.insert(b.id); save(); buzz(times: 4)
    }
    for t in tempSubs where t.remainingMs <= 0 && !(state?.alerted.contains(t.id) ?? true) {
      state?.alerted.insert(t.id); save(); buzz(times: 4)
    }
  }
  private func haptic(_ t: WKHapticType) { WKInterfaceDevice.current().play(t) }
  private func buzz(times: Int) {
    for i in 0..<times { DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.6) { WKInterfaceDevice.current().play(.notification) } }
  }

  // MARK: Sync
  func submit(notes: String) { state?.notes = notes; state?.submitState = "pending"; save(); Task { await sync() } }

  func sync() async {
    guard !syncing, api.token != nil, online else { return }
    syncing = true; defer { syncing = false }
    for var m in allSavedMatches() {
      if let q = m.quick {
        // Unscheduled: nothing goes up until full time, then the whole match at once.
        guard m.submitState == "pending" else { continue }
        do {
          let body = APIClient.QuickBody(
            clientId: "q-\(deviceId)-\(-m.fixtureId)", startedAt: q.kickoff, notes: m.notes, deviceId: deviceId,
            home: .init(name: q.home.name, colour: q.home.colour), away: .init(name: q.away.name, colour: q.away.colour), events: m.events)
          _ = try await api.uploadQuick(body)
          m = (m.fixtureId == state?.fixtureId ? state : nil) ?? m
          m.submitState = "done"; m.sent = Set(m.events.map(\.id))
        } catch let e as APIClient.APIError where e.status == 401 {
          lastError = "Pair again to upload"; return
        } catch let e as APIClient.APIError where e.status == 400 {
          m.submitState = "rejected"; lastError = "Server refused the match (\(e.code))"
        } catch { online = false; return }
        if m.fixtureId == state?.fixtureId { state = m }
        Self.store(m, "match-\(m.fixtureId).json")
        continue
      }
      let pending = m.events.filter { !m.sent.contains($0.id) && !m.rejected.contains($0.id) }
      do {
        if !pending.isEmpty {
          let r = try await api.upload(fixtureId: m.fixtureId, events: Array(pending.prefix(200)))
          // Re-read in case the referee tapped while we were uploading.
          m = (m.fixtureId == state?.fixtureId ? state : nil) ?? m
          m.sent.formUnion(r.accepted); m.rejected.formUnion(r.rejected.map(\.id))
          if r.rejected.contains(where: { $0.reason == "other_device" }) { m.lockedOut = true }
        }
        if m.submitState == "pending", m.events.allSatisfy({ m.sent.contains($0.id) || m.rejected.contains($0.id) }) {
          _ = try await api.submit(fixtureId: m.fixtureId, notes: m.notes, expectedEvents: m.sent.count)
          m.submitState = "done"
        }
        // The referee's fitness for the match, once Apple Health has the whole match (a minute after full time).
        if m.ended, m.fitnessSent != true, m.lockedOut != true, let from = m.kickedOffAt, let to = m.endedAt, Date().timeIntervalSince(to) > 60 {
          if let fit = await workout.summary(from: from, to: to) { _ = try await api.fitness(fixtureId: m.fixtureId, body: fit) }
          m.fitnessSent = true
        }
        if m.fixtureId == state?.fixtureId { state = m }
        Self.store(m, "match-\(m.fixtureId).json")
      } catch let e as APIClient.APIError where e.status == 401 {
        lastError = "Pair again to upload"; return
      } catch let e as APIClient.APIError where e.status == 404 || e.status == 403 {
        // The match was removed or reassigned on the server (e.g. a demo reset): forget the local copy.
        try? FileManager.default.removeItem(at: Self.url("match-\(m.fixtureId).json"))
        if state?.fixtureId == m.fixtureId { close() }
        continue
      } catch { online = false; return }
    }
    reloadQuickMatches()
  }
}
