package ae.sport101.officials;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.view.KeyEvent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * Voice comms in the installed app.
 *  startVoice: a foreground service (with its notification) so the microphone and the earpiece keep working with the
 *              screen off; the call audio mode, preferring a Bluetooth headset's microphone; and a media session so a
 *              press of the earpiece button reaches the app as a "mediaButton" event (push-to-talk).
 *  stopVoice:  undoes all of that.
 */
@CapacitorPlugin(name = "OfficialsAudio", permissions = { @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }) })
public class OfficialsAudioPlugin extends Plugin {
    private MediaSession session;

    @PluginMethod
    public void startVoice(PluginCall call) {
        Context ctx = getContext();
        Intent service = new Intent(ctx, VoiceService.class);
        service.putExtra("title", call.getString("title", "Match Comms on"));
        service.putExtra("mic", call.getBoolean("mic", true));
        ContextCompat.startForegroundService(ctx, service);

        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if (Build.VERSION.SDK_INT >= 31) {
            for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || d.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET) { am.setCommunicationDevice(d); break; }
            }
        }

        if (session == null) {
            session = new MediaSession(ctx, "Sport101Voice");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public boolean onMediaButtonEvent(Intent intent) {
                    KeyEvent ev = intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
                    if (ev != null && ev.getAction() == KeyEvent.ACTION_DOWN && ev.getRepeatCount() == 0) {
                        JSObject data = new JSObject();
                        data.put("key", ev.getKeyCode());
                        notifyListeners("mediaButton", data);
                    }
                    return true;
                }
            });
            session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE)
                .setState(PlaybackState.STATE_PLAYING, 0, 1f).build());
        }
        session.setActive(true);
        call.resolve();
    }

    @PluginMethod
    public void stopVoice(PluginCall call) {
        Context ctx = getContext();
        ctx.stopService(new Intent(ctx, VoiceService.class));
        AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
        am.setMode(AudioManager.MODE_NORMAL);
        if (session != null) { session.setActive(false); session.release(); session = null; }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (session != null) { session.release(); session = null; }
    }
}
