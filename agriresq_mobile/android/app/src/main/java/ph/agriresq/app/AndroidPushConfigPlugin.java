package ph.agriresq.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AndroidPushConfig")
public class AndroidPushConfigPlugin extends Plugin {
    @PluginMethod
    public void prepare(PluginCall call) {
        boolean configured = getContext().getResources().getIdentifier(
            "google_app_id", "string", getContext().getPackageName()
        ) != 0;

        if (configured && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            createChannel("agriresq_updates", "Stall updates", NotificationManager.IMPORTANCE_DEFAULT);
            createChannel("agriresq_at_risk", "At-risk alerts", NotificationManager.IMPORTANCE_HIGH);
        }
        JSObject result = new JSObject();
        result.put("configured", configured);
        call.resolve(result);
    }

    private void createChannel(String id, String name, int importance) {
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        AudioAttributes audio = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        channel.setSound(Settings.System.DEFAULT_NOTIFICATION_URI, audio);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        channel.enableVibration(true);
        getContext().getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }
}
