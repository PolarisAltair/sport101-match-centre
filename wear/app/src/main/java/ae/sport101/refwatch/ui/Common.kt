package ae.sport101.refwatch.ui

import ae.sport101.refwatch.core.MatchStore
import ae.sport101.refwatch.core.Side
import ae.sport101.refwatch.core.spokenShirtNumber
import android.content.ActivityNotFoundException
import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Text

// Colours used across the app.
object C {
  val Bg = Color.Black
  val Quiet = Color(0xFFA0A4A8)
  val Panel = Color(0xFF2A2D31)
  val Green = Color(0xFF2E9D4A)
  val Orange = Color(0xFFF2994A)
  val Red = Color(0xFFD64545)
  val Yellow = Color(0xFFF2C94C)
  val Blue = Color(0xFF2F80ED)
}

/** Redraws the calling screen whenever the match changes or the clock ticks. */
@Composable
fun watch(store: MatchStore): Long = store.revision.collectAsState().value

/** "#d32f2f" -> Color */
fun hexColour(hex: String?): Color =
  runCatching { Color(android.graphics.Color.parseColor(hex ?: "#888888")) }.getOrDefault(Color(0xFF888888))

/** Text colour that reads on top of a jersey colour. */
fun inkOn(hex: String?): Color {
  val c = hexColour(hex)
  val lum = 0.299f * c.red + 0.587f * c.green + 0.114f * c.blue
  return if (lum > 0.6f) Color.Black else Color.White
}

fun MatchStore.colour(side: Side): Color = hexColour(colourHex(side))
fun MatchStore.ink(side: Side): Color = inkOn(colourHex(side))

/** A big, plain button: easy to hit with a thumb and readable at arm's length. */
@Composable
fun Btn(
  text: String,
  modifier: Modifier = Modifier,
  bg: Color = C.Panel,
  fg: Color = Color.White,
  enabled: Boolean = true,
  height: Dp = 44.dp,
  size: TextUnit = 16.sp,
  onClick: () -> Unit,
) {
  val shape = RoundedCornerShape(50)
  Box(
    modifier
      .height(height)
      .clip(shape)
      .background(if (enabled) bg else bg.copy(alpha = 0.25f))
      .border(1.dp, Color.White.copy(alpha = 0.25f), shape)
      .clickable(enabled = enabled, onClick = onClick)
      .padding(horizontal = 10.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(text, color = if (enabled) fg else fg.copy(alpha = 0.4f), fontSize = size, fontWeight = FontWeight.Bold,
      maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
  }
}

@Composable
fun Label(text: String, color: Color = C.Quiet, size: TextUnit = 12.sp, weight: FontWeight = FontWeight.Normal, modifier: Modifier = Modifier) {
  Text(text, color = color, fontSize = size, fontWeight = weight, textAlign = TextAlign.Center, modifier = modifier)
}

/** A scrolling list that follows the round screen; the crown scrolls it. */
@Composable
fun WearList(content: ScalingLazyListScope.() -> Unit) {
  ScalingLazyColumn(
    modifier = Modifier.fillMaxSize().background(C.Bg),
    state = rememberScalingLazyListState(),
    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 24.dp),
    content = content,
  )
}

/**
 * Opens the watch's speech input and hands back what was heard.
 * Returns a function that starts listening.
 */
@Composable
fun rememberSpeech(onHeard: (List<String>) -> Unit, onUnavailable: () -> Unit): (String) -> Unit {
  val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val heard = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS) ?: arrayListOf()
    if (heard.isNotEmpty()) onHeard(heard)
  }
  return { prompt ->
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
      .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      .putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
    try { launcher.launch(intent) } catch (e: ActivityNotFoundException) { onUnavailable() }
  }
}

/** The first thing heard that is a shirt number. */
fun firstShirtNumber(heard: List<String>): Int? = heard.firstNotNullOfOrNull { spokenShirtNumber(it) }
