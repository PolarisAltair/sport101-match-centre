import Foundation
import HealthKit

/// Runs a workout session during the match. That is what keeps a watch app
/// alive with the screen down for 80+ minutes, and it lets the timer and
/// haptics keep working. It also records the referee's heart rate and
/// distance in Apple Health.
///
/// watchOS runs one workout at a time: a referee who records the match in their own fitness app (Strava, Apple's
/// Workout app…) turns on "Use my own fitness app", and this app then doesn't start a workout. Either way, after full
/// time the match's steps, distance, heart rate and energy are read back from Apple Health (whichever app recorded
/// them) and sent to the Match Centre.
final class WorkoutKeeper: NSObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
  private let health = HKHealthStore()
  private var session: HKWorkoutSession?
  private var builder: HKLiveWorkoutBuilder?

  /// Health is used only once the app's Info settings include the Health permission text
  /// (see watch/README.md). Without it, the app runs normally, just without the workout session.
  private var healthReady: Bool {
    HKHealthStore.isHealthDataAvailable()
      && Bundle.main.object(forInfoDictionaryKey: "NSHealthUpdateUsageDescription") != nil
      && Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") != nil
  }

  func requestAuthorisation() {
    guard healthReady else { return }
    let share: Set = [HKObjectType.workoutType()]
    let read: Set = [HKObjectType.quantityType(forIdentifier: .heartRate)!, HKObjectType.quantityType(forIdentifier: .distanceWalkingRunning)!,
                     HKObjectType.quantityType(forIdentifier: .stepCount)!, HKObjectType.quantityType(forIdentifier: .activeEnergyBurned)!]
    health.requestAuthorization(toShare: share, read: read) { _, _ in }
  }

  /// Settings → "Use my own fitness app": then this app leaves the workout to the referee's own app.
  static var ownFitnessApp: Bool { UserDefaults.standard.bool(forKey: "ownFitnessApp") }

  func start() {
    guard session == nil, healthReady, !Self.ownFitnessApp else { return }
    let config = HKWorkoutConfiguration()
    config.activityType = .rugby
    config.locationType = .outdoor
    do {
      let s = try HKWorkoutSession(healthStore: health, configuration: config)
      let b = s.associatedWorkoutBuilder()
      b.dataSource = HKLiveWorkoutDataSource(healthStore: health, workoutConfiguration: config)
      s.delegate = self; b.delegate = self
      session = s; builder = b
      let start = Date()
      s.startActivity(with: start)
      b.beginCollection(withStart: start) { _, _ in }
    } catch {
      // Without a workout session the app still works while the screen is on.
      print("Workout session unavailable: \(error)")
    }
  }

  func stop() {
    guard let s = session, let b = builder else { return }
    s.end()
    b.endCollection(withEnd: Date()) { _, _ in b.finishWorkout { _, _ in } }
    session = nil; builder = nil
  }

  /// The match as Apple Health saw it: steps, distance, active energy and heart rate between kick-off and full time.
  func summary(from: Date, to: Date) async -> APIClient.FitnessBody? {
    guard healthReady, to > from else { return nil }
    let pred = HKQuery.predicateForSamples(withStart: from, end: to, options: [])
    func stat(_ id: HKQuantityTypeIdentifier, _ opts: HKStatisticsOptions) async -> HKStatistics? {
      await withCheckedContinuation { (c: CheckedContinuation<HKStatistics?, Never>) in
        let q = HKStatisticsQuery(quantityType: HKQuantityType(id), quantitySamplePredicate: pred, options: opts) { _, st, _ in c.resume(returning: st) }
        health.execute(q)
      }
    }
    let bpm = HKUnit.count().unitDivided(by: .minute())
    let steps = await stat(.stepCount, .cumulativeSum)?.sumQuantity()?.doubleValue(for: .count())
    let dist = await stat(.distanceWalkingRunning, .cumulativeSum)?.sumQuantity()?.doubleValue(for: .meter())
    let kcal = await stat(.activeEnergyBurned, .cumulativeSum)?.sumQuantity()?.doubleValue(for: .kilocalorie())
    let hr = await stat(.heartRate, [.discreteMin, .discreteMax, .discreteAverage])
    let iso = ISO8601DateFormatter()
    let body = APIClient.FitnessBody(start: iso.string(from: from), end: iso.string(from: to),
      steps: steps.map { Int($0.rounded()) }, distanceM: dist.map { Int($0.rounded()) }, kcal: kcal.map { Int($0.rounded()) },
      hrMin: hr?.minimumQuantity().map { Int($0.doubleValue(for: bpm).rounded()) }, hrMax: hr?.maximumQuantity().map { Int($0.doubleValue(for: bpm).rounded()) },
      hrAvg: hr?.averageQuantity().map { Int($0.doubleValue(for: bpm).rounded()) },
      source: Self.ownFitnessApp ? "apple-health" : "apple-watch-workout")
    return body.steps == nil && body.distanceM == nil && body.hrMax == nil ? nil : body
  }

  func workoutSession(_ s: HKWorkoutSession, didChangeTo to: HKWorkoutSessionState, from: HKWorkoutSessionState, date: Date) {}
  func workoutSession(_ s: HKWorkoutSession, didFailWithError error: Error) { session = nil; builder = nil }
  func workoutBuilder(_ b: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {}
  func workoutBuilderDidCollectEvent(_ b: HKLiveWorkoutBuilder) {}
}
