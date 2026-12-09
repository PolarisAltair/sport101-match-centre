package ae.sport101.refwatch.ui

import ae.sport101.refwatch.MatchService
import ae.sport101.refwatch.core.Fixture
import ae.sport101.refwatch.core.MatchState
import ae.sport101.refwatch.core.MatchStore
import ae.sport101.refwatch.core.Side
import ae.sport101.refwatch.core.UrlHttp
import androidx.compose.foundation.background
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.launch

/** Picks the screen: pair, match list, the match, or full time. */
@Composable
fun RefRoot(store: MatchStore) {
  MaterialTheme {
    watch(store)
    val context = LocalContext.current
    // Keep the match running with the screen off from kick-off to full time.
    val inProgress = store.matchInProgress
    LaunchedEffect(inProgress) { if (inProgress) MatchService.start(context) }

    val state = store.state
    when {
      store.current != null && state?.ended == true -> FullTimeScreen(store)
      store.current != null -> MatchScreen(store)
      !store.isPaired -> PairScreen(store)
      else -> FixtureListScreen(store)
    }
  }
}

// Pairing: the referee taps "Pair watch" in the phone app and types the 6-digit code here.
@Composable
fun PairScreen(store: MatchStore) {
  watch(store)
  var code by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  val scope = rememberCoroutineScope()
  val keys = listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf("⌫", "0", "OK"))
  WearList {
    item {
      Text(if (code.isEmpty()) "Pair code" else code, fontSize = 20.sp, fontWeight = FontWeight.Bold,
        color = if (code.isEmpty()) C.Quiet else Color.White)
    }
    store.lastError?.let { e -> item { Label(e, color = C.Red, size = 11.sp) } }
    items(keys) { row ->
      Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (k in row) {
          val enabled = !busy && (k != "OK" || code.length == 6)
          Btn(k, Modifier.weight(1f), bg = if (k == "OK") C.Green else C.Panel, enabled = enabled, height = 36.dp, size = 15.sp) {
            when {
              k == "⌫" -> code = code.dropLast(1)
              k == "OK" -> { busy = true; scope.launch { store.pair(code); busy = false; code = "" } }
              code.length < 6 -> code += k
            }
          }
        }
      }
    }
    item { Label("In the phone app: Menu → Pair watch", size = 10.sp) }
    // A referee can run a match without pairing; it uploads once the watch is paired.
    item { Btn("+ New match", Modifier.fillMaxWidth(), bg = C.Green) { store.newQuickMatch() } }
    quickRows(store)
    // Testing only: switch between the live site and the Mac's demo server (seen from the emulator).
    item {
      val live = store.server == UrlHttp.DEFAULT_BASE_URL
      Label(if (live) "Server: app.sport101.ae" else "Server: Mac (testing)", color = if (live) C.Quiet else C.Orange, size = 10.sp,
        modifier = Modifier.clickable { store.server = if (live) UrlHttp.EMULATOR_HOST_URL else UrlHttp.DEFAULT_BASE_URL })
    }
  }
}

@Composable
fun FixtureListScreen(store: MatchStore) {
  watch(store)
  val scope = rememberCoroutineScope()
  var confirmUnpair by remember { mutableStateOf(false) }
  LaunchedEffect(Unit) { store.refresh() }
  WearList {
    item { Label("Matches" + (store.officialName?.let { " · $it" } ?: ""), color = Color.White, size = 14.sp, weight = FontWeight.Bold) }
    item { Btn("+ New match", Modifier.fillMaxWidth(), bg = C.Green) { store.newQuickMatch() } }
    if (store.fixtures.isEmpty()) item { Label("No matches assigned") }
    if (!store.online) item { Label("Offline: showing saved matches", color = C.Orange, size = 11.sp) }
    store.lastError?.let { e -> item { Label(e, color = C.Orange, size = 10.sp) } }
    item { Label("Server: " + store.server.removePrefix("https://").removePrefix("http://").trimEnd('/'), size = 9.sp) }
    items(store.fixtures) { f -> FixtureRow(f) { store.open(f) } }
    quickRows(store)
    item { Btn("Refresh", Modifier.fillMaxWidth()) { scope.launch { store.refresh() } } }
    item {
      if (!confirmUnpair) Label("Unpair this watch", size = 11.sp, modifier = Modifier.padding(top = 10.dp).clickable { confirmUnpair = true })
      else Btn("Unpair: yes", Modifier.fillMaxWidth(), bg = C.Red, height = 36.dp, size = 13.sp) { store.unpair() }
    }
  }
}

/** Unscheduled matches on this watch. Long-press deletes one that hasn't started or has uploaded. */
private fun androidx.wear.compose.foundation.lazy.ScalingLazyListScope.quickRows(store: MatchStore) {
  if (store.quickMatches.isEmpty()) return
  item { Label("Unscheduled", size = 11.sp, modifier = Modifier.padding(top = 8.dp)) }
  items(store.quickMatches) { m -> QuickRow(store, m) }
  item { Label("Kept on this watch for ${MatchStore.QUICK_KEEP_DAYS} days", size = 9.sp) }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun QuickRow(store: MatchStore, m: MatchState) {
  val f = m.quickFixture()
  val canDelete = m.period == 0 || m.submitState == "done"
  var confirm by remember { mutableStateOf(false) }
  val status = when (m.submitState) {
    "done" -> "uploaded"; "pending" -> "to upload"; "rejected" -> "not accepted"
    else -> if (m.ended) "full time" else if (m.period > 0) "in progress" else "not started"
  }
  if (confirm) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      Btn("Delete", Modifier.weight(1f), bg = C.Red, height = 36.dp, size = 13.sp) { store.deleteQuick(m) }
      Btn("Keep", Modifier.weight(1f), height = 36.dp, size = 13.sp) { confirm = false }
    }
    return
  }
  Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(C.Panel)
      .combinedClickable(onClick = { store.openQuick(m) }, onLongClick = { if (canDelete) confirm = true })
      .padding(horizontal = 12.dp, vertical = 8.dp),
  ) {
    Text("${f.home.label} v ${f.away.label}", fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 2)
    Text(f.kickoff.take(16).replace("T", " ") + " UTC · " + status, fontSize = 11.sp, color = if (m.submitState == "done") C.Green else C.Quiet)
  }
}

@Composable
private fun FixtureRow(f: Fixture, onClick: () -> Unit) {
  Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(C.Panel).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 8.dp),
  ) {
    Text("${f.home.label} v ${f.away.label}", fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 2)
    Text(f.kickoff.take(16).replace("T", " ") + " UTC · " + (f.rules.format ?: "15s"), fontSize = 11.sp, color = C.Quiet)
  }
}

@Composable
fun FullTimeScreen(store: MatchStore) {
  watch(store)
  val f = store.current ?: return
  val state = store.state ?: return
  var notes by remember { mutableStateOf(state.notes) }
  var problem by remember { mutableStateOf<String?>(null) }
  val listen = rememberSpeech(
    onHeard = { heard -> notes = (notes + " " + heard.first()).trim(); problem = null },
    onUnavailable = { problem = "Voice input isn't available on this watch" },
  )
  WearList {
    item { Label("Full time") }
    item { Text("${store.points(Side.HOME)} – ${store.points(Side.AWAY)}", fontSize = 30.sp, fontWeight = FontWeight.Bold) }
    item { Label("${f.home.label} v ${f.away.label}", color = Color.White) }
    if (store.isQuick) when (state.submitState) {
      "done" -> item { Label("✓ Uploaded to your referee app", color = C.Green, size = 14.sp, weight = FontWeight.Bold) }
      "pending" -> item { Label(if (store.isPaired) "Uploads when online" else "Saved on this watch. Pair it to upload.", color = C.Orange) }
      "rejected" -> item { Label("The server didn't accept this match. It stays on the watch.", color = C.Orange) }
      else -> {
        item { Label(if (notes.isBlank()) "No notes" else notes, color = if (notes.isBlank()) C.Quiet else Color.White) }
        problem?.let { p -> item { Label(p, color = C.Orange) } }
        item { Btn("🎤 Dictate notes", Modifier.fillMaxWidth(), bg = C.Blue) { listen("Notes for this match") } }
        item { Btn("Save result", Modifier.fillMaxWidth(), bg = C.Green) { store.submit(notes) } }
      }
    } else when (state.submitState) {
      "done" -> item { Label("✓ Report submitted", color = C.Green, size = 15.sp, weight = FontWeight.Bold) }
      "pending" -> item { Label("Will submit when online (${store.pendingCount} to upload)", color = C.Orange) }
      else -> {
        item { Label(if (notes.isBlank()) "No notes" else notes, color = if (notes.isBlank()) C.Quiet else Color.White) }
        problem?.let { p -> item { Label(p, color = C.Orange) } }
        item { Btn("🎤 Dictate notes", Modifier.fillMaxWidth(), bg = C.Blue) { listen("Notes for the match report") } }
        if (notes.isNotBlank()) item { Btn("Clear notes", Modifier.fillMaxWidth(), height = 34.dp, size = 13.sp) { notes = "" } }
        item { Btn("Submit report", Modifier.fillMaxWidth(), bg = C.Green) { store.submit(notes) } }
      }
    }
    if (store.isQuick) item { Label("Kept on this watch for ${MatchStore.QUICK_KEEP_DAYS} days", size = 9.sp) }
    item { Btn("Back to matches", Modifier.fillMaxWidth(), height = 36.dp, size = 13.sp) { store.close() } }
  }
}
