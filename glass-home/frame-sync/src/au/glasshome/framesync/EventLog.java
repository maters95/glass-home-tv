package au.glasshome.framesync;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Append-only behaviour log that survives reboots, for reviewing what the frame did over days.
 *
 * One line per event, tab separated: ISO wall-clock time, monotonic ms since boot, event, details.
 * Lives in the app's own external files dir (no permission needed; readable with adb pull):
 *   /sdcard/Android/data/au.glasshome.framesync/files/events.log (+ events.1.log .. events.3.log)
 * Rotated at 512 KB, four files: about 2 MB in all, which is weeks at normal rates
 * (a slide line every ~31 s is ~1.3 MB a fortnight; slides are logged compactly).
 * Privacy: photo file names and ids only, never photo content or keys.
 */
final class EventLog {
    private static final long MAX_BYTES = 512 * 1024;
    private static final int FILES = 4;
    private static final long HEARTBEAT_MS = 30 * 60 * 1000L;
    private static File dir;
    private static boolean started;
    private static final Object LOCK = new Object();

    private EventLog() { }

    static void init(Context context) {
        File d = context.getExternalFilesDir(null);
        if (d == null) d = context.getFilesDir();
        dir = d;
        String last = lastLine();
        log("service-start", "previous=" + (last == null ? "none" : last.split("\t", 4).length > 2 ? last.split("\t", 4)[0] + " " + last.split("\t", 4)[2] : "?")
                + " uptime_ms=" + SystemClock.elapsedRealtime());
        synchronized (LOCK) {
            if (started) return;
            started = true;
        }
        final Thread.UncaughtExceptionHandler prior = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread t, Throwable e) {
                error("crash in " + t.getName(), e);
                if (prior != null) prior.uncaughtException(t, e);
            }
        });
        Thread hb = new Thread(new Runnable() {
            @Override
            public void run() {
                while (true) {
                    SystemClock.sleep(HEARTBEAT_MS);
                    log("heartbeat", "uptime_ms=" + SystemClock.elapsedRealtime());
                }
            }
        }, "GHHeartbeat");
        hb.setDaemon(true);
        hb.start();
    }

    static void log(String event, String details) {
        Log.i(SyncService.TAG, "[ev] " + event + " " + details);
        File d = dir;
        if (d == null) return;
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ", Locale.US);
        f.setTimeZone(TimeZone.getDefault());
        String line = f.format(new Date()) + "\t" + SystemClock.elapsedRealtime() + "\t" + event + "\t"
                + (details == null ? "" : details.replace('\n', ' ').replace('\t', ' ')) + "\n";
        synchronized (LOCK) {
            try {
                File cur = new File(d, "events.log");
                if (cur.length() > MAX_BYTES) rotate(d);
                FileOutputStream out = new FileOutputStream(cur, true);
                try { out.write(line.getBytes("UTF-8")); } finally { out.close(); }
            } catch (Exception e) {
                Log.w(SyncService.TAG, "event log write failed: " + e);
            }
        }
    }

    /** An exception, with a short stack summary (first frames only). */
    static void error(String where, Throwable t) {
        StringBuilder sb = new StringBuilder(where).append(": ").append(t);
        StackTraceElement[] st = t.getStackTrace();
        for (int i = 0; i < Math.min(4, st.length); i++) sb.append(" @").append(st[i].getClassName().replaceAll(".*\\.", "")).append('.').append(st[i].getMethodName()).append(':').append(st[i].getLineNumber());
        if (t.getCause() != null) sb.append(" cause=").append(t.getCause());
        log("error", sb.toString());
    }

    private static void rotate(File d) {
        new File(d, "events." + (FILES - 1) + ".log").delete();
        for (int i = FILES - 2; i >= 1; i--) new File(d, "events." + i + ".log").renameTo(new File(d, "events." + (i + 1) + ".log"));
        new File(d, "events.log").renameTo(new File(d, "events.1.log"));
    }

    private static String lastLine() {
        try {
            File cur = new File(dir, "events.log");
            if (!cur.exists() || cur.length() == 0) return null;
            RandomAccessFile r = new RandomAccessFile(cur, "r");
            try {
                long len = r.length();
                int n = (int) Math.min(512, len);
                byte[] b = new byte[n];
                r.seek(len - n);
                r.readFully(b);
                String s = new String(b, "UTF-8").trim();
                int i = s.lastIndexOf('\n');
                return i >= 0 ? s.substring(i + 1) : s;
            } finally {
                r.close();
            }
        } catch (Exception e) {
            return null;
        }
    }
}
