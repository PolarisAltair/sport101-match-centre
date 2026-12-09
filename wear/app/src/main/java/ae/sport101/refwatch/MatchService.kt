package ae.sport101.refwatch

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.Manifest
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.wear.ongoing.OngoingActivity
import androidx.wear.ongoing.Status
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Runs while a match is under way (kick-off to full time). It keeps the watch
 * awake with the screen off so the clock alerts, sin bins and HIA timers still
 * buzz, and shows the match on the watch face so one tap returns to it.
 * The Apple Watch app does the same with a workout session.
 */
class MatchService : Service(), SensorEventListener {
  companion object {
    private const val CHANNEL = "match"
    private const val NOTIFICATION_ID = 1

    fun start(context: Context) {
      runCatching { ContextCompat.startForegroundService(context, Intent(context, MatchService::class.java)) }
    }
  }

  private val scope = MainScope()
  private var wakeLock: PowerManager.WakeLock? = null
  private var watcher: Job? = null
  private var sensors: SensorManager? = null
  private var lastSave = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    goForeground()
    if (wakeLock == null) {
      wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RugbyRef:match")
        .apply { setReferenceCounted(false); acquire(4 * 60 * 60 * 1000L) }   // never longer than 4 hours
    }
    startSensors()
    if (watcher == null) {
      // Stop as soon as the match is over (or was closed).
      watcher = scope.launch { store.revision.collect { if (!store.matchInProgress) stopSelf() } }
    }
    return START_STICKY
  }

  private fun goForeground() {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(CHANNEL, "Match in progress", NotificationManager.IMPORTANCE_LOW))
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val f = store.current
    val title = if (f != null) "${f.home.label} v ${f.away.label}" else "Match in progress"
    val builder = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_whistle)
      .setContentTitle(title)
      .setContentText("Match in progress")
      .setCategory(NotificationCompat.CATEGORY_WORKOUT)
      .setOngoing(true)
      .setContentIntent(open)
    // Shows a whistle icon on the watch face; tapping it opens the match.
    OngoingActivity.Builder(applicationContext, NOTIFICATION_ID, builder)
      .setStaticIcon(R.drawable.ic_whistle)
      .setTouchIntent(open)
      .setStatus(Status.Builder().addTemplate(title).build())
      .build()
      .apply(applicationContext)
    // "Health" as well when the referee allowed steps or heart rate (Android 14 needs it to read sensors in the background).
    val health = Build.VERSION.SDK_INT >= 34 && (granted(Manifest.permission.ACTIVITY_RECOGNITION) || granted(Manifest.permission.BODY_SENSORS) || granted("android.permission.health.READ_HEART_RATE"))
    val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or (if (health) ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH else 0) else 0
    ServiceCompat.startForeground(this, NOTIFICATION_ID, builder.build(), type)
  }

  private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

  /** Steps and heart rate while the match is on. Reading sensors doesn't interfere with other fitness apps. */
  private fun startSensors() {
    if (sensors != null) return
    val sm = getSystemService(SENSOR_SERVICE) as? SensorManager ?: return
    sensors = sm
    if (granted(Manifest.permission.ACTIVITY_RECOGNITION))
      sm.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)?.let { sm.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL) }
    if (granted(Manifest.permission.BODY_SENSORS) || granted("android.permission.health.READ_HEART_RATE"))
      sm.getDefaultSensor(Sensor.TYPE_HEART_RATE)?.let { sm.registerListener(this, it, 5_000_000) }   // about every 5 seconds
  }
  override fun onSensorChanged(e: SensorEvent) {
    when (e.sensor.type) {
      Sensor.TYPE_STEP_COUNTER -> store.onSteps(e.values[0].toLong())
      Sensor.TYPE_HEART_RATE -> if (e.accuracy >= SensorManager.SENSOR_STATUS_ACCURACY_LOW) store.onHeartRate(e.values[0].toInt())
    }
    val now = System.currentTimeMillis()
    if (now - lastSave > 30_000) { lastSave = now; store.saveFitness() }
  }
  override fun onAccuracyChanged(s: Sensor?, accuracy: Int) {}

  override fun onDestroy() {
    sensors?.unregisterListener(this); sensors = null
    wakeLock?.let { if (it.isHeld) it.release() }
    scope.cancel()
    super.onDestroy()
  }
}
