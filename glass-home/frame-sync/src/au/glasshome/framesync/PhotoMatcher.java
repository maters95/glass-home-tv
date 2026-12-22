package au.glasshome.framesync;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Log;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Frameo shows photos by media id; its readable gallery thumbnails (188x129, a band cropped
 * from the photo at a varying position) are named by that id, while full photos are named by
 * time received. Matching: shortlist by difference hashes of bands at 11 crop positions, then
 * slide the thumbnail over each shortlisted photo at 47x32 and keep the best correlation.
 * Tested on this frame's 409 thumbnails: 407 matched (score >= 0.85).
 *
 * Bursts of near-identical shots score almost the same, so the thumbnail alone can't tell
 * them apart. Frameo steps through photos in order of arrival (files are named by arrival
 * time), so the photos next to the previous slide in that order are scored too, and among
 * matches within TIE of the best, the one nearest the previous slide wins. If nothing reaches
 * MIN but the very next photo in Frameo's direction scores RESCUE or better, that is taken.
 */
final class PhotoMatcher {
    static final File THUMBS = new File(SyncService.DIR.getParentFile(), "cache/galleryThumbnails");
    private static final float A = 188f / 129f;
    private static final int TW = 47, TH = 32, SHORTLIST = 8;
    private static final float MIN = 0.83f, TIE = 0.03f, RESCUE = 0.72f;
    private static final int NEAR = 3;                   // photos either side of the last slide to try

    private List<String> order = new ArrayList<>();      // newest first, like the file names
    private boolean orderDirty = true;
    private int dir = 1;                                 // +1: Frameo is going newest -> oldest
    volatile float lastScore = -1;                       // for the event log: last match's score
    volatile boolean lastTieBreak;                       // and whether Frameo's order decided it

    private static final class Print {
        final long[] hashes = new long[11];
        float[] gray;
        int gw, gh;
    }

    private final Map<String, Print> prints = new HashMap<>();
    private final Map<String, String> idToName = new HashMap<>();

    /** The file for Frameo's media id; prev is the last slide's file (or null). */
    synchronized String nameFor(String mediaId, String prev) {
        String known = idToName.get(mediaId);
        if (known != null) {
            if (new File(SyncService.DIR, known).isFile()) {
                learnDirection(prev, known);
                return known;
            }
            idToName.remove(mediaId);
        }
        Bitmap thumb = BitmapFactory.decodeFile(new File(THUMBS, mediaId + ".jpeg").getPath());
        if (thumb == null) return null;
        long th = dhash(thumb);
        Bitmap t = Bitmap.createScaledBitmap(thumb, TW, TH, true);
        float[] tg = gray(t);
        thumb.recycle();
        t.recycle();

        refresh();
        List<Map.Entry<String, Print>> all = new ArrayList<>(prints.entrySet());
        final long thf = th;
        Collections.sort(all, new Comparator<Map.Entry<String, Print>>() {
            @Override
            public int compare(Map.Entry<String, Print> a, Map.Entry<String, Print> b) {
                return minDist(a.getValue(), thf) - minDist(b.getValue(), thf);
            }
        });
        Map<String, Float> scores = new HashMap<>();
        String best = null;
        float bestScore = -1;
        for (int i = 0; i < Math.min(SHORTLIST, all.size()); i++) {
            float s = bestNcc(all.get(i).getValue(), tg);
            scores.put(all.get(i).getKey(), s);
            if (s > bestScore) { bestScore = s; best = all.get(i).getKey(); }
        }
        // The photos beside the last slide in Frameo's order, nearest (in its direction) first.
        List<String> near = neighbours(prev);
        for (String n : near) {
            if (scores.containsKey(n)) continue;
            float s = bestNcc(prints.get(n), tg);
            scores.put(n, s);
            if (s > bestScore) { bestScore = s; best = n; }
        }
        String pick = bestScore >= MIN ? best : null;
        for (String n : near) {
            float s = scores.get(n);
            if (s >= MIN && s >= bestScore - TIE) { pick = n; break; }
        }
        if (pick == null && !near.isEmpty() && scores.get(near.get(0)) >= RESCUE) pick = near.get(0);
        if (pick == null) {
            Log.i(SyncService.TAG, "no match for media " + mediaId + " (score " + bestScore + ")");
            lastScore = bestScore;
            lastTieBreak = false;
            return null;
        }
        if (!pick.equals(best)) {
            Log.i(SyncService.TAG, "order: " + pick + " (" + scores.get(pick) + ") over " + best + " (" + bestScore + ")");
        }
        lastScore = scores.get(pick);
        lastTieBreak = !pick.equals(best);
        idToName.put(mediaId, pick);
        learnDirection(prev, pick);
        return pick;
    }

    /** Names sorted newest first (file names are arrival times in ms). */
    private List<String> order() {
        if (orderDirty) {
            order = new ArrayList<>(prints.keySet());
            Collections.sort(order, new Comparator<String>() {
                @Override
                public int compare(String a, String b) { return stem(b).compareTo(stem(a)); }
            });
            orderDirty = false;
        }
        return order;
    }

    private static String stem(String name) {
        int dot = name.lastIndexOf('.');
        String s = dot > 0 ? name.substring(0, dot) : name;
        StringBuilder pad = new StringBuilder();
        for (int i = s.length(); i < 20; i++) pad.append('0');   // numeric order for digit names
        return pad.append(s).toString();
    }

    /** Up to NEAR photos each side of prev: +1 in Frameo's direction, -1, +2, -2, ... */
    private List<String> neighbours(String prev) {
        List<String> out = new ArrayList<>();
        List<String> o = order();
        int i = prev == null ? -1 : o.indexOf(prev);
        if (i < 0 || o.size() < 2) return out;
        for (int k = 1; k <= NEAR; k++) {
            for (int sgn : new int[] { dir, -dir }) {
                String n = o.get(((i + sgn * k) % o.size() + o.size()) % o.size());
                if (!n.equals(prev) && !out.contains(n)) out.add(n);
            }
        }
        return out;
    }

    /** Remembers which way Frameo is stepping, from two slides close together in its order. */
    private void learnDirection(String prev, String now) {
        if (prev == null || now == null) return;
        List<String> o = order();
        int a = o.indexOf(prev), b = o.indexOf(now);
        if (a < 0 || b < 0 || a == b) return;
        int d = b - a;
        if (Math.abs(d) > o.size() / 2) d = d > 0 ? d - o.size() : d + o.size();   // wrapped round
        if (Math.abs(d) <= NEAR) dir = d > 0 ? 1 : -1;
    }

    /** Fingerprints any photos not seen yet and prunes deleted files from caches. */
    synchronized void refresh() {
        File[] files = SyncService.DIR.listFiles();
        if (files == null) return;
        Set<String> present = new HashSet<>();
        for (File f : files) {
            String n = f.getName();
            if (!f.isFile() || !SyncService.NAME.matcher(n).matches()) continue;
            present.add(n);
            if (prints.containsKey(n)) continue;
            Print p = print(f);
            if (p != null) { prints.put(n, p); orderDirty = true; }
        }
        Iterator<String> pit = prints.keySet().iterator();
        while (pit.hasNext()) {
            if (!present.contains(pit.next())) { pit.remove(); orderDirty = true; }
        }
        Iterator<Map.Entry<String, String>> mit = idToName.entrySet().iterator();
        while (mit.hasNext()) {
            if (!present.contains(mit.next().getValue())) mit.remove();
        }
    }

    private static Print print(File f) {
        BitmapFactory.Options b = new BitmapFactory.Options();
        b.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getPath(), b);
        if (b.outWidth <= 0) return null;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = 1;
        while (Math.min(b.outWidth, b.outHeight) / (o.inSampleSize * 2) >= 128) o.inSampleSize *= 2;
        Bitmap img = BitmapFactory.decodeFile(f.getPath(), o);
        if (img == null) return null;
        Print p = new Print();
        int w = img.getWidth(), h = img.getHeight();
        for (int k = 0; k <= 10; k++) {
            float fr = k / 10f;
            Bitmap band;
            if (w / (float) h > A) {
                int cw = Math.round(h * A);
                band = Bitmap.createBitmap(img, (int) ((w - cw) * fr), 0, cw, h);
            } else {
                int ch = Math.round(w / A);
                band = Bitmap.createBitmap(img, 0, (int) ((h - ch) * fr), w, ch);
            }
            p.hashes[k] = dhash(band);
            if (band != img) band.recycle();
        }
        float sc = w / (float) h <= A ? TW / (float) w : TH / (float) h;
        p.gw = Math.max(TW, Math.round(w * sc));
        p.gh = Math.max(TH, Math.round(h * sc));
        Bitmap s = Bitmap.createScaledBitmap(img, p.gw, p.gh, true);
        p.gray = gray(s);
        s.recycle();
        img.recycle();
        return p;
    }

    private static int minDist(Print p, long h) {
        int m = 65;
        for (long x : p.hashes) m = Math.min(m, Long.bitCount(x ^ h));
        return m;
    }

    /** Best normalised cross-correlation of the TWxTH template over every position in p. */
    private static float bestNcc(Print p, float[] t) {
        int n = TW * TH;
        double tm = 0;
        for (float v : t) tm += v;
        tm /= n;
        double tv = 0;
        for (float v : t) tv += (v - tm) * (v - tm);
        float best = -1;
        for (int oy = 0; oy + TH <= p.gh; oy++) {
            for (int ox = 0; ox + TW <= p.gw; ox++) {
                double wm = 0;
                for (int y = 0; y < TH; y++) for (int x = 0; x < TW; x++) wm += p.gray[(oy + y) * p.gw + ox + x];
                wm /= n;
                double cov = 0, wv = 0;
                for (int y = 0; y < TH; y++) {
                    for (int x = 0; x < TW; x++) {
                        double a = p.gray[(oy + y) * p.gw + ox + x] - wm;
                        cov += a * (t[y * TW + x] - tm);
                        wv += a * a;
                    }
                }
                if (wv <= 0 || tv <= 0) continue;
                float s = (float) (cov / Math.sqrt(wv * tv));
                if (s > best) best = s;
            }
        }
        return best;
    }

    private static long dhash(Bitmap img) {
        Bitmap s = Bitmap.createScaledBitmap(img, 9, 8, true);
        long h = 0;
        for (int y = 0; y < 8; y++) {
            for (int x = 0; x < 8; x++) {
                h <<= 1;
                if (luma(s.getPixel(x, y)) > luma(s.getPixel(x + 1, y))) h |= 1;
            }
        }
        s.recycle();
        return h;
    }

    private static float[] gray(Bitmap b) {
        int w = b.getWidth(), h = b.getHeight();
        int[] px = new int[w * h];
        b.getPixels(px, 0, w, 0, 0, w, h);
        float[] g = new float[w * h];
        for (int i = 0; i < px.length; i++) g[i] = luma(px[i]);
        return g;
    }

    private static int luma(int c) {
        return ((c >> 16 & 0xff) * 299 + (c >> 8 & 0xff) * 587 + (c & 0xff) * 114) / 1000;
    }
}
