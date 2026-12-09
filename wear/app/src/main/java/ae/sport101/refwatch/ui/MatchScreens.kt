package ae.sport101.refwatch.ui

import ae.sport101.refwatch.core.MatchEvent
import ae.sport101.refwatch.core.MatchStore
import ae.sport101.refwatch.core.Side
import ae.sport101.refwatch.core.mmss
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.material.Text
import kotlinx.coroutines.launch

/** Full-screen panels shown over the match pages. */
sealed class Overlay {
  data object Setup : Overlay()
  data object ConfirmFullTime : Overlay()
  data class Event(val side: Side) : Overlay()
  data class Temp(val sub: MatchStore.TempSub) : Overlay()
}

/** Swipe up and down between three pages: clock, the two team buttons, and the match log. */
@Composable
fun MatchScreen(store: MatchStore) {
  watch(store)
  val pager = rememberPagerState(pageCount = { 3 })
  val scope = rememberCoroutineScope()
  // A new unscheduled match opens on Setup: laws, half length and the two jersey colours.
  var overlay by remember { mutableStateOf<Overlay?>(if (store.isQuick && store.state?.period == 0 && store.state?.setup == null) Overlay.Setup else null) }

  // The watch's back button closes a panel or returns to the clock; it never leaves a match by accident.
  BackHandler {
    when {
      overlay != null -> overlay = null
      pager.currentPage != 0 -> { scope.launch { pager.animateScrollToPage(0) } }
      else -> Unit
    }
  }

  Box(Modifier.fillMaxSize().background(C.Bg)) {
    VerticalPager(state = pager, modifier = Modifier.fillMaxSize()) { page ->
      when (page) {
        0 -> ClockPage(store, showEvents = { scope.launch { pager.animateScrollToPage(1) } },
          showLog = { scope.launch { pager.animateScrollToPage(2) } }, open = { overlay = it })
        1 -> TeamsPage(store, showLog = { scope.launch { pager.animateScrollToPage(2) } }, open = { overlay = it })
        else -> LogPage(store, showClock = { scope.launch { pager.animateScrollToPage(0) } })
      }
    }
    when (val o = overlay) {
      null -> Unit
      Overlay.Setup -> Panel { SetupPanel(store) { overlay = null } }
      Overlay.ConfirmFullTime -> Panel {
        Confirm("Full time?", "Full time", C.Red, onYes = { store.endMatch(); overlay = null }, onNo = { overlay = null })
      }
      is Overlay.Event -> Panel { EventSheet(store, o.side) { overlay = null } }
      is Overlay.Temp -> Panel {
        TempSubPanel(store, o.sub) { overlay = null }
      }
    }
    store.goldenPrompt?.let { side ->
      Panel {
        Confirm("Golden try: ${store.current?.team(side)?.label ?: "Score"} scored first in extra time. Full time?", "Full time", C.Red,
          onYes = { store.clearGolden(); store.endMatch(); overlay = null }, onNo = { store.clearGolden() })
      }
    }
  }
}

@Composable
fun Panel(content: @Composable () -> Unit) {
  // Swallows taps so nothing underneath is pressed by accident.
  Box(Modifier.fillMaxSize().background(C.Bg).clickable(enabled = true, onClick = {})) { content() }
}

@Composable
fun Confirm(question: String, yes: String, colour: Color, onYes: () -> Unit, onNo: () -> Unit) {
  Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
    Text(question, fontSize = 18.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(10.dp))
    Btn(yes, Modifier.fillMaxWidth(), bg = colour, onClick = onYes)
    Spacer(Modifier.height(6.dp))
    Btn("Cancel", Modifier.fillMaxWidth(), height = 36.dp, size = 13.sp, onClick = onNo)
  }
}

// MARK: Clock page

@Composable
fun ClockPage(store: MatchStore, showEvents: () -> Unit, showLog: () -> Unit, open: (Overlay) -> Unit) {
  watch(store)
  val period = store.state?.period ?: 0
  Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 22.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
  ) {
    if (store.recordedElsewhere && period > 0) Label("Another device records this match", color = C.Orange, size = 11.sp, weight = FontWeight.Bold)
    ScoreLine(store)
    ClockText(store, 44.sp)
    for (b in store.bins.take(3)) BinRow(store, b)
    for (t in store.tempSubs.take(3)) TempSubRow(store, t) { open(Overlay.Temp(t)) }
    ClockControls(store, open)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
      val n = store.pendingCount
      if (store.isQuick) Label(if (n > 0) "On watch" else "Uploaded", color = if (n > 0) C.Quiet else C.Green, size = 10.sp)
      else Label(if (n > 0) "$n to upload" else "Uploaded", color = if (n > 0) C.Orange else C.Green, size = 10.sp)
      if (period > 0) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Btn("Log", height = 28.dp, size = 12.sp, onClick = showLog)
        Btn("Events ›", height = 28.dp, size = 12.sp, onClick = showEvents)
      }
    }
  }
}

@Composable
fun ScoreLine(store: MatchStore) {
  watch(store)
  val period = store.state?.period ?: 0
  val label = when {
    period == 0 -> "${store.setup.format} · ${store.setup.periodMinutes}'"
    store.timeOff -> "TIME OFF"
    store.betweenPeriods -> "HT"
    else -> store.periodTag(period)
  }
  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
    ScoreChip(store, Side.HOME)
    Label(label, color = if (store.timeOff) C.Orange else C.Quiet, size = 11.sp, weight = FontWeight.Bold)
    ScoreChip(store, Side.AWAY)
  }
}

@Composable
fun ScoreChip(store: MatchStore, side: Side) {
  watch(store)
  val shape = RoundedCornerShape(8.dp)
  Box(
    Modifier.clip(shape).background(store.colour(side)).border(1.dp, Color.White.copy(alpha = 0.3f), shape).padding(horizontal = 8.dp, vertical = 1.dp),
  ) {
    Text(store.points(side).toString(), color = store.ink(side), fontSize = 18.sp, fontWeight = FontWeight.Bold)
  }
}

/** Count up (time played) or down (time left, then +added time). Tap to switch. */
@Composable
fun ClockText(store: MatchStore, size: TextUnit) {
  watch(store)
  val elapsed = store.clockMs
  val halfMs = store.periodMs
  val text = if (!store.countDown) mmss(elapsed) else {
    val left = halfMs - elapsed
    if (left >= 0) mmss(left + 999) else "+" + mmss(-left)
  }
  val colour = when {
    store.state == null -> C.Quiet
    elapsed >= halfMs -> C.Orange
    store.state?.running == true -> Color.White
    else -> C.Quiet
  }
  Text(text, fontSize = size, fontWeight = FontWeight.Black, color = colour,
    modifier = Modifier.clickable { store.countDown = !store.countDown })
}

@Composable
fun BinRow(store: MatchStore, bin: MatchStore.Bin) {
  watch(store)
  val team = store.current?.team(bin.side)?.label ?: ""
  val bg = if (bin.colour == "yellow") C.Yellow.copy(alpha = 0.3f) else C.Red.copy(alpha = 0.35f)
  Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(bg).padding(horizontal = 8.dp, vertical = 3.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text("$team #${bin.player ?: "?"}", fontSize = 12.sp)
    if (bin.remainingMs > 0) Text(mmss(bin.remainingMs), fontSize = 13.sp, fontWeight = FontWeight.Bold)
    else Btn("Back on", height = 26.dp, size = 11.sp, bg = C.Green) { store.dismiss(bin.id) }
  }
}

/** An HIA (real time) or blood (match time) replacement. Tap it when the player comes back, or to make it permanent. */
@Composable
fun TempSubRow(store: MatchStore, sub: MatchStore.TempSub, onClick: () -> Unit) {
  watch(store)
  val bg = if (sub.kind == "hia") C.Blue.copy(alpha = 0.35f) else C.Red.copy(alpha = if (sub.remainingMs <= 0) 0.6f else 0.3f)
  Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(bg).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 3.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text(tempLabel(store, sub), fontSize = 12.sp)
    Text(if (sub.remainingMs > 0) mmss(sub.remainingMs) else "Time up", fontSize = 13.sp, fontWeight = FontWeight.Bold)
  }
}

private fun tempLabel(store: MatchStore, sub: MatchStore.TempSub): String =
  (store.current?.team(sub.side)?.label ?: "") + " " + (if (sub.kind == "hia") "HIA" else "Blood") + " #" + sub.off

@Composable
fun TempSubPanel(store: MatchStore, sub: MatchStore.TempSub, close: () -> Unit) {
  watch(store)
  Column(Modifier.fillMaxSize().padding(22.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
    Text(tempLabel(store, sub), fontSize = 15.sp, fontWeight = FontWeight.Bold)
    Label("#${sub.on} replaced #${sub.off}")
    Spacer(Modifier.height(8.dp))
    Btn("#${sub.off} back on", Modifier.fillMaxWidth(), bg = C.Green) { store.returnPlayer(sub); close() }
    Spacer(Modifier.height(4.dp))
    Btn("Stays off", Modifier.fillMaxWidth(), height = 38.dp, size = 14.sp) { store.dismiss(sub.id); close() }
    Spacer(Modifier.height(4.dp))
    Btn("Cancel", Modifier.fillMaxWidth(), height = 32.dp, size = 12.sp, onClick = close)
  }
}

@Composable
fun ClockControls(store: MatchStore, open: (Overlay) -> Unit) {
  watch(store)
  val period = store.state?.period ?: 0
  val running = store.state?.running == true
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
    when {
      store.recordedElsewhere && period == 0 ->
        Label("Being recorded on another device. Nothing here would count.", color = C.Orange, size = 11.sp, modifier = Modifier.fillMaxWidth())
      period == 0 -> {
        Btn("Setup", Modifier.weight(1f)) { open(Overlay.Setup) }
        Btn("Kick-off", Modifier.weight(1.4f), bg = C.Green) { store.startPeriod() }
      }
      store.betweenPeriods -> {
        if (store.nextPeriodAllowed) Btn(store.periodTag(period + 1), Modifier.weight(1f), bg = C.Green) { store.startPeriod() }
        Btn("FT", Modifier.weight(1f), bg = C.Red) { open(Overlay.ConfirmFullTime) }
      }
      else -> {
        // Time off stops the match clock (injury, TMO, anything); Time on restarts it.
        Btn(if (running) "Time off" else "Time on", Modifier.weight(1.4f), bg = if (running) C.Orange else C.Green, fg = if (running) Color.Black else Color.White) { store.toggleClock() }
        Btn("End", Modifier.weight(1f)) { store.endPeriod() }
      }
    }
  }
}

// MARK: Teams page: two big buttons in the teams' jersey colours

@Composable
fun TeamsPage(store: MatchStore, showLog: () -> Unit, open: (Overlay) -> Unit) {
  watch(store)
  if ((store.state?.period ?: 0) == 0) {
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) { Label("Kick off first, then record events here.", size = 14.sp) }
    return
  }
  Column(
    Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 16.dp),
    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      if (store.timeOff) Label("TIME OFF", color = C.Orange, size = 11.sp, weight = FontWeight.Bold)
      ClockText(store, 24.sp)
    }
    TeamButton(store, Side.HOME, Modifier.weight(1f)) { open(Overlay.Event(Side.HOME)) }
    TeamButton(store, Side.AWAY, Modifier.weight(1f)) { open(Overlay.Event(Side.AWAY)) }
    Btn("Log · Undo", height = 26.dp, size = 11.sp, onClick = showLog)
  }
}

@Composable
fun TeamButton(store: MatchStore, side: Side, modifier: Modifier, onClick: () -> Unit) {
  watch(store)
  val shape = RoundedCornerShape(18.dp)
  Column(
    modifier.fillMaxWidth().clip(shape).background(store.colour(side)).border(1.dp, Color.White.copy(alpha = 0.3f), shape).clickable(onClick = onClick),
    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
  ) {
    Text(store.current?.team(side)?.label ?: "", color = store.ink(side), fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 1)
    Text(store.points(side).toString(), color = store.ink(side), fontSize = 22.sp, fontWeight = FontWeight.Black)
  }
}

// MARK: Match log

@Composable
fun LogPage(store: MatchStore, showClock: () -> Unit) {
  watch(store)
  val hidden = setOf("clock_pause", "clock_resume", "setup")
  val shown = store.live.filter { it.type !in hidden }.reversed()
  WearList {
    item { Btn("‹ Clock", Modifier.fillMaxWidth(), height = 34.dp, size = 13.sp, onClick = showClock) }
    item { Btn("Undo last", Modifier.fillMaxWidth(), bg = C.Orange, fg = Color.Black) { store.undoLast() } }
    if (shown.isEmpty()) item { Label("Nothing recorded yet") }
    items(shown) { e -> LogRow(store, e) }
    item { Btn("Back to matches", Modifier.fillMaxWidth(), height = 34.dp, size = 12.sp) { store.close() } }
  }
}

@Composable
fun LogRow(store: MatchStore, e: MatchEvent) {
  watch(store)
  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
    Box(Modifier.size(8.dp).clip(CircleShape).background(e.team?.let { store.colour(it) } ?: Color.Transparent))
    Text(minuteOf(store, e), fontSize = 11.sp, color = C.Quiet, modifier = Modifier.width(26.dp))
    Text(describe(e), fontSize = 13.sp)
  }
}

private fun minuteOf(store: MatchStore, e: MatchEvent): String = store.minuteOf(e.period, e.clockMs)

private fun pretty(s: String?): String = (s ?: "").replace("_", " ").replaceFirstChar { it.uppercase() }

fun describe(e: MatchEvent): String {
  val who = e.player?.let { " #$it" } ?: ""
  return when (e.type) {
    "score" -> pretty(e.str("kind")) + who
    "card" -> pretty(e.str("colour")) + " card" + who
    "sub" -> {
      val on = e.int("on") ?: 0
      val off = e.int("off") ?: 0
      when (val kind = e.str("kind") ?: "tactical") {
        "return" -> "#$on back, #$off off"
        else -> (when (kind) { "hia" -> "HIA "; "blood" -> "Blood "; "injury" -> "Injury "; else -> "" }) + "Sub #$on on, #$off off"
      }
    }
    "conversion_missed" -> "Conversion missed$who"
    "penalty_missed" -> "Penalty missed$who"
    "period_start" -> "Period ${e.period} start"
    "period_end" -> "Period ${e.period} end"
    "match_end" -> "Full time"
    else -> e.type
  }
}

// MARK: Setup, before kick-off: laws, half length, card times, clock, jersey colours

@Composable
fun SetupPanel(store: MatchStore, done: () -> Unit) {
  watch(store)
  var openSide by remember { mutableStateOf<Side?>(null) }
  val r = store.rules
  WearList {
    item { Label("Laws") }
    item {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (fmt in listOf("15s", "7s")) {
          Btn(fmt, Modifier.weight(1f), bg = if (store.setup.format == fmt) C.Green else C.Panel) { store.setFormat(fmt) }
        }
      }
    }
    item { Stepper("Half length", "${store.setup.periodMinutes} min", { store.changeHalf(-1) }, { store.changeHalf(1) }) }
    item {
      Label("${r.squad.starters}+${r.squad.bench} players · conversion ${r.conversionSeconds}s · penalty ${r.penaltyKickSeconds ?: 60}s", size = 10.sp)
    }
    item { Stepper("Sin bin (yellow)", "${r.cards["yellow"]?.minutes ?: 0} min", { store.changeCardMinutes("yellow", -1) }, { store.changeCardMinutes("yellow", 1) }) }
    if (r.cards["red20"] != null) item {
      Stepper("20-min red", "${r.cards["red20"]?.minutes ?: 0} min", { store.changeCardMinutes("red20", -1) }, { store.changeCardMinutes("red20", 1) })
    }
    item {
      Btn("Clock: " + if (store.countDown) "count down" else "count up", Modifier.fillMaxWidth(), height = 38.dp, size = 13.sp) { store.countDown = !store.countDown }
    }
    item { Label(if (store.countDown) "Shows time left, then +added time" else "Shows time played", size = 10.sp) }
    item { Label("Jersey colours") }
    for (side in listOf(Side.HOME, Side.AWAY)) {
      item { ColourRow(store, side, open = openSide == side) { openSide = if (openSide == side) null else side } }
      if (openSide == side) {
        items(store.palette.chunked(4)) { row ->
          Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            for (c in row) {
              val selected = c.hex.equals(store.colourHex(side), ignoreCase = true)
              Box(
                Modifier.size(32.dp).clip(CircleShape).background(hexColour(c.hex))
                  .border(if (selected) 3.dp else 1.dp, Color.White.copy(alpha = if (selected) 1f else 0.35f), CircleShape)
                  .clickable { store.setColour(side, c.hex); openSide = null },
              )
            }
          }
        }
      }
    }
    item { Btn("Done", Modifier.fillMaxWidth(), bg = C.Green, onClick = done) }
  }
}

@Composable
private fun Stepper(title: String, value: String, minus: () -> Unit, plus: () -> Unit) {
  Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
    Label(title)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Btn("−", Modifier.width(44.dp), onClick = minus)
      Text(value, fontSize = 16.sp, fontWeight = FontWeight.Bold, modifier = Modifier.width(64.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
      Btn("+", Modifier.width(44.dp), onClick = plus)
    }
  }
}

@Composable
private fun ColourRow(store: MatchStore, side: Side, open: Boolean, onClick: () -> Unit) {
  watch(store)
  Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(C.Panel).clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Box(Modifier.size(20.dp).clip(CircleShape).background(store.colour(side)).border(1.dp, Color.White.copy(alpha = 0.5f), CircleShape))
    Text(store.current?.team(side)?.label ?: "", fontSize = 14.sp, modifier = Modifier.weight(1f), maxLines = 1)
    Label(if (open) "Close" else "Change", size = 11.sp)
  }
}
