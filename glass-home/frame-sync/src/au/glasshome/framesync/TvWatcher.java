package au.glasshome.framesync;

import android.os.SystemClock;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Keeps Frame Sync in step with the TV without changing its foreground.
 * The app-status API cannot distinguish idle from HDMI or an unlisted app.
 * Samsung's Last App setting owns automatic foreground resume.
 */
final class TvWatcher implements Runnable {
    private static final long POLL_MS        = 2000;     // how often to check if the TV is on
    private static final long MIN_OFF_MS     = 20000;    // shorter silences are not power cycles
    private static final long STATE_CHECK_MS = 30000;

    private final String host;
    private final int port = 8001;

    private TvWatcher() {
        String h;
        try { h = new URL(Config.BASE).getHost(); } catch (Exception e) { h = "192.168.0.122"; }
        host = h;
    }

    private static boolean started;

    static synchronized void start() {
        if (started) return;
        started = true;
        Thread t = new Thread(new TvWatcher(), "GHTv");
        t.setDaemon(true);
        t.start();
    }

    // Detect power-on so the current photo can follow the TV.

    @Override
    public void run() {
        Boolean wasOn = null;           // null = unknown (first poll): never act on it
        long offSince = 0;
        long lastStateCheck = 0;
        while (true) {
            try {
                boolean on = tvOn();
                long now = SystemClock.elapsedRealtime();
                if (!on) {
                    if (wasOn == null || wasOn) offSince = now;
                } else if (wasOn != null && !wasOn) {
                    long off = now - offSince;
                    if (off >= MIN_OFF_MS) {
                        EventLog.log("tv-on", "off_s=" + off / 1000);
                        SlideWatcher.resend();
                    } else {
                        EventLog.log("tv-silent-ignored", "silent_s=" + off / 1000);
                    }
                }
                wasOn = on;
                // The TV's photo service forgets the frame's photo when it restarts: tell it again.
                if (on && now - lastStateCheck >= STATE_CHECK_MS) {
                    lastStateCheck = now;
                    if (serviceTickCount() == 0 && SlideWatcher.resend()) {
                        EventLog.log("service-forgot-slide", "resent the current slide");
                    }
                }
            } catch (Throwable t) {
                // Never let the watcher thread die: log, forget the state, and keep watching.
                EventLog.error("watcher loop", t);
                wasOn = null;
            }
            SystemClock.sleep(POLL_MS);
        }
    }

    private boolean tvOn() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + host + ":" + port + "/api/v2/").openConnection();
            c.setConnectTimeout(2000);
            c.setReadTimeout(4000);
            if (c.getResponseCode() != 200) return false;
            JSONObject device = new JSONObject(read(c.getInputStream())).optJSONObject("device");
            String power = device == null ? "on" : device.optString("PowerState", "on");
            return "on".equalsIgnoreCase(power);
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private int serviceTickCount() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(Config.BASE + "/sync/activity").openConnection();
            c.setConnectTimeout(1500);
            c.setReadTimeout(2500);
            c.setRequestProperty("X-GH-Sync", Config.KEY);
            if (c.getResponseCode() != 200) return -1;
            return new JSONObject(read(c.getInputStream())).optInt("tickN", -1);
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }
}
