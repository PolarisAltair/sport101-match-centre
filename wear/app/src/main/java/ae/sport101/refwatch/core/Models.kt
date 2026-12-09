package ae.sport101.refwatch.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

// Mirrors the server's JSON exactly (src/ruleset.ts and GET /api/fixtures),
// and the Apple Watch app's Models.swift. JSON is read and written by hand so
// this file has no build plugins and can be tested on any computer.

enum class Side(val key: String) {
  HOME("home"), AWAY("away");
  companion object { fun of(s: String?): Side? = entries.firstOrNull { it.key == s } }
}

data class Player(val shirt: Int, val name: String, val starter: Boolean)

data class TeamInfo(val name: String, val short: String?, val colour: String?, val sheet: List<Player>) {
  val label: String get() = short ?: name
  fun surname(n: Int?): String? = if (n == null) null else sheet.firstOrNull { it.shirt == n }?.name?.split(" ")?.lastOrNull()
}

data class CardRule(val label: String, val minutes: Int?, val replaceAfter: Boolean)
data class Squad(val starters: Int, val bench: Int)

data class Rules(
  val format: String?,              // "15s" or "7s"
  val periods: Int,
  val periodMinutes: Int,
  val conversionSeconds: Int,
  val penaltyKickSeconds: Int?,
  val hiaMinutes: Int?,             // HIA: real (continuous) time
  val bloodMinutes: Int?,           // blood: match time
  val scoring: Map<String, Int>,
  val cards: Map<String, CardRule>,
  val squad: Squad,
  val extraTimeMinutes: Int? = null, // each period of extra time in a drawn knockout match (7s: 5, 15s: 10)
) {
  companion object {
    /** World Rugby 15s defaults, used only if nothing has been downloaded yet. */
    val FALLBACK = Rules(
      format = "15s", periods = 2, periodMinutes = 40, conversionSeconds = 90, penaltyKickSeconds = 60, hiaMinutes = 12, bloodMinutes = 15,
      scoring = mapOf("try" to 5, "conversion" to 2, "penalty_goal" to 3, "drop_goal" to 3, "penalty_try" to 7),
      cards = mapOf("yellow" to CardRule("Yellow card", 10, false), "red" to CardRule("Red card", null, false)),
      squad = Squad(15, 8),
    )

    /** Laws for an unscheduled match (no competition to download them from). Same as the server's presets. */
    val FIFTEENS = FALLBACK.copy(extraTimeMinutes = 10, cards = mapOf(
      "yellow" to CardRule("Yellow card (sin bin)", 10, false), "red20" to CardRule("20-minute red card", 20, true), "red" to CardRule("Red card", null, false)))
    val SEVENS = FALLBACK.copy(format = "7s", periodMinutes = 7, extraTimeMinutes = 5, conversionSeconds = 30, penaltyKickSeconds = 30, squad = Squad(7, 5),
      cards = mapOf("yellow" to CardRule("Yellow card (sin bin)", 2, false), "red" to CardRule("Red card", null, false)))

    fun fromJson(o: JsonObject): Rules {
      val f = FALLBACK
      val squad = o.obj("squad")
      return Rules(
        format = o.str("format"),
        periods = o.int("periods") ?: f.periods,
        periodMinutes = o.int("periodMinutes") ?: f.periodMinutes,
        conversionSeconds = o.int("conversionSeconds") ?: f.conversionSeconds,
        penaltyKickSeconds = o.int("penaltyKickSeconds"),
        hiaMinutes = o.int("hiaMinutes"),
        bloodMinutes = o.int("bloodMinutes"),
        scoring = o.obj("scoring")?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.intOrNull?.let { k to it } }?.toMap() ?: f.scoring,
        cards = o.obj("cards")?.mapNotNull { (k, v) ->
          (v as? JsonObject)?.let { c -> k to CardRule(c.str("label") ?: k, c.int("minutes"), c.bool("replaceAfter") ?: false) }
        }?.toMap() ?: f.cards,
        squad = if (squad != null) Squad(squad.int("starters") ?: 15, squad.int("bench") ?: 8) else f.squad,
        extraTimeMinutes = o.int("extraTimeMinutes"),
      )
    }
  }
}

data class JerseyColour(val name: String, val hex: String) {
  companion object {
    val DEFAULTS = listOf(
      JerseyColour("Red", "#d32f2f"), JerseyColour("Maroon", "#7b1f2b"), JerseyColour("Orange", "#f57c00"),
      JerseyColour("Gold", "#f2b705"), JerseyColour("Yellow", "#ffe14d"), JerseyColour("Green", "#2e7d32"),
      JerseyColour("Light green", "#7cc576"), JerseyColour("Sky blue", "#5aa9ff"), JerseyColour("Blue", "#1e5bd6"),
      JerseyColour("Navy", "#1b2a4a"), JerseyColour("Purple", "#6a3fa0"), JerseyColour("Pink", "#e75a9b"),
      JerseyColour("Black", "#111111"), JerseyColour("Grey", "#8a8f93"), JerseyColour("White", "#f4f4f4"),
    )
    /** "Red" for "#d32f2f"; used to name the teams in an unscheduled match. */
    fun nameFor(hex: String): String? = DEFAULTS.firstOrNull { it.hex.equals(hex, ignoreCase = true) }?.name
  }
}

data class Fixture(
  val id: Int,
  val kickoff: String,
  val venue: String?,
  val status: String,
  val competition: String,
  val home: TeamInfo,
  val away: TeamInfo,
  val rules: Rules,                       // the competition's rules
  val presets: Map<String, Rules>?,       // "15s" and "7s", so the referee can switch
  val colours: List<JerseyColour>?,       // jersey colour palette
  val recorder: String?,                  // the one device recording this match, if any
  val knockout: Boolean? = null,          // extra time and golden try only in knockout matches (null: unscheduled, or an older server)
) {
  fun team(side: Side): TeamInfo = if (side == Side.HOME) home else away
  /** A match started on the watch with no fixture. Its id is minus the start time in seconds, so it never clashes with a server fixture. */
  val isQuick: Boolean get() = id < 0

  companion object {
    const val QUICK_HOME = "#d32f2f"
    const val QUICK_AWAY = "#1e5bd6"
    /** An unscheduled match: teams are named after their jersey colours, players are shirt numbers only. */
    fun quick(id: Int, homeColour: String = QUICK_HOME, awayColour: String = QUICK_AWAY): Fixture {
      fun team(hex: String, fallback: String) = TeamInfo(JerseyColour.nameFor(hex) ?: fallback, null, hex, emptyList())
      return Fixture(id, java.time.Instant.ofEpochSecond(-id.toLong()).toString(), null, "quick", "Unscheduled",
        team(homeColour, "Home"), team(awayColour, "Away"), Rules.FIFTEENS, mapOf("15s" to Rules.FIFTEENS, "7s" to Rules.SEVENS), null, null)
    }

    /** Why the last match that couldn't be read was skipped (shown on the match list), or null. */
    var lastSkipped: String? = null; private set

    /** One unreadable match never hides the others; the reason for a skipped one is kept in lastSkipped. */
    fun listFromJson(a: JsonArray): List<Fixture> {
      lastSkipped = null
      return a.mapNotNull { e -> (e as? JsonObject)?.let { o ->
        runCatching { fromJson(o) }.onFailure { x ->
          lastSkipped = "Match ${o["id"] ?: "?"} skipped: ${x.javaClass.simpleName} ${x.message ?: ""}".take(140)
        }.getOrNull()
      } }
    }

    fun fromJson(o: JsonObject): Fixture {
      fun team(t: JsonObject?): TeamInfo = TeamInfo(
        name = t?.str("name") ?: "?", short = t?.str("short"), colour = t?.str("colour"),
        sheet = (t?.get("sheet") as? JsonArray)?.mapNotNull { p ->
          (p as? JsonObject)?.let { Player(it.int("shirt") ?: 0, it.str("name") ?: "", it.bool("starter") ?: false) }
        } ?: emptyList(),
      )
      return Fixture(
        id = o.int("id") ?: 0,
        kickoff = o.str("kickoff") ?: "",
        venue = o.str("venue"),
        status = o.str("status") ?: "scheduled",
        competition = o.str("competition") ?: "",
        home = team(o.obj("home")),
        away = team(o.obj("away")),
        rules = o.obj("rules")?.let { Rules.fromJson(it) } ?: Rules.FALLBACK,
        presets = o.obj("presets")?.mapNotNull { (k, v) -> (v as? JsonObject)?.let { k to Rules.fromJson(it) } }?.toMap(),
        colours = (o["colours"] as? JsonArray)?.mapNotNull { c ->
          (c as? JsonObject)?.let { JerseyColour(it.str("name") ?: "", it.str("hex") ?: "#888888") }
        },
        recorder = o.str("recorder"),
        knockout = o.bool("knockout"),
      )
    }
  }
}

/** One thing that happened. `data` values are only strings or whole numbers. */
data class MatchEvent(
  val id: String,
  val fixtureId: Int,
  val seq: Int,
  val type: String,   // setup, period_start, period_end, clock_pause, clock_resume, score, conversion_missed, penalty_missed, card, sub, void, match_end
  val team: Side?,
  val player: Int?,
  val data: Map<String, Any>,
  val period: Int,
  val clockMs: Long,
  val at: String,
  val deviceId: String,
) {
  fun str(key: String): String? = data[key] as? String
  fun int(key: String): Int? = data[key] as? Int

  fun toJson(): JsonObject = JsonObject(mapOf(
    "id" to JsonPrimitive(id), "fixtureId" to JsonPrimitive(fixtureId), "seq" to JsonPrimitive(seq),
    "type" to JsonPrimitive(type),
    "team" to (team?.let { JsonPrimitive(it.key) } ?: JsonNull),
    "player" to (player?.let { JsonPrimitive(it) } ?: JsonNull),
    "data" to JsonObject(data.mapValues { (_, v) -> if (v is Int) JsonPrimitive(v) else JsonPrimitive(v.toString()) }),
    "period" to JsonPrimitive(period), "clockMs" to JsonPrimitive(clockMs),
    "at" to JsonPrimitive(at), "deviceId" to JsonPrimitive(deviceId),
  ))

  companion object {
    fun fromJson(o: JsonObject) = MatchEvent(
      id = o.str("id") ?: "", fixtureId = o.int("fixtureId") ?: 0, seq = o.int("seq") ?: 0, type = o.str("type") ?: "",
      team = Side.of(o.str("team")), player = o.int("player"),
      data = o.obj("data")?.mapNotNull { (k, v) ->
        val p = v as? JsonPrimitive ?: return@mapNotNull null
        if (p.isString) k to p.content else p.intOrNull?.let { k to it }
      }?.toMap() ?: emptyMap(),
      period = o.int("period") ?: 1, clockMs = o.long("clockMs") ?: 0L, at = o.str("at") ?: "", deviceId = o.str("deviceId") ?: "",
    )
  }
}

/** What the referee chose before kick-off. */
data class MatchSetup(
  val format: String,
  val periodMinutes: Int,
  val homeColour: String,
  val awayColour: String,
  val yellowMinutes: Int? = null,   // null = the standard for the laws in use
  val red20Minutes: Int? = null,
) {
  fun toJson() = JsonObject(buildMap {
    put("format", JsonPrimitive(format)); put("periodMinutes", JsonPrimitive(periodMinutes))
    put("homeColour", JsonPrimitive(homeColour)); put("awayColour", JsonPrimitive(awayColour))
    yellowMinutes?.let { put("yellowMinutes", JsonPrimitive(it)) }
    red20Minutes?.let { put("red20Minutes", JsonPrimitive(it)) }
  })

  companion object {
    fun fromJson(o: JsonObject) = MatchSetup(
      o.str("format") ?: "15s", o.int("periodMinutes") ?: 40, o.str("homeColour") ?: "#5aa9ff", o.str("awayColour") ?: "#ffb35a",
      o.int("yellowMinutes"), o.int("red20Minutes"),
    )
  }
}

/** Everything about one match that lives on the watch. Saved after every tap. */
class MatchState(val fixtureId: Int) {
  val events = mutableListOf<MatchEvent>()
  var seq = 0
  var period = 0
  var running = false
  var accMs = 0L
  var since: Long? = null              // epoch ms when the clock last started
  val periodLens = mutableListOf<Long>()
  var ended = false
  val sent = mutableSetOf<String>()
  val rejected = mutableSetOf<String>()
  val alerted = mutableSetOf<String>()
  val dismissed = mutableSetOf<String>()
  var notes = ""
  var submitState: String? = null      // null, "pending", "done"
  var setup: MatchSetup? = null
  var lockedOut = false                // the server refused this watch: another device records this match
  // The referee's fitness during the match (steps and heart rate from the watch's sensors), sent after full time.
  var kickedOffAt: Long? = null; var endedAt: Long? = null
  var stepsBase: Long? = null; var steps: Long = 0
  var hrMin: Int? = null; var hrMax: Int? = null; var hrSum: Long = 0; var hrN: Int = 0
  var fitnessSent = false
  /** An unscheduled match (negative id): its teams and laws come from the setup, not the server. */
  val quick: Boolean get() = fixtureId < 0
  /** The made-up fixture for an unscheduled match, named after the chosen jersey colours. */
  fun quickFixture(): Fixture = Fixture.quick(fixtureId, setup?.homeColour ?: Fixture.QUICK_HOME, setup?.awayColour ?: Fixture.QUICK_AWAY)

  fun toJson(): JsonObject = JsonObject(buildMap {
    put("fixtureId", JsonPrimitive(fixtureId))
    put("events", JsonArray(events.map { it.toJson() }))
    put("seq", JsonPrimitive(seq)); put("period", JsonPrimitive(period)); put("running", JsonPrimitive(running))
    put("accMs", JsonPrimitive(accMs)); put("since", since?.let { JsonPrimitive(it) } ?: JsonNull)
    put("periodLens", JsonArray(periodLens.map { JsonPrimitive(it) }))
    put("ended", JsonPrimitive(ended))
    put("sent", strings(sent)); put("rejected", strings(rejected)); put("alerted", strings(alerted)); put("dismissed", strings(dismissed))
    put("notes", JsonPrimitive(notes))
    put("submitState", submitState?.let { JsonPrimitive(it) } ?: JsonNull)
    put("setup", setup?.toJson() ?: JsonNull)
    put("lockedOut", JsonPrimitive(lockedOut))
    put("kickedOffAt", kickedOffAt?.let { JsonPrimitive(it) } ?: JsonNull); put("endedAt", endedAt?.let { JsonPrimitive(it) } ?: JsonNull)
    put("stepsBase", stepsBase?.let { JsonPrimitive(it) } ?: JsonNull); put("steps", JsonPrimitive(steps))
    put("hrMin", hrMin?.let { JsonPrimitive(it) } ?: JsonNull); put("hrMax", hrMax?.let { JsonPrimitive(it) } ?: JsonNull)
    put("hrSum", JsonPrimitive(hrSum)); put("hrN", JsonPrimitive(hrN)); put("fitnessSent", JsonPrimitive(fitnessSent))
  })

  companion object {
    private fun strings(s: Set<String>) = JsonArray(s.map { JsonPrimitive(it) })
    private fun JsonObject.stringSet(k: String) = (this[k] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()

    fun fromJson(o: JsonObject): MatchState = MatchState(o.int("fixtureId") ?: 0).apply {
      (o["events"] as? JsonArray)?.forEach { e -> (e as? JsonObject)?.let { events.add(MatchEvent.fromJson(it)) } }
      seq = o.int("seq") ?: events.size
      period = o.int("period") ?: 0
      running = o.bool("running") ?: false
      accMs = o.long("accMs") ?: 0L
      since = o.long("since")
      (o["periodLens"] as? JsonArray)?.forEach { (it as? JsonPrimitive)?.longOrNull?.let(periodLens::add) }
      ended = o.bool("ended") ?: false
      sent.addAll(o.stringSet("sent")); rejected.addAll(o.stringSet("rejected"))
      alerted.addAll(o.stringSet("alerted")); dismissed.addAll(o.stringSet("dismissed"))
      notes = o.str("notes") ?: ""
      submitState = o.str("submitState")
      setup = o.obj("setup")?.let { MatchSetup.fromJson(it) }
      lockedOut = o.bool("lockedOut") ?: false
      kickedOffAt = o.long("kickedOffAt"); endedAt = o.long("endedAt")
      stepsBase = o.long("stepsBase"); steps = o.long("steps") ?: 0L
      hrMin = o.int("hrMin"); hrMax = o.int("hrMax"); hrSum = o.long("hrSum") ?: 0L; hrN = o.int("hrN") ?: 0
      fitnessSent = o.bool("fitnessSent") ?: false
    }
  }
}

// Small helpers for reading JSON objects safely.
internal fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonObject.int(k: String): Int? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
internal fun JsonObject.long(k: String): Long? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull
internal fun JsonObject.bool(k: String): Boolean? = (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal fun JsonObject.obj(k: String): JsonObject? = this[k] as? JsonObject
internal fun JsonElement?.asObject(): JsonObject? = this as? JsonObject
