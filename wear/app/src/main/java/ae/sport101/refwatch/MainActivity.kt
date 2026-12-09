package ae.sport101.refwatch

import ae.sport101.refwatch.ui.RefRoot
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

class MainActivity : ComponentActivity() {
  private val askPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // The match notification (shown on the watch face during a match) needs permission on Wear OS 4 and later;
    // steps and heart rate for the referee's match summary need the activity and body sensor permissions.
    val wanted = buildList {
      if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
      add(Manifest.permission.ACTIVITY_RECOGNITION)
      if (Build.VERSION.SDK_INT >= 36) add("android.permission.health.READ_HEART_RATE") else add(Manifest.permission.BODY_SENSORS)
    }.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
    if (wanted.isNotEmpty()) askPermissions.launch(wanted.toTypedArray())
    setContent { RefRoot(store) }
  }
}
