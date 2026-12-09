import Foundation

/// Talks to the Match Centre server. The watch can reach it directly over
/// Wi-Fi or cellular, or through the paired iPhone's connection.
final class APIClient {
  /// Set this to your deployed site, e.g. https://matchcentre.example.ae
  static var baseURL = URL(string: UserDefaults.standard.string(forKey: "baseURL") ?? "https://app.sport101.ae")!

  struct APIError: Error { let status: Int; let code: String }
  struct Session: Codable { let token: String; let official: Official }
  struct Official: Codable { let id: Int; let name: String }
  struct UploadResult: Codable { let accepted: [String]; let rejected: [Rejected]; let status: String
    struct Rejected: Codable { let id: String; let reason: String } }
  struct SubmitResult: Codable { let ok: Bool; let reportUrl: String? }

  var token: String? {
    get { UserDefaults.standard.string(forKey: "token") }
    set { UserDefaults.standard.set(newValue, forKey: "token") }
  }

  private lazy var http: URLSession = {
    let c = URLSessionConfiguration.default
    c.timeoutIntervalForRequest = 15
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()

  private func send<T: Decodable>(_ method: String, _ path: String, body: Encodable? = nil) async throws -> T {
    var req = URLRequest(url: Self.baseURL.appendingPathComponent(path))
    req.httpMethod = method
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body { req.httpBody = try JSONEncoder().encode(AnyEncodable(body)) }
    let (data, resp) = try await http.data(for: req)
    let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
      let code = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? "http_\(status)"
      throw APIError(status: status, code: code)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }

  func pair(code: String) async throws -> Session {
    let s: Session = try await send("POST", "api/pair/claim", body: ["code": code])
    token = s.token
    UserDefaults.standard.set(s.official.name, forKey: "officialName")
    return s
  }
  func fixtures() async throws -> [Fixture] { try await send("GET", "api/fixtures") }
  func upload(fixtureId: Int, events: [MatchEvent]) async throws -> UploadResult {
    try await send("POST", "api/fixtures/\(fixtureId)/events", body: ["events": events])
  }
  func submit(fixtureId: Int, notes: String, expectedEvents: Int) async throws -> SubmitResult {
    try await send("POST", "api/fixtures/\(fixtureId)/submit", body: SubmitBody(notes: notes, expectedEvents: expectedEvents))
  }
  private struct SubmitBody: Encodable { let notes: String; let expectedEvents: Int }

  /// An unscheduled match goes up whole, once, at full time. Repeating it is safe (same clientId).
  struct QuickTeam: Encodable { let name: String; let colour: String? }
  struct QuickBody: Encodable {
    let clientId: String; let startedAt: String; let notes: String; let deviceId: String
    let home: QuickTeam; let away: QuickTeam; let events: [MatchEvent]
  }
  struct QuickResult: Codable { let ok: Bool; let id: Int }
  func uploadQuick(_ body: QuickBody) async throws -> QuickResult { try await send("POST", "api/quick-matches", body: body) }

  /// The referee's steps, distance and heart rate for a match (from Apple Health). Sending again replaces it.
  struct FitnessBody: Encodable { let start: String; let end: String; let steps: Int?; let distanceM: Int?; let kcal: Int?
    let hrMin: Int?; let hrMax: Int?; let hrAvg: Int?; let source: String }
  struct OK: Codable { let ok: Bool }
  func fitness(fixtureId: Int, body: FitnessBody) async throws -> OK { try await send("POST", "api/fixtures/\(fixtureId)/fitness", body: body) }
}

private struct AnyEncodable: Encodable {
  let value: Encodable
  init(_ v: Encodable) { value = v }
  func encode(to e: Encoder) throws { try value.encode(to: e) }
}
