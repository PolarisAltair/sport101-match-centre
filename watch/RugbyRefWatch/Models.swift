import Foundation

// Mirrors the server's JSON exactly (src/ruleset.ts and GET /api/fixtures).

struct Player: Codable, Hashable { let shirt: Int; let name: String; let starter: Bool }

struct TeamInfo: Codable, Hashable {
  let name: String
  let short: String?
  let colour: String?          // jersey colour set by the league admin, e.g. "#d32f2f"
  let sheet: [Player]
  var label: String { short ?? name }
  func surname(_ n: Int?) -> String? {
    guard let n else { return nil }
    return sheet.first { $0.shirt == n }?.name.split(separator: " ").last.map(String.init)
  }
}

struct CardRule: Codable, Hashable { let label: String; let minutes: Int?; let replaceAfter: Bool }
struct Squad: Codable, Hashable { let starters: Int; let bench: Int }

struct Rules: Codable, Hashable {
  var format: String?          // "15s" or "7s"
  var periods: Int
  var periodMinutes: Int
  var conversionSeconds: Int
  var penaltyKickSeconds: Int?
  var hiaMinutes: Int?          // HIA: real (continuous) time
  var bloodMinutes: Int?        // blood: match time
  var scoring: [String: Int]
  var cards: [String: CardRule]
  var squad: Squad
  var extraTimeMinutes: Int? = nil   // each period of extra time in a drawn knockout match (7s: 5, 15s: 10)

  /// World Rugby 15s defaults, used only if nothing has been downloaded yet.
  static let fallback = Rules(
    format: "15s", periods: 2, periodMinutes: 40, conversionSeconds: 90, penaltyKickSeconds: 60, hiaMinutes: 12, bloodMinutes: 15,
    scoring: ["try": 5, "conversion": 2, "penalty_goal": 3, "drop_goal": 3, "penalty_try": 7],
    cards: ["yellow": CardRule(label: "Yellow card", minutes: 10, replaceAfter: false),
            "red": CardRule(label: "Red card", minutes: nil, replaceAfter: false)],
    squad: Squad(starters: 15, bench: 8))

  /// Laws for an unscheduled match (no competition to download them from). Same as the server's presets.
  static let fifteens = Rules(
    format: "15s", periods: 2, periodMinutes: 40, conversionSeconds: 90, penaltyKickSeconds: 60, hiaMinutes: 12, bloodMinutes: 15,
    scoring: ["try": 5, "conversion": 2, "penalty_goal": 3, "drop_goal": 3, "penalty_try": 7],
    cards: ["yellow": CardRule(label: "Yellow card (sin bin)", minutes: 10, replaceAfter: false),
            "red20": CardRule(label: "20-minute red card", minutes: 20, replaceAfter: true),
            "red": CardRule(label: "Red card", minutes: nil, replaceAfter: false)],
    squad: Squad(starters: 15, bench: 8), extraTimeMinutes: 10)
  static let sevens = Rules(
    format: "7s", periods: 2, periodMinutes: 7, conversionSeconds: 30, penaltyKickSeconds: 30, hiaMinutes: 12, bloodMinutes: 15,
    scoring: ["try": 5, "conversion": 2, "penalty_goal": 3, "drop_goal": 3, "penalty_try": 7],
    cards: ["yellow": CardRule(label: "Yellow card (sin bin)", minutes: 2, replaceAfter: false),
            "red": CardRule(label: "Red card", minutes: nil, replaceAfter: false)],
    squad: Squad(starters: 7, bench: 5), extraTimeMinutes: 5)
}

struct JerseyColour: Codable, Hashable {
  let name: String
  let hex: String
  static let defaults: [JerseyColour] = [
    JerseyColour(name: "Red", hex: "#d32f2f"), JerseyColour(name: "Maroon", hex: "#7b1f2b"),
    JerseyColour(name: "Orange", hex: "#f57c00"), JerseyColour(name: "Gold", hex: "#f2b705"),
    JerseyColour(name: "Yellow", hex: "#ffe14d"), JerseyColour(name: "Green", hex: "#2e7d32"),
    JerseyColour(name: "Light green", hex: "#7cc576"), JerseyColour(name: "Sky blue", hex: "#5aa9ff"),
    JerseyColour(name: "Blue", hex: "#1e5bd6"), JerseyColour(name: "Navy", hex: "#1b2a4a"),
    JerseyColour(name: "Purple", hex: "#6a3fa0"), JerseyColour(name: "Pink", hex: "#e75a9b"),
    JerseyColour(name: "Black", hex: "#111111"), JerseyColour(name: "Grey", hex: "#8a8f93"),
    JerseyColour(name: "White", hex: "#f4f4f4"),
  ]
  /// "Red" for "#d32f2f"; used to name the teams in an unscheduled match.
  static func name(for hex: String) -> String? { defaults.first { $0.hex.lowercased() == hex.lowercased() }?.name }
}

struct Fixture: Codable, Identifiable, Hashable {
  let id: Int
  let kickoff: String
  let venue: String?
  let status: String
  let competition: String
  let home: TeamInfo
  let away: TeamInfo
  let rules: Rules                     // the competition's rules
  let presets: [String: Rules]?        // "15s" and "7s", so the referee can switch
  let colours: [JerseyColour]?         // jersey colour palette
  let recorder: String?                // the one device recording this match, if any
  var knockout: Bool? = nil            // extra time and golden try only in knockout matches (nil: unscheduled, or an older server)
  func team(_ side: Side) -> TeamInfo { side == .home ? home : away }

  /// A match the referee starts on the watch with no fixture: teams are known by jersey colour, players by number.
  /// Its id is negative (minus the start time in seconds), so it can never clash with a server fixture.
  var isQuick: Bool { id < 0 }
  static func quick(id: Int, homeColour: String = "#d32f2f", awayColour: String = "#1e5bd6", rules: Rules = .fifteens) -> Fixture {
    func team(_ hex: String, _ fallback: String) -> TeamInfo {
      TeamInfo(name: JerseyColour.name(for: hex) ?? fallback, short: nil, colour: hex, sheet: [])
    }
    return Fixture(id: id, kickoff: ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: Double(-id))), venue: nil,
                   status: "quick", competition: "Unscheduled", home: team(homeColour, "Home"), away: team(awayColour, "Away"),
                   rules: rules, presets: ["15s": .fifteens, "7s": .sevens], colours: nil, recorder: nil)
  }
}

enum Side: String, Codable { case home, away }

/// A value inside an event's `data` object (strings or integers only).
enum DataValue: Codable, Hashable {
  case string(String), int(Int)
  init(from d: Decoder) throws {
    let c = try d.singleValueContainer()
    if let i = try? c.decode(Int.self) { self = .int(i) } else { self = .string(try c.decode(String.self)) }
  }
  func encode(to e: Encoder) throws {
    var c = e.singleValueContainer()
    switch self { case .string(let s): try c.encode(s); case .int(let i): try c.encode(i) }
  }
  var string: String? { if case .string(let s) = self { return s }; return nil }
  var int: Int? { if case .int(let i) = self { return i }; return nil }
}

struct MatchEvent: Codable, Identifiable, Hashable {
  let id: String
  let fixtureId: Int
  let seq: Int
  let type: String          // setup, period_start, period_end, clock_pause, clock_resume, score, conversion_missed, penalty_missed, card, sub, void, match_end
  var team: Side?
  var player: Int?
  var data: [String: DataValue]
  let period: Int
  let clockMs: Int
  let at: String
  let deviceId: String
}

/// What the referee chose before kick-off.
struct MatchSetup: Codable, Hashable {
  var format: String
  var periodMinutes: Int
  var homeColour: String
  var awayColour: String
  var yellowMinutes: Int? = nil   // nil = the standard for the laws in use
  var red20Minutes: Int? = nil
}

/// Everything about one match that lives on the watch. Saved after every tap.
struct MatchState: Codable {
  var fixtureId: Int
  var events: [MatchEvent] = []
  var seq = 0
  var period = 0
  var running = false
  var accMs = 0
  var since: Date?
  var periodLens: [Int] = []
  var ended = false
  var sent: Set<String> = []
  var rejected: Set<String> = []
  var alerted: Set<String> = []
  var dismissed: Set<String> = []
  var notes = ""
  var submitState: String? // nil, "pending", "done"
  var setup: MatchSetup?
  var lockedOut: Bool? = nil   // the server refused this watch: another device records this match
  var quick: Fixture? = nil    // set for an unscheduled match: its made-up fixture lives with it on the watch
  var kickedOffAt: Date? = nil  // first kick-off and full time: the window for the referee's fitness summary
  var endedAt: Date? = nil
  var fitnessSent: Bool? = nil
}
