package ae.sport101.refwatch

import ae.sport101.refwatch.core.Haptics
import ae.sport101.refwatch.core.MatchStore
import ae.sport101.refwatch.core.Storage
import ae.sport101.refwatch.core.UrlHttp
import android.app.Application
import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import java.io.File
import kotlinx.coroutines.MainScope

/** Holds the one MatchStore shared by the screens and the match service. */
class RefApp : Application() {
  lateinit var store: MatchStore
    private set

  override fun onCreate() {
    super.onCreate()
    val storage = FileStorage(filesDir)
    store = MatchStore(storage, UrlHttp { storage.read("server") ?: UrlHttp.DEFAULT_BASE_URL }, WatchHaptics(this), MainScope())
    store.start()
  }
}

val Context.store: MatchStore get() = (applicationContext as RefApp).store

/** Small files in the app's private folder. Written to a temporary file first so a flat battery never leaves half a match. */
class FileStorage(private val dir: File) : Storage {
  override fun read(name: String): String? = File(dir, name).takeIf { it.exists() }?.readText()
  override fun write(name: String, text: String) {
    val tmp = File(dir, "$name.tmp")
    tmp.writeText(text)
    if (!tmp.renameTo(File(dir, name))) { File(dir, name).writeText(text); tmp.delete() }
  }
  override fun delete(name: String) { File(dir, name).delete() }
  override fun list(): List<String> = dir.list()?.toList() ?: emptyList()
}

/** Vibrations: taps for buttons, long buzzes for end of half and sin bins. */
class WatchHaptics(context: Context) : Haptics {
  private val vibrator: Vibrator? =
    if (Build.VERSION.SDK_INT >= 31) context.getSystemService(VibratorManager::class.java)?.defaultVibrator
    else context.getSystemService(Vibrator::class.java)

  private fun play(effect: VibrationEffect) { runCatching { vibrator?.vibrate(effect) } }

  override fun click() = play(VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK))
  override fun start() = play(VibrationEffect.createOneShot(120, VibrationEffect.DEFAULT_AMPLITUDE))
  override fun stop() = play(VibrationEffect.createWaveform(longArrayOf(0, 80, 120, 80), -1))
  override fun undo() = play(VibrationEffect.createPredefined(VibrationEffect.EFFECT_DOUBLE_CLICK))
  override fun buzz(times: Int) {
    val pattern = LongArray(times * 2) { i -> if (i % 2 == 0) (if (i == 0) 0L else 250L) else 450L }
    play(VibrationEffect.createWaveform(pattern, -1))
  }
}
