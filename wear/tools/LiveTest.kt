// Plays a short match against a running Match Centre server, exactly as the watch would.
//   LiveTestKt <server url> <pair code>
import ae.sport101.refwatch.core.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking

fun main(args: Array<String>) = runBlocking {
  val storage = object : Storage {
    val files = mutableMapOf<String, String>()
    override fun read(name: String) = files[name]
    override fun write(name: String, text: String) { files[name] = text }
    override fun delete(name: String) { files.remove(name) }
    override fun list() = files.keys.toList()
  }
  val quiet = object : Haptics { override fun click() {}; override fun start() {}; override fun stop() {}; override fun undo() {}; override fun buzz(times: Int) {} }
  val s = MatchStore(storage, UrlHttp(args[0]), quiet, this)  // one thread, like the watch's main thread
  println("bad code refused: " + (!s.pair("000000")) + " (" + s.lastError + ")")
  println("paired: " + s.pair(args[1]) + " as " + s.officialName)
  println("fixtures: " + s.fixtures.joinToString { "${it.id} ${it.home.label} v ${it.away.label} ${it.rules.format} sheet=${it.home.sheet.size} recorder=${it.recorder}" })
  val f = s.fixtures.first { it.rules.format == "15s" && it.status != "submitted" }
  s.open(f)
  s.startPeriod()
  s.score("try", Side.HOME, s.onField(Side.HOME)!!.first())
  s.kickMissed("conversion", Side.HOME, 10)
  s.card("yellow", Side.AWAY, 6)
  s.sub(Side.AWAY, off = 2, on = 16, kind = "blood")
  s.score("penalty_goal", Side.AWAY, 10)
  s.endPeriod(); s.endMatch(); s.submit("Played by the Wear OS test")
  repeat(10) { if (s.pendingCount > 0 || s.state?.submitState != "done") { kotlinx.coroutines.delay(500); s.sync() } }
  println("online=${s.online} error=${s.lastError}")
  println("fixture=${f.id} pending=${s.pendingCount} submit=${s.state?.submitState} score=${s.points(Side.HOME)}-${s.points(Side.AWAY)} lockedOut=${s.state?.lockedOut}")
}
