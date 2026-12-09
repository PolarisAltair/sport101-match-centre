// Runs the watch's match logic through a whole match without Android.
// Used to check the Wear OS app's core before it is built in Android Studio.
import ae.sport101.refwatch.core.*
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*

var now = 1_793_000_000_000L
var failures = 0
fun check(what: String, ok: Boolean) { if (!ok) { failures++; println("FAIL  $what") } else println("ok    $what") }

class MemStorage : Storage {
  val files = mutableMapOf<String, String>()
  override fun read(name: String) = files[name]
  override fun write(name: String, text: String) { files[name] = text }
  override fun delete(name: String) { files.remove(name) }
  override fun list() = files.keys.toList()
}
class CountHaptics : Haptics {
  var buzzes = mutableListOf<Int>()
  override fun click() {}; override fun start() {}; override fun stop() {}; override fun undo() {}
  override fun buzz(times: Int) { buzzes.add(times) }
}

fun sheet(): String = (1..12).joinToString(",") { """{"shirt":$it,"name":"Player Number$it","starter":${it <= 7}}""" }
val RULES15 = """{"format":"15s","periods":2,"periodMinutes":40,"conversionSeconds":90,"penaltyKickSeconds":60,"hiaMinutes":12,"bloodMinutes":15,
  "scoring":{"try":5,"conversion":2,"penalty_goal":3,"drop_goal":3,"penalty_try":7},
  "cards":{"yellow":{"label":"Yellow card","minutes":10,"replaceAfter":false},"red20":{"label":"20-minute red card","minutes":20,"replaceAfter":true},"red":{"label":"Red card","minutes":null,"replaceAfter":false}},
  "squad":{"starters":15,"bench":8},"league":{"win":4}}"""
val RULES7 = """{"format":"7s","periods":2,"periodMinutes":7,"conversionSeconds":30,"penaltyKickSeconds":30,"hiaMinutes":12,"bloodMinutes":15,
  "scoring":{"try":5,"conversion":2,"penalty_goal":3,"drop_goal":3,"penalty_try":7},
  "cards":{"yellow":{"label":"Yellow card","minutes":2,"replaceAfter":false},"red":{"label":"Red card","minutes":null,"replaceAfter":false}},
  "squad":{"starters":7,"bench":5}}"""
fun fixtures(recorder: String?) = """[{"id":42,"kickoff":"2026-11-02T15:00:00.000Z","venue":"Sevens","status":"scheduled","competition":"UAE 2026/27",
  "home":{"name":"Marina Falcons 1st XV","short":"MFAL","colour":"#5aa9ff","sheet":[${sheet()}]},
  "away":{"name":"Saadiyat Sharks 1st XV","short":null,"colour":null,"sheet":[${sheet()}]},
  "rules":$RULES15,"presets":{"15s":$RULES15,"7s":$RULES7},"colours":[{"name":"Red","hex":"#d32f2f"}],
  "recorder":${recorder?.let { "\"$it\"" } ?: "null"},"eventsOnServer":0}]"""

class FakeServer : Http {
  val received = mutableListOf<JsonObject>()
  var lockOut = false
  var submitted: JsonObject? = null
  var recorder: String? = null
  val quick = mutableListOf<JsonObject>()
  override suspend fun send(method: String, path: String, body: String?, token: String?): String {
    if (path == "api/pair/claim") {
      return if (body!!.contains("123456")) """{"token":"tok","official":{"id":1,"name":"Sara Al Hashimi"}}""" else throw ApiError(400, "bad_code")
    }
    if (token != "tok") throw ApiError(401, "unauthorised")
    if (path == "api/fixtures") return fixtures(recorder)
    if (path == "api/fixtures/42/events") {
      val evs = Json.parseToJsonElement(body!!).jsonObject["events"]!!.jsonArray.map { it.jsonObject }
      received.addAll(evs)
      val ids = evs.map { it["id"]!!.jsonPrimitive.content }
      return if (lockOut) """{"accepted":[],"rejected":[${ids.joinToString(",") { """{"id":"$it","reason":"other_device"}""" }}],"status":"live"}"""
      else """{"accepted":[${ids.joinToString(",") { "\"$it\"" }}],"rejected":[],"status":"live"}"""
    }
    if (path == "api/quick-matches") { quick.add(Json.parseToJsonElement(body!!).jsonObject); return """{"ok":true,"id":${quick.size}}""" }
    if (path == "api/fixtures/42/submit") { submitted = Json.parseToJsonElement(body!!).jsonObject; return """{"ok":true}""" }
    throw ApiError(404, "not_found")
  }
}

fun main(args: Array<String>) = runBlocking {
  val storage = MemStorage(); val server = FakeServer(); val haptics = CountHaptics()
  val scope = CoroutineScope(Dispatchers.Unconfined)
  var s = MatchStore(storage, server, haptics, scope) { now }
  check("starts unpaired", !s.isPaired)
  check("wrong code refused", !s.pair("999999") && s.lastError == "Code not recognised")
  check("pairs with code", s.pair("123456") && s.isPaired && s.officialName == "Sara Al Hashimi")
  check("fixtures downloaded", s.fixtures.size == 1 && s.fixtures[0].home.label == "MFAL" && s.fixtures[0].away.label == "Saadiyat Sharks 1st XV")
  val f = s.fixtures[0]
  check("rules parsed (red20 present, red has no minutes)", f.rules.cards["red20"]?.minutes == 20 && f.rules.cards["red"]?.minutes == null)
  s.open(f)
  check("default setup from fixture", s.setup.format == "15s" && s.setup.periodMinutes == 40 && s.colourHex(Side.HOME) == "#5aa9ff" && s.colourHex(Side.AWAY) == "#ffb35a")
  s.setFormat("7s")
  check("7s laws: 7 min halves, 2 min sin bin, no red20", s.rules.periodMinutes == 7 && s.rules.cards["yellow"]?.minutes == 2 && s.rules.cards["red20"] == null)
  s.changeHalf(3); s.changeCardMinutes("yellow", 1)
  check("custom half and sin bin", s.rules.periodMinutes == 10 && s.rules.cards["yellow"]?.minutes == 3)
  s.setColour(Side.AWAY, "#111111")
  check("palette from server", s.palette.size == 1)

  s.startPeriod()
  check("setup + period_start recorded and uploaded", s.state!!.events.map { it.type } == listOf("setup", "period_start") && s.pendingCount == 0)
  check("setup event carries choices", server.received[0]["data"]!!.jsonObject.let { it["format"]!!.jsonPrimitive.content == "7s" && it["periodMinutes"]!!.jsonPrimitive.int == 10 && it["yellowMinutes"]!!.jsonPrimitive.int == 3 && it["awayColour"]!!.jsonPrimitive.content == "#111111" })
  check("on field = starters 1-7", s.onField(Side.HOME) == (1..7).toSet() && s.available(Side.HOME) == (8..12).toSet())

  now += 60_000
  check("clock 1:00", s.clockMs == 60_000L && mmss(s.clockMs) == "01:00")
  s.score("try", Side.HOME, 5); s.score("conversion", Side.HOME, 10)
  s.kickMissed("penalty_goal", Side.AWAY, 9)
  check("points 7-0", s.points(Side.HOME) == 7 && s.points(Side.AWAY) == 0)
  s.card("yellow", Side.AWAY, 3)
  check("sin-binned #3 off the pitch", 3 !in s.onField(Side.AWAY)!! && 3 !in s.available(Side.AWAY)!!)
  s.toggleClock()
  check("time off", s.timeOff && !s.betweenPeriods)
  now += 420_000
  check("clock stopped while time off", s.clockMs == 60_000L)
  s.toggleClock()
  now += 180_000
  check("sin bin over after 3 min of match time", s.bins.single().remainingMs <= 0)
  s.tick()
  check("buzzed 4 for sin bin", haptics.buzzes == listOf(4))
  s.dismiss(s.bins.single().id)
  check("#3 back", 3 in s.onField(Side.AWAY)!!)

  s.sub(Side.HOME, off = 2, on = 9, kind = "hia")
  check("HIA open 12 min real time", s.tempSubs.single().let { it.kind == "hia" && it.remainingMs == 12 * 60_000L })
  check("#9 on, #2 off", 9 in s.onField(Side.HOME)!! && 2 !in s.onField(Side.HOME)!!)
  s.toggleClock(); now += 6 * 60_000
  check("HIA counts real time even with time off", s.tempSubs.single().remainingMs == 6 * 60_000L)
  s.toggleClock()
  s.returnPlayer(s.tempSubs.single())
  check("player back on, HIA closed", s.tempSubs.isEmpty() && 2 in s.onField(Side.HOME)!! && 9 !in s.onField(Side.HOME)!!)
  s.sub(Side.AWAY, off = 4, on = 10, kind = "blood")
  check("blood counts match time", s.tempSubs.single().remainingMs == 15 * 60_000L)

  s.score("drop_goal", Side.AWAY, 10)
  check("away 3", s.points(Side.AWAY) == 3)
  s.undoLast()
  check("undo voids the drop goal", s.points(Side.AWAY) == 0)

  now += 420_000
  check("past 10 minutes", s.clockMs >= 600_000)
  s.tick()
  check("buzzed 3 at end of half", haptics.buzzes.contains(3))
  s.endPeriod()
  check("half time", s.betweenPeriods && !s.timeOff)

  // Survives the app being closed and reopened
  val saved = storage.read("match-42.json")!!
  s = MatchStore(storage, server, haptics, scope) { now }
  s.open(s.fixtures[0])
  check("state restored after restart", s.state!!.period == 1 && s.points(Side.HOME) == 7 && s.setup.format == "7s" && s.betweenPeriods)
  check("round trip identical", MatchState.fromJson(Json.parseToJsonElement(saved).jsonObject).toJson().toString() == saved)

  s.startPeriod(); now += 30_000
  check("period 2, no second setup event", s.state!!.period == 2 && s.state!!.events.count { it.type == "setup" } == 1)
  s.endPeriod(); s.endMatch()
  s.submit("Good game")
  check("submitted with notes", s.state!!.submitState == "done" && server.submitted?.get("notes")?.jsonPrimitive?.content == "Good game")
  check("every event uploaded once", server.received.size == s.state!!.events.size && server.received.map { it["id"] }.toSet().size == server.received.size)

  // One recorder per match
  storage.delete("match-42.json")
  server.recorder = "someone-else"; s.refresh(); s.open(s.fixtures[0])
  check("recorded elsewhere detected from fixture", s.recordedElsewhere)
  server.recorder = null; server.lockOut = true; s.refresh(); s.open(s.fixtures[0])
  s.startPeriod()
  check("server refusal locks this watch out", s.state!!.lockedOut && s.recordedElsewhere)

  // Unscheduled match: no fixture, works before pairing, uploads whole once paired, deleted after 30 days.
  run {
    val qs = MemStorage(); val qserver = FakeServer()
    val q = MatchStore(qs, qserver, CountHaptics(), scope) { now }
    q.newQuickMatch()
    check("unscheduled: opens without pairing", !q.isPaired && q.isQuick && q.current!!.home.name == "Red" && q.current!!.away.name == "Blue")
    q.setColour(Side.AWAY, "#2e7d32")
    check("unscheduled: team named after its colour", q.current!!.away.name == "Green")
    q.setFormat("7s")
    check("unscheduled: 7s laws available", q.rules.periodMinutes == 7 && q.rules.cards["yellow"]?.minutes == 2 && q.rules.squad.starters == 7)
    check("unscheduled: 1–7 start, 8–12 on the bench", q.onField(Side.HOME) == (1..7).toSet() && q.available(Side.HOME) == (8..12).toSet())
    q.startPeriod(); now += 60_000
    q.score("try", Side.HOME, 4); q.score("conversion", Side.HOME, 4); q.card("yellow", Side.AWAY, 6)
    q.score("penalty_goal", Side.AWAY, 9); q.undoLast(); q.score("try", Side.AWAY, 2)
    check("unscheduled: sin-binned #6 is off the field", 6 !in q.onField(Side.AWAY)!!)
    q.sub(Side.HOME, 3, 9, "tactical")
    check("extra time: 5 minutes in 7s", q.extraMinutes == 5 && q.periodMinutesOf(3) == 5 && q.periodMinutesOf(2) == 7)
    check("extra time: minutes continue the count", q.minuteOf(3, 0) == "15'" && q.minuteOf(4, 4 * 60_000L) == "24'" && q.periodTag(3) == "ET1")
    check("unscheduled: sub tracked (#9 on, #3 off)", 9 in q.onField(Side.HOME)!! && 3 !in q.onField(Side.HOME)!! && 3 in q.available(Side.HOME)!!)
    now += 6 * 60_000; q.endPeriod(); q.startPeriod(); now += 7 * 60_000; q.endPeriod(); q.endMatch()
    check("unscheduled: score 7-5", q.points(Side.HOME) == 7 && q.points(Side.AWAY) == 5)
    check("no golden prompt in normal time", q.goldenPrompt == null)
    check("unscheduled: nothing uploaded during the match", qserver.received.isEmpty() && qserver.quick.isEmpty())
    q.submit("Friendly")
    check("unscheduled: waits for pairing", q.state!!.submitState == "pending" && qserver.quick.isEmpty())
    q.close()
    check("unscheduled: listed on the watch", q.quickMatches.size == 1 && q.quickMatches[0].ended)
    q.pair("123456"); q.sync()
    val up = qserver.quick.firstOrNull()
    check("unscheduled: uploaded whole after pairing", up != null && up["events"]!!.jsonArray.size == q.quickMatches[0].events.size)
    check("unscheduled: sent with colour names and notes", up?.get("away")?.jsonObject?.get("name")?.jsonPrimitive?.content == "Green" && up["notes"]?.jsonPrimitive?.content == "Friendly")
    check("unscheduled: marked uploaded", q.quickMatches[0].submitState == "done")
    q.sync()
    check("unscheduled: not sent twice", qserver.quick.size == 1)
    if (args.size > 1) File(args[1]).writeText(up.toString())
    // A second match started later, then the clock moves 31 days past the first.
    now += 20L * 86_400_000; q.newQuickMatch(); q.close()
    now += 11L * 86_400_000
    val later = MatchStore(qs, qserver, CountHaptics(), scope) { now }
    check("unscheduled: deleted after 30 days, newer one kept", later.quickMatches.size == 1 && later.quickMatches[0].period == 0)
  }

  // Extra time: 5-minute periods, buzz at 5:00, a score offers full time (golden try).
  run {
    val es = MemStorage(); val hx = CountHaptics()
    val e = MatchStore(es, FakeServer(), hx, scope) { now }
    e.newQuickMatch(); e.setFormat("7s")
    e.startPeriod(); now += 7 * 60_000; e.endPeriod(); e.startPeriod(); now += 7 * 60_000; e.endPeriod()
    e.startPeriod()
    check("extra time: period 3 lasts 5 minutes", e.state!!.period == 3 && e.periodMs == 5 * 60_000L)
    val before = hx.buzzes.size
    now += 5 * 60_000 + 1000; e.tick()
    check("extra time: buzz at 5:00, not 7:00", hx.buzzes.size > before)
    e.score("try", Side.AWAY, 4)
    check("extra time: no prompt before the conversion", e.goldenPrompt == null)
    e.kickMissed("conversion", Side.AWAY, 10)
    check("extra time: after the conversion, full time is offered", e.goldenPrompt == Side.AWAY)
    e.clearGolden(); e.score("try", Side.HOME, 4); e.score("conversion", Side.HOME, 10)
    check("extra time: a made conversion offers it too", e.goldenPrompt == Side.HOME)
    e.clearGolden(); e.score("penalty_try", Side.AWAY, null)
    check("extra time: a penalty try offers it at once", e.goldenPrompt == Side.AWAY)
    e.clearGolden()
    check("extra time: play on clears the prompt", e.goldenPrompt == null)
  }

  // Spoken numbers
  val spoken = mapOf("10" to 10, "number ten" to 10, "twenty-three" to 23, "twenty" to 20, "Seven." to 7, "for" to 4, "number 5" to 5, "hello" to null)
  for ((said, n) in spoken) check("heard \"$said\" = $n", spokenShirtNumber(said) == n)

  // Hand the events to the server's own validator (run by the caller).
  if (args.isNotEmpty()) File(args[0]).writeText(JsonArray(server.received).toString())
  println(if (failures == 0) "ALL PASSED" else "$failures FAILED")
  if (failures > 0) kotlin.system.exitProcess(1)
}
