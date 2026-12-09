package ae.sport101.refwatch.core

import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** A non-2xx answer from the server, e.g. 401 / "unauthorised". */
class ApiError(val status: Int, val code: String) : Exception("HTTP $status $code")

/** The few things the match logic needs from the watch. The Android versions live in the app folder. */
interface Storage {
  fun read(name: String): String?
  fun write(name: String, text: String)
  fun delete(name: String)
  fun list(): List<String>
}
interface Http {
  /** Sends a request to the Match Centre; throws [ApiError] for an error answer and any other exception for no connection. */
  suspend fun send(method: String, path: String, body: String?, token: String?): String
}
interface Haptics {
  fun click(); fun start(); fun stop(); fun undo()
  fun buzz(times: Int)
}

/**
 * Owns the match on the wrist: the same logic as the Apple Watch app (MatchStore.swift).
 * Every action is saved to the watch first and uploaded later; the server ignores
 * duplicates, so retrying is always safe. All calls happen on the main thread.
 */
class MatchStore(
  private val storage: Storage,
  private val http: Http,
  private val haptics: Haptics,
  private val scope: CoroutineScope,
  private val nowMs: () -> Long = System::currentTimeMillis,
) {
  var fixtures: List<Fixture> = emptyList(); private set
  var current: Fixture? = null; private set
  var state: MatchState? = null; private set
  var online = true; private set
  var lastError: String? = null; private set
  /** Unscheduled matches kept on this watch, newest first. Deleted automatically after [QUICK_KEEP_DAYS] days. */
  var quickMatches: List<MatchState> = emptyList(); private set
  companion object { const val QUICK_KEEP_DAYS = 30 }

  /** Bumped on every change and every clock tick, so the screens redraw. */
  private val _revision = MutableStateFlow(0L)
  val revision: StateFlow<Long> = _revision
  private fun changed() { _revision.value = _revision.value + 1 }

  val deviceId: String = storage.read("deviceId") ?: ("wear-" + UUID.randomUUID().toString().take(8)).also { storage.write("deviceId", it) }
  private var syncing = false
  private val json = Json { ignoreUnknownKeys = true }

  var token: String?
    get() = storage.read("token")?.takeIf { it.isNotBlank() }
    private set(v) { if (v == null) storage.delete("token") else storage.write("token", v) }
  val isPaired: Boolean get() = token != null
  val officialName: String? get() = storage.read("officialName")

  /** Count up (time played) or down (time left, then +added time). Display only. */
  var countDown: Boolean
    get() = storage.read("countDown") == "1"
    set(v) { storage.write("countDown", if (v) "1" else "0"); changed() }

  /** Which Match Centre this watch talks to: the live site, or (testing) the Mac's demo server. Change only before pairing. */
  var server: String
    get() = storage.read("server") ?: UrlHttp.DEFAULT_BASE_URL
    set(v) { storage.write("server", v); storage.delete("fixtures.json"); fixtures = emptyList(); lastError = null; changed() }

  init {
    fixtures = storage.read("fixtures.json")?.let { parseFixtures(it) } ?: emptyList()
    purgeOldQuickMatches()
  }

  /** Starts the clock tick (alerts) and the regular upload. Call once. */
  fun start() {
    scope.launch { while (true) { delay(250); tick() } }
    scope.launch { while (true) { delay(10_000); sync() } }
  }

  /** One recorder per match: true when another phone or watch is already recording it. */
  val recordedElsewhere: Boolean
    get() {
      if (state?.lockedOut == true) return true
      val r = current?.recorder ?: return false
      return r != deviceId
    }

  // Persistence
  private fun save() { state?.let { storage.write("match-${it.fixtureId}.json", it.toJson().toString()) }; changed() }
  private fun loadMatch(id: Int): MatchState? = storage.read("match-$id.json")?.let { runCatching { MatchState.fromJson(json.parseToJsonElement(it).jsonObject) }.getOrNull() }
  private fun allSavedMatchIds(): List<Int> = storage.list().mapNotNull { Regex("^match-(-?\\d+)\\.json$").find(it)?.groupValues?.get(1)?.toIntOrNull() }
  private fun parseFixtures(text: String): List<Fixture>? = runCatching { Fixture.listFromJson(json.parseToJsonElement(text).jsonArray) }.getOrNull()

  // Fixtures
  suspend fun pair(code: String): Boolean {
    return try {
      val body = JsonObject(mapOf("code" to JsonPrimitive(code))).toString()
      val r = json.parseToJsonElement(http.send("POST", "api/pair/claim", body, null)).jsonObject
      token = r.str("token")
      r.obj("official")?.str("name")?.let { storage.write("officialName", it) }
      lastError = null; online = true; changed()
      refresh(); true
    } catch (e: ApiError) {
      lastError = if (e.code == "bad_code" || e.status == 400 || e.status == 404) "Code not recognised" else "Server error ${e.status}"; changed(); false
    } catch (e: Exception) {
      lastError = "No connection"; online = false; changed(); false
    }
  }

  suspend fun refresh() {
    val t = token ?: return
    try {
      val text = http.send("GET", "api/fixtures", null, t)
      val list = try {
        Fixture.listFromJson(json.parseToJsonElement(text).jsonArray)
      } catch (e: Exception) {
        // Show what came back, so a wrong server or an unexpected answer is easy to spot.
        lastError = "Couldn't read matches: " + text.take(80).replace("\n", " "); changed(); return
      }
      fixtures = list; storage.write("fixtures.json", text)
      current?.let { c -> list.firstOrNull { it.id == c.id }?.let { current = it } }   // e.g. recorder changed
      lastError = Fixture.lastSkipped; online = true
    } catch (e: ApiError) {
      lastError = if (e.status == 401) { token = null; "Pair again" } else "Server said ${e.status} ${e.code}"
    } catch (e: Exception) {
      online = false; lastError = "No connection: " + (e.message ?: e.javaClass.simpleName).take(60)
    }
    changed()
  }

  fun open(f: Fixture) {
    current = f
    state = loadMatch(f.id) ?: MatchState(f.id)
    save()
  }
  fun close() { current = null; state = null; reloadQuickMatches(); changed() }

  // Unscheduled matches: no fixture, jersey colours and shirt numbers only. Works before pairing; uploads once paired.
  val isQuick: Boolean get() = current?.isQuick == true
  fun newQuickMatch() {
    var id = -(nowMs() / 1000).toInt()
    while (storage.read("match-$id.json") != null) id -= 1   // two taps in one second
    current = Fixture.quick(id)
    state = MatchState(id)
    save(); reloadQuickMatches()
  }
  fun openQuick(m: MatchState) {
    val s = loadMatch(m.fixtureId) ?: m
    current = s.quickFixture(); state = s; changed()
  }
  /** Remove one from the list (before kick-off, or once uploaded). */
  fun deleteQuick(m: MatchState) { storage.delete("match-${m.fixtureId}.json"); reloadQuickMatches(); changed() }
  fun reloadQuickMatches() {
    quickMatches = allSavedMatchIds().filter { it < 0 }.sorted().mapNotNull { loadMatch(it) }
  }
  /** Unscheduled matches stay on the watch for 30 days, then delete themselves. */
  private fun purgeOldQuickMatches() {
    val cutoff = nowMs() / 1000 - QUICK_KEEP_DAYS * 86_400L
    for (id in allSavedMatchIds()) if (id < 0 && -id.toLong() < cutoff) storage.delete("match-$id.json")
    reloadQuickMatches()
  }

  /** Forget the pairing (e.g. a different referee uses this watch). Unsent matches stay on the watch. */
  fun unpair() { token = null; storage.delete("officialName"); close() }

  // Setup (before kick-off): 7s/15s, half length, card times, jersey colours
  val setup: MatchSetup get() = state?.setup ?: defaultSetup
  private val defaultSetup: MatchSetup
    get() {
      val f = current
      return MatchSetup(f?.rules?.format ?: "15s", f?.rules?.periodMinutes ?: 40, f?.home?.colour ?: "#5aa9ff", f?.away?.colour ?: "#ffb35a")
    }
  private fun baseRules(format: String): Rules {
    val f = current ?: return Rules.FALLBACK
    if (format != (f.rules.format ?: "15s")) f.presets?.get(format)?.let { return it }
    return f.rules
  }
  /** The rules for this match: the competition's, changed by the referee's setup. */
  val rules: Rules
    get() {
      val su = setup
      var r = baseRules(su.format).copy(periodMinutes = su.periodMinutes)
      val cards = r.cards.toMutableMap()
      su.yellowMinutes?.let { y -> cards["yellow"]?.let { cards["yellow"] = it.copy(minutes = y) } }
      su.red20Minutes?.let { m -> cards["red20"]?.let { cards["red20"] = it.copy(minutes = m) } }
      r = r.copy(cards = cards)
      return r
    }
  private fun updateSetup(su: MatchSetup) { state?.setup = su; save() }
  fun changeCardMinutes(colour: String, delta: Int) {
    val next = ((rules.cards[colour]?.minutes ?: 10) + delta).coerceIn(1, 30)
    updateSetup(if (colour == "red20") setup.copy(red20Minutes = next) else setup.copy(yellowMinutes = next))
  }
  fun setFormat(format: String) {
    updateSetup(setup.copy(format = format, periodMinutes = baseRules(format).periodMinutes, yellowMinutes = null, red20Minutes = null))
  }
  fun changeHalf(delta: Int) { updateSetup(setup.copy(periodMinutes = (setup.periodMinutes + delta).coerceIn(1, 60))) }
  fun setColour(side: Side, hex: String) {
    updateSetup(if (side == Side.HOME) setup.copy(homeColour = hex) else setup.copy(awayColour = hex))
    state?.takeIf { it.quick }?.let { current = it.quickFixture(); changed() }   // teams are named after their colours
  }
  fun colourHex(side: Side): String = if (side == Side.HOME) setup.homeColour else setup.awayColour
  val palette: List<JerseyColour> get() = current?.colours?.takeIf { it.isNotEmpty() } ?: JerseyColour.DEFAULTS

  // Clock
  val clockMs: Long
    get() {
      val s = state ?: return 0
      return s.accMs + if (s.running) (nowMs() - (s.since ?: nowMs())).coerceAtLeast(0) else 0
    }
  private fun cumBefore(period: Int): Long = state?.periodLens?.take((period - 1).coerceAtLeast(0))?.sum() ?: 0L
  private val cumNow: Long get() = cumBefore(state?.period ?: 0) + clockMs
  /** Half time, or between any two periods. */
  val betweenPeriods: Boolean
    get() { val s = state ?: return false; return s.period > 0 && !s.running && s.periodLens.size >= s.period }
  /** Clock stopped mid-period (not half time). */
  val timeOff: Boolean
    get() { val s = state ?: return false; return s.period > 0 && !s.running && !betweenPeriods }

  fun startPeriod() {
    if (state?.period == 0) {
      // Record what the referee set up, so the website and report use the same rules.
      val su = setup
      val data = mutableMapOf<String, Any>("format" to su.format, "periodMinutes" to su.periodMinutes, "homeColour" to su.homeColour, "awayColour" to su.awayColour)
      rules.cards["yellow"]?.minutes?.let { data["yellowMinutes"] = it }
      rules.cards["red20"]?.minutes?.let { data["red20Minutes"] = it }
      record("setup", data = data)
    }
    val s = state ?: return
    if (s.kickedOffAt == null) s.kickedOffAt = nowMs()
    s.period += 1; s.accMs = 0; s.running = true; s.since = nowMs()
    record("period_start"); haptics.start()
  }
  fun toggleClock() {
    val s = state ?: return
    if (s.running) {
      s.accMs += nowMs() - (s.since ?: nowMs()); s.running = false
      record("clock_pause"); haptics.stop()
    } else {
      s.since = nowMs(); s.running = true
      record("clock_resume"); haptics.start()
    }
  }
  fun endPeriod() {
    val s = state ?: return
    if (s.running) { s.accMs += nowMs() - (s.since ?: nowMs()); s.running = false }
    s.periodLens.add(s.accMs)
    record("period_end"); haptics.stop()
  }
  fun endMatch() { record("match_end"); state?.ended = true; state?.endedAt = nowMs(); save() }

  // ---------- The referee's fitness during the match (fed by MatchService from the watch's sensors) ----------
  /** The step counter counts from the watch's last restart: the match's steps are the rise since kick-off. */
  fun onSteps(total: Long) {
    val s = state ?: return
    if (s.ended || s.period == 0) return
    val base = s.stepsBase
    if (base == null || total < base) { s.stepsBase = total - s.steps; return }   // first reading, or the watch restarted
    s.steps = total - base
  }
  fun onHeartRate(bpm: Int) {
    val s = state ?: return
    if (s.ended || s.period == 0 || bpm < 35 || bpm > 230) return
    s.hrMin = minOf(s.hrMin ?: bpm, bpm); s.hrMax = maxOf(s.hrMax ?: bpm, bpm); s.hrSum += bpm; s.hrN += 1
  }
  fun saveFitness() { if (state?.ended == false) save() }

  // Recording
  fun record(type: String, team: Side? = null, player: Int? = null, data: Map<String, Any> = emptyMap()): MatchEvent? {
    val s = state ?: return null
    val e = MatchEvent(
      id = UUID.randomUUID().toString(), fixtureId = s.fixtureId, seq = s.seq, type = type, team = team, player = player,
      data = data, period = s.period.coerceAtLeast(1), clockMs = clockMs, at = Instant.ofEpochMilli(nowMs()).toString(), deviceId = deviceId,
    )
    s.seq += 1; s.events.add(e); save()
    scope.launch { sync() }
    return e
  }
  fun score(kind: String, team: Side, player: Int?) {
    record("score", team, player, mapOf("kind" to kind)); haptics.click()
    // Score in extra time: offer full time (golden try). After a try, wait for the conversion first.
    if (isExtra(state?.period ?: 0) && kind != "try") { goldenPrompt = team; haptics.buzz(2); changed() }
  }
  /** Set when someone scores in extra time; the match screen asks whether to end the match. */
  var goldenPrompt: Side? = null
  fun clearGolden() { goldenPrompt = null; changed() }

  // Extra time: the periods after the last regular one, shorter (7s: 5 minutes each way, 15s: 10).
  val extraMinutes: Int get() = rules.extraTimeMinutes ?: if (rules.format == "7s") 5 else 10
  fun isExtra(period: Int) = period > rules.periods
  /** The next period may be started: always in normal time; extra time only in a knockout match level at full time
   *  (pool and league matches can be drawn). Unscheduled matches: the referee's call when level. */
  val nextPeriodAllowed: Boolean
    get() {
      val s = state ?: return false
      if (!isExtra(s.period + 1)) return true
      if (current?.knockout == false) return false
      return s.period > rules.periods || points(Side.HOME) == points(Side.AWAY)
    }
  fun periodMinutesOf(period: Int) = if (isExtra(period)) extraMinutes else rules.periodMinutes
  /** Length of the period being played now, in milliseconds. */
  val periodMs: Long get() = periodMinutesOf(maxOf(1, state?.period ?: 1)) * 60_000L
  /** "ET1" for the first period of extra time, "P2" otherwise. */
  fun periodTag(period: Int) = if (isExtra(period)) "ET${period - rules.periods}" else "P$period"
  /** Match minute as on the website: cumulative, extra time continuing the count, +added time. */
  fun minuteOf(period: Int, clockMs: Long): String {
    val r = rules
    val len = periodMinutesOf(period)
    val base = if (isExtra(period)) r.periods * r.periodMinutes + (period - r.periods - 1) * extraMinutes else (period - 1) * r.periodMinutes
    val n = (clockMs / 60_000).toInt()
    return if (n >= len) "${base + len}+${n - len + 1}'" else "${base + n + 1}'"
  }
  /** A missed kick at goal still records the kicker (World Rugby statistics). */
  fun kickMissed(kind: String, team: Side, player: Int?) {
    record(if (kind == "conversion") "conversion_missed" else "penalty_missed", team, player); haptics.click()
    if (kind == "conversion" && isExtra(state?.period ?: 0)) { goldenPrompt = team; haptics.buzz(2); changed() }
  }
  fun card(colour: String, team: Side, player: Int?) { record("card", team, player, mapOf("colour" to colour)); haptics.click() }
  fun sub(team: Side, off: Int, on: Int, kind: String) { record("sub", team, null, mapOf("off" to off, "on" to on, "kind" to kind)); haptics.click() }
  /** The original player comes back on for a temporary (HIA or blood) replacement. */
  fun returnPlayer(t: TempSub) {
    record("sub", t.side, null, mapOf("kind" to "return", "off" to t.on, "on" to t.off, "ref" to t.id)); haptics.click()
  }
  fun undoLast() {
    val last = live.lastOrNull { it.type in setOf("score", "card", "sub", "conversion_missed", "penalty_missed") } ?: return
    record("void", data = mapOf("target" to last.id)); haptics.undo()
  }
  fun dismiss(id: String) { state?.dismissed?.add(id); save() }
  /** The shot clock for a kick at goal ran out. */
  fun kickClockExpired() = haptics.buzz(2)
  /** A light tap, e.g. when a spoken number is accepted. */
  fun tap() = haptics.click()

  // Derived
  val live: List<MatchEvent>
    get() {
      val s = state ?: return emptyList()
      val voided = s.events.filter { it.type == "void" }.mapNotNull { it.str("target") }.toSet()
      return s.events.filter { it.type != "void" && it.id !in voided }
    }
  fun points(side: Side): Int {
    val scoring = rules.scoring
    return live.filter { it.type == "score" && it.team == side }.sumOf { scoring[it.str("kind") ?: ""] ?: 0 }
  }

  data class Bin(val id: String, val side: Side, val player: Int?, val colour: String, val remainingMs: Long)
  val bins: List<Bin>
    get() {
      val s = state ?: return emptyList()
      if (current == null) return emptyList()
      val cards = rules.cards
      val nowCum = cumNow
      return live.mapNotNull { e ->
        val colour = e.str("colour") ?: return@mapNotNull null
        val mins = cards[colour]?.minutes ?: return@mapNotNull null
        val side = e.team ?: return@mapNotNull null
        if (e.type != "card" || e.id in s.dismissed) return@mapNotNull null
        val end = cumBefore(e.period) + e.clockMs + mins * 60_000L
        Bin(e.id, side, e.player, colour, end - nowCum)
      }
    }

  data class TempSub(val id: String, val side: Side, val kind: String, val off: Int, val on: Int, val remainingMs: Long)
  /** Open HIA (real time) and blood (match time) replacements. */
  val tempSubs: List<TempSub>
    get() {
      val s = state ?: return emptyList()
      if (current == null) return emptyList()
      val events = live
      val returned = events.filter { it.type == "sub" && it.str("kind") == "return" }.mapNotNull { it.str("ref") }.toSet()
      val hiaMs = (rules.hiaMinutes ?: 12) * 60_000L
      val bloodMs = (rules.bloodMinutes ?: 15) * 60_000L
      val nowCum = cumNow
      return events.mapNotNull { e ->
        val kind = e.str("kind")
        if (e.type != "sub" || (kind != "hia" && kind != "blood")) return@mapNotNull null
        val side = e.team ?: return@mapNotNull null
        if (e.id in s.dismissed || e.id in returned) return@mapNotNull null
        val remaining = if (kind == "hia") {
          val started = runCatching { Instant.parse(e.at).toEpochMilli() }.getOrDefault(nowMs())
          started + hiaMs - nowMs()
        } else {
          cumBefore(e.period) + e.clockMs + bloodMs - nowCum
        }
        TempSub(e.id, side, kind, e.int("off") ?: 0, e.int("on") ?: 0, remaining)
      }
    }

  /** Shirt numbers on the pitch: starters, adjusted by replacements and returns, minus anyone sent off or in the sin bin. null when there is no team sheet. */
  fun onField(side: Side): Set<Int>? = pitch(side)?.on
  /** Who can come on: not on the pitch, not sent off, not in the sin bin. */
  fun available(side: Side): Set<Int>? = pitch(side)?.let { it.all - it.on - it.out }

  private class Pitch(val on: Set<Int>, val out: Set<Int>, val all: Set<Int>)
  private fun pitch(side: Side): Pitch? {
    val team = current?.team(side) ?: return null
    // No team sheet: an unscheduled match assumes the usual numbering (1–15 or 1–7 start, the rest on the bench).
    val numbered = team.sheet.isEmpty() && current?.isQuick == true
    if (team.sheet.isEmpty() && !numbered) return null
    val sq = rules.squad
    val on = (if (numbered) (1..sq.starters).toList() else team.sheet.filter { it.starter }.map { it.shirt }).toMutableSet()
    val all = if (numbered) (1..sq.starters + sq.bench).toSet() else team.sheet.map { it.shirt }.toSet()
    val out = mutableSetOf<Int>()
    for (e in live) {
      if (e.team != side) continue
      if (e.type == "sub") { val off = e.int("off"); val into = e.int("on"); if (off != null && into != null) { on.remove(off); on.add(into) } }
      if (e.type == "card") { val c = e.str("colour"); val n = e.player; if ((c == "red" || c == "red20") && n != null) { on.remove(n); out.add(n) } }
    }
    for (b in bins) if (b.side == side && b.colour == "yellow" && b.remainingMs > 0) b.player?.let { on.remove(it); out.add(it) }
    return Pitch(on, out, all)
  }

  val pendingCount: Int get() { val s = state ?: return 0; if (s.quick) return if (s.submitState == "done") 0 else 1; return s.events.count { it.id !in s.sent && it.id !in s.rejected } }

  // Alerts: end of each half (3 buzzes), sin bin / HIA / blood time up (4 buzzes)
  fun tick() {
    val s = state
    if (current != null && s != null && s.period > 0 && !s.ended) {
      var dirty = false
      if (s.running && clockMs >= periodMs && s.alerted.add("p${s.period}")) { dirty = true; haptics.buzz(3) }
      for (b in bins) if (b.remainingMs <= 0 && s.alerted.add(b.id)) { dirty = true; haptics.buzz(4) }
      for (t in tempSubs) if (t.remainingMs <= 0 && s.alerted.add(t.id)) { dirty = true; haptics.buzz(4) }
      if (dirty) save()
    }
    changed()
  }

  /** True while a match is under way on this watch: keeps the watch awake and alerts running. */
  val matchInProgress: Boolean get() { val s = state ?: return false; return s.period > 0 && !s.ended }

  // Sync
  fun submit(notes: String) {
    val s = state ?: return
    s.notes = notes; s.submitState = "pending"; save()
    scope.launch { sync() }
  }

  suspend fun sync() {
    val t = token ?: return
    if (syncing) return
    syncing = true
    try {
      for (id in allSavedMatchIds()) {
        // Use the open match itself (the referee may tap while we upload), otherwise the saved copy.
        val m = state?.takeIf { it.fixtureId == id } ?: loadMatch(id) ?: continue
        if (m.quick) {
          // Unscheduled: nothing goes up until full time, then the whole match at once (safe to repeat).
          if (m.submitState != "pending") continue
          val f = m.quickFixture()
          fun team(t: TeamInfo) = JsonObject(mapOf("name" to JsonPrimitive(t.name), "colour" to JsonPrimitive(t.colour ?: "")))
          val body = JsonObject(mapOf(
            "clientId" to JsonPrimitive("q-$deviceId-${-id}"), "startedAt" to JsonPrimitive(f.kickoff), "notes" to JsonPrimitive(m.notes),
            "deviceId" to JsonPrimitive(deviceId), "home" to team(f.home), "away" to team(f.away),
            "events" to JsonArray(m.events.map { it.toJson() }),
          )).toString()
          try {
            http.send("POST", "api/quick-matches", body, t)
            m.submitState = "done"; m.sent.addAll(m.events.map { it.id })
          } catch (e: ApiError) {
            if (e.status == 401) { lastError = "Pair again to upload"; return }
            m.submitState = "rejected"; lastError = "Server refused the match (${e.code})"
          }
          storage.write("match-$id.json", m.toJson().toString())
          online = true
          continue
        }
        try {
          val pending = m.events.filter { it.id !in m.sent && it.id !in m.rejected }.take(200)
          if (pending.isNotEmpty()) {
            val body = JsonObject(mapOf("events" to JsonArray(pending.map { it.toJson() }))).toString()
            val r = json.parseToJsonElement(http.send("POST", "api/fixtures/$id/events", body, t)).jsonObject
            (r["accepted"] as? JsonArray)?.forEach { (it as? JsonPrimitive)?.content?.let(m.sent::add) }
            (r["rejected"] as? JsonArray)?.forEach { x ->
              val o = x as? JsonObject ?: return@forEach
              o.str("id")?.let(m.rejected::add)
              if (o.str("reason") == "other_device") m.lockedOut = true
            }
          }
          if (m.submitState == "pending" && m.events.all { it.id in m.sent || it.id in m.rejected }) {
            val body = JsonObject(mapOf("notes" to JsonPrimitive(m.notes), "expectedEvents" to JsonPrimitive(m.sent.size))).toString()
            http.send("POST", "api/fixtures/$id/submit", body, t)
            m.submitState = "done"
          }
          // The referee's steps and heart rate for the match. Distance is estimated from steps (about 0.8 m a step).
          if (m.ended && !m.fitnessSent && !m.lockedOut) {
            val from = m.kickedOffAt; val to = m.endedAt
            if (from != null && to != null && (m.steps > 0 || m.hrN > 0)) {
              val iso = { ms: Long -> java.time.Instant.ofEpochMilli(ms).toString() }
              val body = JsonObject(buildMap {
                put("start", JsonPrimitive(iso(from))); put("end", JsonPrimitive(iso(to))); put("source", JsonPrimitive("wear-sensors"))
                if (m.steps > 0) { put("steps", JsonPrimitive(m.steps)); put("distanceM", JsonPrimitive((m.steps * 0.8).toLong())); put("distanceEstimated", JsonPrimitive(true)) }
                if (m.hrN > 0) { put("hrMin", JsonPrimitive(m.hrMin)); put("hrMax", JsonPrimitive(m.hrMax)); put("hrAvg", JsonPrimitive(m.hrSum / m.hrN)) }
              }).toString()
              http.send("POST", "api/fixtures/$id/fitness", body, t)
            }
            m.fitnessSent = true
          }
          storage.write("match-$id.json", m.toJson().toString())
          online = true
        } catch (e: ApiError) {
          when (e.status) {
            401 -> { lastError = "Pair again to upload"; return }
            // The match was removed or reassigned on the server (e.g. a demo reset): forget the local copy.
            403, 404 -> { storage.delete("match-$id.json"); if (state?.fixtureId == id) close() }
            else -> return
          }
        }
      }
    } catch (e: Exception) {
      online = false
    } finally {
      syncing = false
      reloadQuickMatches()
      changed()
    }
  }
}

/** "10", "ten", "number seven", "twenty-three", and common mishearings ("for" = 4, "to" = 2, "ate" = 8). */
fun spokenShirtNumber(text: String): Int? {
  val lower = text.lowercase()
  Regex("[0-9]{1,2}").find(lower)?.let { return it.value.toInt() }
  val tokens = lower.split(Regex("[^a-z]+")).filter { it.isNotEmpty() }
  val units = mapOf("one" to 1, "two" to 2, "three" to 3, "four" to 4, "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "nine" to 9)
  val words = mapOf("ten" to 10, "eleven" to 11, "twelve" to 12, "thirteen" to 13, "fourteen" to 14, "fifteen" to 15,
    "sixteen" to 16, "seventeen" to 17, "eighteen" to 18, "nineteen" to 19)
  for ((i, t) in tokens.withIndex()) {
    if (t == "twenty") return 20 + (tokens.getOrNull(i + 1)?.let { units[it] } ?: 0)
    words[t]?.let { return it }
    units[t]?.let { return it }
  }
  // Only if nothing clearer was heard: dictation often swaps in words for numbers.
  val soundAlikes = mapOf("won" to 1, "to" to 2, "too" to 2, "tree" to 3, "for" to 4, "fore" to 4, "sex" to 6, "ate" to 8, "tin" to 10)
  for (t in tokens) soundAlikes[t]?.let { return it }
  return null
}

/** 83_400 -> "01:23" */
fun mmss(ms: Long): String {
  val t = (ms / 1000).coerceAtLeast(0)
  return "%02d:%02d".format(java.util.Locale.US, t / 60, t % 60)   // Western digits even on an Arabic watch
}
