package au.glasshome.framesync;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Keeps the TV on the photo the frame is showing. Frameo logs "Called reconfigure on a bitmap
 * that is in use!" on every slide change; right after it, `dumpsys activity top` names the
 * resumed photo page (mState=7) by KEY_MEDIA_ID, which PhotoMatcher maps to a media file.
 * Needs READ_LOGS and DUMP, granted over adb with `pm grant`.
 */
final class SlideWatcher implements Runnable {
    private static final String MARK = "Called reconfigure on a bitmap that is in use";
    private static final Pattern STATE = Pattern.compile("^\\s*mState=(\\d+) mWho=");
    private static final Pattern MEDIA = Pattern.compile("KEY_MEDIA_ID=(-?\\d+)");

    private final PhotoMatcher matcher;
    private String lastId;
    private String lastName;                            // last slide identified, for Frameo's order
    private volatile String currentName;               // the photo on screen now (null if unknown)
    private static volatile SlideWatcher instance;

    private SlideWatcher() {
        matcher = new PhotoMatcher();
    }

    static synchronized void start(Context context) {
        if (instance != null) return;
        SlideWatcher w = new SlideWatcher();
        instance = w;
        Thread t = new Thread(w, "GHSlides");
        t.setDaemon(true);
        t.start();
    }

    /** Tells the TV again which photo the frame is showing (e.g. just after the TV comes on). */
    static boolean resend() {
        SlideWatcher w = instance;
        if (w == null || w.currentName == null) return false;   // nothing identified yet
        tick(w.currentName);
        Log.i(SyncService.TAG, "resent slide " + w.currentName);
        EventLog.log("resend", "name=" + w.currentName);
        return true;
    }

    @Override
    public void run() {
        // Never let the watcher thread die (matches TvWatcher): the initial
        // fingerprint pass can throw an Error (e.g. OOM from bitmap work), which
        // would otherwise escape run() and kill the thread silently.
        try {
            long t0 = SystemClock.elapsedRealtime();
            matcher.refresh();                          // fingerprint every photo once
            Log.i(SyncService.TAG, "fingerprints ready in " + (SystemClock.elapsedRealtime() - t0) + " ms");
            report();                                   // the photo showing right now
        } catch (Throwable t) {
            Log.w(SyncService.TAG, "slide watcher init: " + t);
            EventLog.error("slide watcher init", t);
        }
        while (true) {
            Process p = null;
            BufferedReader r = null;
            try {
                p = Runtime.getRuntime().exec(new String[] { "logcat", "-v", "brief", "-T", "1", "Bitmap:W", "*:S" });
                r = new BufferedReader(new InputStreamReader(p.getInputStream()));
                long last = 0;
                String line;
                while ((line = r.readLine()) != null) {
                    if (!line.contains(MARK)) continue;
                    long now = SystemClock.elapsedRealtime();
                    if (now - last < 5000) continue;
                    last = now;
                    // The log line can come just before the pager settles: retry until the id moves.
                    for (int i = 0; i < 4 && !report(); i++) SystemClock.sleep(700);
                }
            } catch (Throwable e) {   // Throwable, not Exception: survive Errors (e.g. OOM) so the thread keeps watching
                Log.w(SyncService.TAG, "slide watcher: " + e.getMessage());
                EventLog.error("slide watcher", e);
            } finally {
                // destroy() does not close the child pipes on API 23; close them so each
                // logcat re-exec does not leak the stdin/stdout/stderr FDs.
                if (r != null) try { r.close(); } catch (Exception ignored) {}
                if (p != null) {
                    try { p.getErrorStream().close(); } catch (Exception ignored) {}
                    try { p.getOutputStream().close(); } catch (Exception ignored) {}
                    p.destroy();
                }
            }
            SystemClock.sleep(15000);
        }
    }

    /** Tells the TV about the photo on screen; false if it is still the one already reported. */
    private boolean report() {
        String id = currentMediaId();
        if (id != null && id.equals(lastId)) return false;
        lastId = id;
        matcher.lastScore = -1;                         // stays -1 when the id was matched before (cached)
        matcher.lastTieBreak = false;
        String name = id == null ? null : matcher.nameFor(id, lastName);
        if (name != null) lastName = name;
        currentName = name;
        tick(name);
        Log.i(SyncService.TAG, "slide: media " + id + " -> " + name);
        // Every slide is counted; only the unusual ones get their own line (keeps weeks of log in ~2 MB).
        slides++;
        if (name == null) {
            unmatched++;
            EventLog.log("slide-unmatched", "media=" + id + " score=" + matcher.lastScore);
        } else if (matcher.lastTieBreak) {
            tieBreaks++;
            EventLog.log("slide-tiebreak", "media=" + id + " name=" + name + " score=" + matcher.lastScore);
        }
        long now = SystemClock.elapsedRealtime();
        if (now - statsSince >= STATS_MS) {
            EventLog.log("slides", "count=" + slides + " unmatched=" + unmatched + " tiebreaks=" + tieBreaks + " current=" + name);
            slides = 0; unmatched = 0; tieBreaks = 0; statsSince = now;
        }
        return true;
    }

    private static final long STATS_MS = 30 * 60 * 1000L;
    private int slides, unmatched, tieBreaks;
    private long statsSince = SystemClock.elapsedRealtime();

    /** KEY_MEDIA_ID of the resumed (on-screen) photo page, or null. */
    static String currentMediaId() {
        Process p = null;
        BufferedReader r = null;
        try {
            p = Runtime.getRuntime().exec(new String[] { "dumpsys", "activity", "top" });
            r = new BufferedReader(new InputStreamReader(p.getInputStream()));
            int state = -1;
            String line;
            String found = null;
            while ((line = r.readLine()) != null) {
                Matcher s = STATE.matcher(line);
                if (s.find()) { state = Integer.parseInt(s.group(1)); continue; }
                if (state == 7 && found == null) {
                    Matcher m = MEDIA.matcher(line);
                    if (m.find()) found = m.group(1);
                }
            }
            return found;
        } catch (Exception e) {
            Log.w(SyncService.TAG, "dumpsys: " + e.getMessage());
            return null;
        } finally {
            // Process.destroy() does not close the child's stdin/stdout/stderr pipes on API 23;
            // left unclosed they leak FDs on every call (currentMediaId runs on each slide change,
            // up to 4x via report()'s retry), eventually exhausting the process FD limit.
            if (r != null) try { r.close(); } catch (Exception ignored) {}
            if (p != null) {
                try { p.getErrorStream().close(); } catch (Exception ignored) {}
                try { p.getOutputStream().close(); } catch (Exception ignored) {}
                p.destroy();
            }
        }
    }

    private static void tick(String name) {
        HttpURLConnection c = null;
        try {
            String q = name == null ? "" : "?name=" + URLEncoder.encode(name, "UTF-8");
            c = (HttpURLConnection) new URL(Config.BASE + "/sync/tick" + q).openConnection();
            c.setConnectTimeout(1500);
            c.setReadTimeout(1500);
            c.setRequestMethod("POST");
            c.setRequestProperty("X-GH-Sync", Config.KEY);
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(0);
            c.getOutputStream().close();
            c.getResponseCode();
        } catch (Exception ignored) {
            // TV off: nothing to keep in step with
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
