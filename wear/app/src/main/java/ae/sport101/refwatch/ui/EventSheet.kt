package ae.sport101.refwatch.ui

import ae.sport101.refwatch.core.MatchStore
import ae.sport101.refwatch.core.Side
import ae.sport101.refwatch.core.TeamInfo
import ae.sport101.refwatch.core.mmss
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.material.Text
import kotlinx.coroutines.delay

/** What a shirt number is being picked for. */
sealed class Pick {
  data class Score(val kind: String) : Pick()
  data class Card(val colour: String) : Pick()
  data class SubOff(val kind: String) : Pick()
  data class SubOn(val kind: String, val off: Int) : Pick()

  val title: String
    get() = when (this) {
      is Score -> kind.replace("_", " ").replaceFirstChar { it.uppercase() } + " by"
      is Card -> colour.replace("red20", "20-min red").replaceFirstChar { it.uppercase() } + " card to"
      is SubOff -> "Player coming off"
      is SubOn -> "#$off off · who comes on?"
    }
}

/** The steps inside the event panel for one team. */
sealed class Step {
  data object Menu : Step()
  data class PickNumber(val pick: Pick) : Step()
  data class Kick(val kind: String) : Step()                  // "conversion" or "penalty_goal": shot clock, then made / missed
  data class Kicker(val kind: String, val made: Boolean) : Step()
  data object SubKind : Step()                                // tactical, injury, HIA, blood
  data object PenaltyTry : Step()
  data class ConfirmTimeOn(val next: Step) : Step()           // points need the clock running
}

/** Everything that can happen for one team, step by step. */
@Composable
fun EventSheet(store: MatchStore, side: Side, close: () -> Unit) {
  watch(store)
  var step by remember { mutableStateOf<Step>(Step.Menu) }
  val team = store.current?.team(side) ?: return
  val squad = store.rules.squad
  val maxShirt = squad.starters + squad.bench

  BackHandler { if (step == Step.Menu) close() else step = Step.Menu }

  fun proceed(next: Step) { step = next }
  /** Points can only be recorded with the clock running: ask first if time is off. */
  fun go(next: Step) { step = if (store.timeOff) Step.ConfirmTimeOn(next) else next }

  /** Scorers, kickers and players coming off must be on the pitch; players coming on must not be. Cards can go to anyone. */
  fun allowed(p: Pick): Set<Int>? = when (p) {
    is Pick.Score, is Pick.SubOff -> store.onField(side)
    is Pick.SubOn -> store.available(side)
    is Pick.Card -> null
  }

  fun chose(p: Pick, n: Int?) {
    when (p) {
      is Pick.Score -> { store.score(p.kind, side, n); if (p.kind == "try") step = Step.Kick("conversion") else close() }
      is Pick.Card -> { store.card(p.colour, side, n); close() }
      is Pick.SubOff -> if (n != null) step = Step.PickNumber(Pick.SubOn(p.kind, n)) else close()
      is Pick.SubOn -> { if (n != null) store.sub(side, p.off, n, p.kind); close() }
    }
  }

  when (val s = step) {
    Step.Menu -> EventMenu(store, side, team,
      onTry = { go(Step.PickNumber(Pick.Score("try"))) },
      onPen = { go(Step.Kick("penalty_goal")) },
      onDrop = { go(Step.PickNumber(Pick.Score("drop_goal"))) },
      onCard = { colour -> step = Step.PickNumber(Pick.Card(colour)) },
      onSub = { step = Step.SubKind },
      onPenaltyTry = { go(Step.PenaltyTry) },
      onCancel = close)
    is Step.PickNumber -> NumberPicker(store, team, maxShirt, squad.starters, s.pick.title, allowed(s.pick)) { n -> chose(s.pick, n) }
    is Step.Kick -> KickTimer(store, if (s.kind == "conversion") "Conversion" else "Penalty kick",
      if (s.kind == "conversion") store.rules.conversionSeconds else (store.rules.penaltyKickSeconds ?: 60)) { made -> step = Step.Kicker(s.kind, made) }
    is Step.Kicker -> NumberPicker(store, team, maxShirt, squad.starters, if (s.made) "Kicked by" else "Missed by", store.onField(side)) { n ->
      if (s.made) store.score(s.kind, side, n) else store.kickMissed(s.kind, side, n)
      close()
    }
    Step.SubKind -> WearList {
      item { Label("Replacement", color = Color.White, size = 15.sp, weight = FontWeight.Bold) }
      item { Btn("Tactical", Modifier.fillMaxWidth()) { step = Step.PickNumber(Pick.SubOff("tactical")) } }
      item { Btn("Injury", Modifier.fillMaxWidth()) { step = Step.PickNumber(Pick.SubOff("injury")) } }
      item { Btn("HIA · ${store.rules.hiaMinutes ?: 12} min", Modifier.fillMaxWidth(), bg = C.Blue) { step = Step.PickNumber(Pick.SubOff("hia")) } }
      item { Btn("Blood · ${store.rules.bloodMinutes ?: 15} min", Modifier.fillMaxWidth(), bg = C.Red) { step = Step.PickNumber(Pick.SubOff("blood")) } }
      item { Btn("Cancel", Modifier.fillMaxWidth(), height = 34.dp, size = 12.sp, onClick = close) }
    }
    Step.PenaltyTry -> Confirm("${team.label}: penalty try?", "Award 7 points", C.Green,
      onYes = { store.score("penalty_try", side, null); close() }, onNo = close)
    is Step.ConfirmTimeOn -> Column(
      Modifier.fillMaxSize().padding(22.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
    ) {
      Text("Time is off", color = C.Orange, fontSize = 18.sp, fontWeight = FontWeight.Bold)
      Label("Points need the clock running.")
      Spacer(Modifier.height(8.dp))
      Btn("Time on & record", Modifier.fillMaxWidth(), bg = C.Green) { store.toggleClock(); proceed(s.next) }
      Spacer(Modifier.height(4.dp))
      Btn("Cancel", Modifier.fillMaxWidth(), height = 34.dp, size = 12.sp, onClick = close)
    }
  }
}

@Composable
private fun EventMenu(
  store: MatchStore, side: Side, team: TeamInfo,
  onTry: () -> Unit, onPen: () -> Unit, onDrop: () -> Unit, onCard: (String) -> Unit,
  onSub: () -> Unit, onPenaltyTry: () -> Unit, onCancel: () -> Unit,
) {
  watch(store)
  val canScore = !store.betweenPeriods
  WearList {
    item { Label(team.label, color = Color.White, size = 15.sp, weight = FontWeight.Bold) }
    item { Btn("Try", Modifier.fillMaxWidth(), bg = store.colour(side), fg = store.ink(side), enabled = canScore, height = 52.dp, size = 22.sp, onClick = onTry) }
    item {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Btn("Pen", Modifier.weight(1f), enabled = canScore, onClick = onPen)
        Btn("Drop", Modifier.weight(1f), enabled = canScore, onClick = onDrop)
      }
    }
    item {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Btn("Yellow", Modifier.weight(1f), bg = C.Yellow, fg = Color.Black) { onCard("yellow") }
        Btn("Red", Modifier.weight(1f), bg = C.Red) { onCard("red") }
      }
    }
    if (store.rules.cards["red20"] != null) item { Btn("Red 20 min", Modifier.fillMaxWidth(), bg = C.Red) { onCard("red20") } }
    item { Btn("Sub", Modifier.fillMaxWidth(), onClick = onSub) }
    item { Btn("Penalty try", Modifier.fillMaxWidth(), enabled = canScore, height = 36.dp, size = 13.sp, onClick = onPenaltyTry) }
    item { Btn("Cancel", Modifier.fillMaxWidth(), height = 34.dp, size = 12.sp, onClick = onCancel) }
  }
}

/** Shirt numbers, with a big "Say number" button on top for referees who'd rather speak than find a small button. */
@Composable
fun NumberPicker(store: MatchStore, team: TeamInfo, maxShirt: Int, starters: Int, title: String, enabled: Set<Int>?, done: (Int?) -> Unit) {
  watch(store)
  var problem by remember { mutableStateOf<String?>(null) }
  fun canPick(n: Int) = enabled?.contains(n) ?: true
  val listen = rememberSpeech(
    onHeard = { heard ->
      val n = firstShirtNumber(heard)
      when {
        n == null || n !in 1..maxShirt -> problem = "Didn't catch a number: \"${heard.first()}\""
        !canPick(n) -> problem = "#$n isn't on the pitch"
        else -> { store.tap(); done(n) }
      }
    },
    onUnavailable = { problem = "Voice input isn't available on this watch" },
  )
  WearList {
    item { Btn("🎤 Say number", Modifier.fillMaxWidth(), bg = C.Blue, height = 54.dp, size = 20.sp) { problem = null; listen("Say the shirt number") } }
    problem?.let { p -> item { Label(p, color = C.Orange, size = 14.sp, weight = FontWeight.Bold) } }
    item { Label(title) }
    items((1..maxShirt).toList().chunked(4)) { row ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        for (n in row) {
          val ok = canPick(n)
          Column(
            Modifier.weight(1f).height(42.dp).clip(RoundedCornerShape(10.dp))
              .background(if (n > starters) Color(0xFF1E2023) else C.Panel)
              .clickable(enabled = ok) { done(n) },
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
          ) {
            Text(n.toString(), fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Color.White.copy(alpha = if (ok) 1f else 0.2f))
            Text(team.surname(n) ?: "", fontSize = 8.sp, maxLines = 1, color = C.Quiet.copy(alpha = if (ok) 1f else 0.2f))
          }
        }
        repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
      }
    }
    item { Btn("Not sure", Modifier.fillMaxWidth(), height = 34.dp, size = 12.sp) { done(null) } }
  }
}

/** Shot clock for a kick at goal; buzzes when time is up. */
@Composable
fun KickTimer(store: MatchStore, title: String, seconds: Int, result: (Boolean) -> Unit) {
  watch(store)
  val end = remember { System.currentTimeMillis() + seconds * 1000L }
  var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
  LaunchedEffect(Unit) {
    var warned = false
    while (true) {
      delay(250)
      now = System.currentTimeMillis()
      if (!warned && now >= end) { warned = true; store.kickClockExpired() }
    }
  }
  val left = end - now
  Column(Modifier.fillMaxSize().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
    Label(title, color = Color.White, size = 14.sp)
    Text(if (left > 0) mmss(left + 999) else "00:00", fontSize = 38.sp, fontWeight = FontWeight.Black, color = if (left <= 0) C.Red else Color.White)
    Spacer(Modifier.height(6.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      Btn("Made", Modifier.weight(1f), bg = C.Green, height = 50.dp, size = 18.sp) { result(true) }
      Btn("Miss", Modifier.weight(1f), bg = C.Red, height = 50.dp, size = 18.sp) { result(false) }
    }
  }
}
