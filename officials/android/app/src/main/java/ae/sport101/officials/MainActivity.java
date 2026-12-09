package ae.sport101.officials;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Our own native part: keeps voice comms running with the screen off, and passes earpiece button presses
        // to the app (push-to-talk).
        registerPlugin(OfficialsAudioPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
