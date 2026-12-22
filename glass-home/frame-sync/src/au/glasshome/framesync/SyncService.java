package au.glasshome.framesync;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.media.ExifInterface;
import android.os.Environment;
import android.os.FileObserver;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Copies photos the Frameo app receives into Glass Home on the TV: each new file in
 * the Frameo media folder is fitted to 1920x1080 (portrait photos on blurred edges,
 * like the Glass Home phone website) and uploaded to the TV's /sync endpoint.
 */
public class SyncService extends Service {
    static final String TAG = "GHSync";
    static final File DIR = new File(Environment.getExternalStorageDirectory(), "frameo_files/media");
    static final Pattern NAME = Pattern.compile("^[A-Za-z0-9._-]{1,80}\\.(jpe?g|png|webp)$", Pattern.CASE_INSENSITIVE);
    static final long PERIOD_MS = 60 * 1000L;   // local file count only; FileObserver gets no events through this frame's /sdcard
    static final long FULL_MS = 24 * 60 * 60 * 1000L;

    private int syncedCount = -1;               // photos on the frame at the last successful sync
    private long syncedAt = 0;
    static final int W = 1920, H = 1080;

    private HandlerThread thread;
    private Handler handler;
    private FileObserver observer;

    private final Runnable syncTask = new Runnable() {
        @Override
        public void run() {
            PowerManager.WakeLock lock = ((PowerManager) getSystemService(Context.POWER_SERVICE))
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, TAG);
            lock.acquire(10 * 60 * 1000L);
            try {
                // Compare with the TV only when the frame's photo count changed, or once a day.
                int count = localNames().size();
                long now = SystemClock.elapsedRealtime();
                if (count != syncedCount || syncedAt == 0 || now - syncedAt > FULL_MS) {
                    if (syncOnce()) { syncedCount = count; syncedAt = now; }
                }
            } catch (Throwable t) {
                Log.w(TAG, "sync failed", t);
                EventLog.error("sync", t);
            } finally {
                if (lock.isHeld()) lock.release();
                handler.postDelayed(this, PERIOD_MS);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        EventLog.init(this);
        thread = new HandlerThread(TAG);
        thread.start();
        handler = new Handler(thread.getLooper());
        Notification n = new Notification.Builder(this)
                .setContentTitle("Glass Home Sync")
                .setContentText("Sending Frameo photos to the TV")
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setOngoing(true)
                .build();
        startForeground(1, n);
        observer = new FileObserver(DIR.getPath(), FileObserver.CLOSE_WRITE | FileObserver.MOVED_TO | FileObserver.DELETE) {
            @Override
            public void onEvent(int event, String path) {
                schedule(20000);
            }
        };
        observer.startWatching();
        KeepAliveJob.schedule(this);
        SlideWatcher.start(this);
        TvWatcher.start();
        RelayServer.start(this);   // serve /d (diag.sh), /cmd and /output on :18080 so the TV can self-root with no PC

        // If the low-memory killer stops this service, the alarm starts it again.
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getService(this, 0, new Intent(this, SyncService.class), 0);
        am.setInexactRepeating(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + AlarmManager.INTERVAL_FIFTEEN_MINUTES,
                AlarmManager.INTERVAL_FIFTEEN_MINUTES, pi);
        Log.i(TAG, "started, watching " + DIR);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        schedule(3000);
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (observer != null) observer.stopWatching();
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void schedule(long delayMs) {
        handler.removeCallbacks(syncTask);
        handler.postDelayed(syncTask, delayMs);
    }

    private static List<String> localNames() {
        List<String> local = new ArrayList<>();
        File[] files = DIR.listFiles();
        if (files == null) return local;
        for (File f : files) {
            if (f.isFile() && f.length() > 0 && NAME.matcher(f.getName()).matches()) local.add(f.getName());
        }
        Collections.sort(local, Collections.<String>reverseOrder());   // Frameo names are timestamps: newest first
        return local;
    }

    /** Adds new photos to the TV and removes deleted ones; false if the TV couldn't be reached. */
    private boolean syncOnce() throws Exception {
        List<String> local = localNames();
        if (local.isEmpty()) {
            Log.w(TAG, "no photos readable in " + DIR);
            return false;                                             // never tell the TV to drop everything
        }
        Set<String> remote = remoteNames();
        if (remote == null) return false;                             // TV off or unreachable: try again next minute

        int sent = 0, skipped = 0;
        for (String name : local) {
            if (remote.contains(name)) continue;
            byte[] jpg = render(new File(DIR, name));
            if (jpg == null) { skipped++; continue; }
            String date = dateFor(new File(DIR, name));
            int code = post("/sync/photo?name=" + name + (date == null ? "" : "&date=" + date), "image/jpeg", jpg);
            if (code == 201) sent++;
            else if (code == 200) continue;                           // already there
            else if (code == 507 || code < 0) { Log.w(TAG, "stopping: HTTP " + code); return false; }
            else { Log.w(TAG, name + ": HTTP " + code); skipped++; }
        }
        JSONObject body = new JSONObject();
        body.put("names", new JSONArray(local));
        if (post("/sync/keep", "application/json", body.toString().getBytes("UTF-8")) != 200) return false;
        // Every photo's date, so photos sent before dates existed get one too. The TV only
        // changes what differs; an older TV without /sync/dates answers 404, which is fine.
        JSONObject dates = new JSONObject();
        for (String name : local) {
            String d = dateFor(new File(DIR, name));
            if (d != null) dates.put(name, d);
        }
        JSONObject datesBody = new JSONObject();
        datesBody.put("dates", dates);
        int dc = post("/sync/dates", "application/json", datesBody.toString().getBytes("UTF-8"));
        Log.i(TAG, "sync done: " + local.size() + " on frame, " + sent + " sent, " + skipped + " skipped, dates HTTP " + dc);
        EventLog.log("sync", "frame=" + local.size() + " sent=" + sent + " skipped=" + skipped + " dates_http=" + dc);
        return true;
    }

    /**
     * The day Frameo shows under a photo, as YYYY-MM-DD in the frame's time zone. Frameo strips
     * EXIF dates from received photos and names each file by the time it arrived (milliseconds
     * since 1970), and that arrival day is the date its slideshow caption shows. Falls back to an
     * EXIF date (files not from Frameo), then the file's modification time.
     */
    static String dateFor(File f) {
        String n = f.getName();
        int dot = n.indexOf('.');
        String stem = dot > 0 ? n.substring(0, dot) : n;
        long ms = 0;
        if (stem.matches("^1\\d{12}$")) {
            try { ms = Long.parseLong(stem); } catch (NumberFormatException ignored) { }
        }
        if (ms == 0) {
            try {
                String e = new ExifInterface(f.getPath()).getAttribute(ExifInterface.TAG_DATETIME);
                if (e != null && e.matches("^\\d{4}:\\d{2}:\\d{2}.*") && !e.startsWith("0000")) {
                    return e.substring(0, 4) + "-" + e.substring(5, 7) + "-" + e.substring(8, 10);
                }
            } catch (Exception ignored) { }
            ms = f.lastModified();
        }
        if (ms <= 0) return null;
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(ms));
    }

    private Set<String> remoteNames() {
        HttpURLConnection c = null;
        try {
            c = open("/sync/names");
            if (c.getResponseCode() != 200) { Log.w(TAG, "names: HTTP " + c.getResponseCode()); return null; }
            JSONArray arr = new JSONObject(readAll(c.getInputStream())).getJSONArray("names");
            Set<String> out = new HashSet<>();
            for (int i = 0; i < arr.length(); i++) out.add(arr.getString(i));
            return out;
        } catch (Exception e) {
            Log.i(TAG, "TV not reachable: " + e.getMessage());
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private int post(String path, String type, byte[] body) {
        HttpURLConnection c = null;
        try {
            c = open(path);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(body.length);
            c.setRequestProperty("Content-Type", type);
            OutputStream os = c.getOutputStream();
            os.write(body);
            os.close();
            int code = c.getResponseCode();
            try { readAll(code < 400 ? c.getInputStream() : c.getErrorStream()); } catch (Exception ignored) { }
            return code;
        } catch (Exception e) {
            Log.i(TAG, "upload failed: " + e.getMessage());
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private HttpURLConnection open(String path) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(Config.BASE + path).openConnection();
        c.setConnectTimeout(4000);
        c.setReadTimeout(30000);
        c.setRequestProperty("X-GH-Sync", Config.KEY);
        return c;
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }

    /** The photo fitted to 1920x1080 as JPEG; portrait photos whole, on blurred edges. */
    static byte[] render(File file) {
        Bitmap src = null, out = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(file.getPath(), bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;

            int rotation = 0;
            try {
                int o = new ExifInterface(file.getPath()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                rotation = o == ExifInterface.ORIENTATION_ROTATE_90 ? 90 : o == ExifInterface.ORIENTATION_ROTATE_180 ? 180
                        : o == ExifInterface.ORIENTATION_ROTATE_270 ? 270 : 0;
            } catch (Exception ignored) { }
            int rw = rotation % 180 == 0 ? bounds.outWidth : bounds.outHeight;
            int rh = rotation % 180 == 0 ? bounds.outHeight : bounds.outWidth;

            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = 1;
            // Downsample toward the output box by the image's own orientation (bigger side -> 1920,
            // smaller side -> 1080). The old test compared width to W and height to H, so a tall
            // PORTRAIT (narrow width) never halved and decoded at full resolution -> OOM on the frame.
            int bigSide = Math.max(rw, rh), smallSide = Math.min(rw, rh);
            int bigTarget = Math.max(W, H), smallTarget = Math.min(W, H);
            while (bigSide / (opts.inSampleSize * 2) >= bigTarget && smallSide / (opts.inSampleSize * 2) >= smallTarget) opts.inSampleSize *= 2;
            src = BitmapFactory.decodeFile(file.getPath(), opts);
            if (src == null) return null;
            if (rotation != 0) {
                Matrix m = new Matrix();
                m.postRotate(rotation);
                Bitmap r = Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, true);
                if (r != src) src.recycle();
                src = r;
            }

            int sw = src.getWidth(), sh = src.getHeight();
            float aspect = sw / (float) sh;
            out = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(out);
            Paint p = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);

            if (aspect < 1.25f) {
                // Blurred backdrop: shrink hard, then scale back up with filtering.
                Bitmap small = Bitmap.createScaledBitmap(src, 12, Math.max(1, Math.round(12 / aspect)), true);
                Bitmap soft = Bitmap.createScaledBitmap(small, 96, Math.max(1, Math.round(96 / aspect)), true);
                small.recycle();
                float cover = Math.max(W / (float) soft.getWidth(), H / (float) soft.getHeight());
                float bw = soft.getWidth() * cover, bh = soft.getHeight() * cover;
                cv.drawBitmap(soft, null, new RectF((W - bw) / 2, (H - bh) / 2, (W + bw) / 2, (H + bh) / 2), p);
                soft.recycle();
                cv.drawColor(0x59000000);
                float fit = Math.min(W / (float) sw, H / (float) sh);
                float fw = sw * fit, fh = sh * fit;
                cv.drawBitmap(src, null, new RectF((W - fw) / 2, (H - fh) / 2, (W + fw) / 2, (H + fh) / 2), p);
            } else {
                Rect crop;
                if (aspect > W / (float) H) {
                    int cw = Math.round(sh * W / (float) H);
                    crop = new Rect((sw - cw) / 2, 0, (sw - cw) / 2 + cw, sh);
                } else {
                    int ch = Math.round(sw * H / (float) W);
                    crop = new Rect(0, (sh - ch) / 2, sw, (sh - ch) / 2 + ch);
                }
                cv.drawBitmap(src, crop, new Rect(0, 0, W, H), p);
            }

            ByteArrayOutputStream jpg = new ByteArrayOutputStream(400 * 1024);
            out.compress(Bitmap.CompressFormat.JPEG, 85, jpg);
            return jpg.toByteArray();
        } catch (OutOfMemoryError e) {
            Log.w(TAG, file.getName() + ": out of memory");
            return null;
        } catch (Exception e) {
            Log.w(TAG, file.getName() + ": " + e);
            return null;
        } finally {
            if (src != null) src.recycle();
            if (out != null) out.recycle();
        }
    }
}
