package pl.navstudi0.core;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** Kolejka pobierania map w tle z priorytetami: ręczne → okolica widoku → obszary lotów → podkład Polski. */
public final class Downloader {
    static final int WORKERS = 4, BATCH = 48;
    static final long OFFLINE_WAIT_MS = 60000;
    static final int BASE_ORTO_MAXZ = 13, BASE_DEM_MAXZ = 11, BASE_TOPO_MAXZ = 12;
    static final int VIEW_ORTO_MAXZ = 17, VIEW_DEM_MAXZ = 14;
    static final double VIEW_KM = 5;
    public static final int AREA_MAX_TILES = 400000;

    static int priority(String kind) {
        switch (kind) {
            case "manual": return 0;
            case "view": return 1;
            case "area": return 2;
            default: return 3;
        }
    }

    public static final class Job {
        final String key, kind, name, areaId;
        final List<TileGeo.Tile> tiles;
        int pos = 0, done = 0, cached = 0, failed = 0;
        volatile boolean cancel = false;
        volatile String status = "w kolejce";

        public Job(String key, String kind, String name, List<TileGeo.Tile> tiles, String areaId) {
            this.key = key; this.kind = kind; this.name = name; this.tiles = tiles; this.areaId = areaId;
        }

        Map<String, Object> info() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("key", key); m.put("kind", kind); m.put("name", name);
            m.put("total", tiles.size()); m.put("done", done); m.put("cached", cached); m.put("failed", failed);
            m.put("status", status);
            m.put("pct", tiles.isEmpty() ? 100.0 : Math.round(done * 1000.0 / tiles.size()) / 10.0);
            return m;
        }
    }

    private final Tiles tiles;
    private final Settings settings;
    private final Object lock = new Object();
    private final List<Job> pending = new ArrayList<>();
    private final List<Map<String, Object>> finished = new ArrayList<>();
    private Job current;
    private volatile boolean auto;
    public volatile long offlineUntil = 0;
    public volatile long slowUntil = 0;     // wolne łącze: mniejsze partie i dłuższy czas oczekiwania
    private final ExecutorService pool = Executors.newFixedThreadPool(WORKERS);

    public Downloader(Tiles tiles, Settings settings) {
        this.tiles = tiles;
        this.settings = settings;
        Object a = settings.get("auto");
        auto = !(a instanceof Boolean) || (Boolean) a;
        Thread t = new Thread(this::loop, "navstudi0-downloader");
        t.setDaemon(true);
        t.start();
    }

    public boolean isAuto() { return auto; }

    public void enqueue(Job job) {
        synchronized (lock) {
            pending.removeIf(j -> j.key.equals(job.key));
            if (current != null && current.key.equals(job.key)) current.cancel = true;
            pending.add(job);
            pending.sort((a, b) -> priority(a.kind) - priority(b.kind));
            lock.notifyAll();
        }
    }

    public void cancel(String key) {
        synchronized (lock) {
            if (current != null && (key == null || current.key.equals(key))) current.cancel = true;
            if (key != null) pending.removeIf(j -> j.key.equals(key));
        }
    }

    public void setAuto(boolean on) {
        auto = on;
        settings.put("auto", on);
        synchronized (lock) { lock.notifyAll(); }
    }

    public Map<String, Object> status() {
        synchronized (lock) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("auto", auto);
            m.put("offline", System.currentTimeMillis() < offlineUntil);
            m.put("slow", System.currentTimeMillis() < slowUntil);
            m.put("current", current != null ? current.info() : null);
            List<Object> p = new ArrayList<>();
            for (Job j : pending) p.add(j.info());
            m.put("pending", p);
            m.put("finished", new ArrayList<Object>(finished.subList(Math.max(0, finished.size() - 5), finished.size())));
            return m;
        }
    }

    private Job next() {
        synchronized (lock) {
            for (Job j : pending) {
                if (j.kind.equals("manual") || auto) {
                    pending.remove(j);
                    current = j;
                    return j;
                }
            }
            return null;
        }
    }

    private boolean higherWaiting(Job job) {
        synchronized (lock) {
            for (Job j : pending) if (priority(j.kind) < priority(job.kind) && (j.kind.equals("manual") || auto)) return true;
            return false;
        }
    }

    private void loop() {
        while (true) {
            Job job = next();
            if (job == null) {
                synchronized (lock) { try { lock.wait(2000); } catch (InterruptedException e) { return; } }
                continue;
            }
            String result = run(job);
            synchronized (lock) {
                current = null;
                if (result.equals("requeue")) {
                    pending.add(job);
                    pending.sort((a, b) -> priority(a.kind) - priority(b.kind));
                } else if (result.equals("done")) {
                    job.status = job.failed == 0 ? "gotowe" : "gotowe, błędy: " + job.failed;
                    finished.add(job.info());
                    if (job.kind.equals("area")) markArea(job);
                }
            }
        }
    }

    private String run(Job job) {
        while (job.pos < job.tiles.size()) {
            if (job.cancel) { job.status = "przerwane"; return "cancel"; }
            if (!job.kind.equals("manual") && !auto) { job.status = "wstrzymane"; return "requeue"; }
            if (higherWaiting(job)) { job.status = "wstrzymane (pierwszeństwo)"; return "requeue"; }
            long wait = offlineUntil - System.currentTimeMillis();
            if (wait > 0) {
                job.status = "brak internetu – ponowię za " + (wait / 1000) + " s";
                try { Thread.sleep(Math.min(wait, 2000)); } catch (InterruptedException e) { return "cancel"; }
                continue;
            }
            boolean slowMode = System.currentTimeMillis() < slowUntil;
            Tiles.timeoutMs = slowMode ? 45000 : 20000;
            job.status = slowMode ? "pobieranie (wolne łącze)" : "pobieranie";
            List<TileGeo.Tile> batch = job.tiles.subList(job.pos, Math.min(job.pos + (slowMode ? 8 : BATCH), job.tiles.size()));
            List<Callable<String>> tasks = new ArrayList<>();
            for (TileGeo.Tile t : batch) tasks.add(() -> tiles.tilePath(t.src, t.z, t.x, t.y).isFile() ? "cache" : tiles.get(t.src, t.z, t.x, t.y, true, true).status);
            List<String> res = new ArrayList<>();
            try {
                for (Future<String> f : pool.invokeAll(tasks)) {
                    try { res.add(f.get()); } catch (Exception e) { res.add("fail"); }
                }
            } catch (InterruptedException e) { return "cancel"; }
            int cache = 0, neterr = 0, slow = 0, fail = 0;
            for (String r : res) {
                if (r.equals("cache")) cache++;
                else if (r.equals("neterr")) neterr++;
                else if (r.equals("slow")) slow++;
                else if (r.equals("fail")) fail++;
            }
            int attempted = res.size() - cache;
            if (attempted > 0 && neterr + slow == attempted && attempted >= Math.min(8, batch.size())) {
                // nic nie przyszło: brak internetu czy tylko wolne łącze / jeden serwer?
                if (Tiles.probeOnline()) {
                    slowUntil = System.currentTimeMillis() + 600000;
                    job.status = "wolne łącze – zwalniam pobieranie";
                    try { Thread.sleep(3000); } catch (InterruptedException e) { return "cancel"; }
                } else {
                    offlineUntil = System.currentTimeMillis() + OFFLINE_WAIT_MS;
                }
                continue;   // partii nie zaliczamy – spróbujemy jeszcze raz
            }
            if (slow * 4 > Math.max(attempted, 1)) slowUntil = System.currentTimeMillis() + 600000;
            neterr += slow;
            job.pos += batch.size();
            job.done += batch.size();
            job.cached += cache;
            job.failed += neterr + fail;
        }
        return "done";
    }

    // ------------------------------------------------------------------ zadania
    public Job baseJob() {
        List<TileGeo.Tile> t = new ArrayList<>(TileGeo.tilesFor(TileGeo.POLAND_BBOX, 6, BASE_ORTO_MAXZ, "orto", TileGeo::inPoland));
        t.addAll(TileGeo.tilesFor(TileGeo.POLAND_BBOX, 6, BASE_DEM_MAXZ, "dem", TileGeo::inPoland));
        if (tiles.topoCfg != null) t.addAll(TileGeo.tilesFor(TileGeo.POLAND_BBOX, 6, BASE_TOPO_MAXZ, "topo", TileGeo::inPoland));
        if (tiles.ready("lbl")) t.addAll(TileGeo.tilesFor(TileGeo.POLAND_BBOX, 6, BASE_TOPO_MAXZ, "lbl", TileGeo::inPoland));
        return new Job("base", "base", "Cała Polska – podkład", t, null);
    }

    public Job viewJob(double lat, double lon) {
        double[] bbox = TileGeo.bboxAround(lat, lon, VIEW_KM);
        List<TileGeo.Tile> t = new ArrayList<>(TileGeo.tilesFor(bbox, 12, VIEW_ORTO_MAXZ, "orto", null));
        t.addAll(TileGeo.tilesFor(bbox, 10, VIEW_DEM_MAXZ, "dem", null));
        if (tiles.topoCfg != null) t.addAll(TileGeo.tilesFor(bbox, 12, VIEW_ORTO_MAXZ, "topo", null));
        if (tiles.ready("lbl")) t.addAll(TileGeo.tilesFor(bbox, 12, VIEW_ORTO_MAXZ, "lbl", null));
        if (tiles.ready("adr")) t.addAll(TileGeo.tilesFor(bbox, 15, VIEW_ORTO_MAXZ, "adr", null));
        return new Job("view", "view", "Okolica ostatniego widoku", t, null);
    }

    public List<TileGeo.Tile> areaTiles(Map<String, Object> area) {
        double[] bbox = bboxOf(area.get("bbox"));
        int zmax = (int) Json.num(area.get("zmax"), 18);
        List<TileGeo.Tile> t = new ArrayList<>(TileGeo.tilesFor(bbox, 10, zmax, "orto", null));
        t.addAll(TileGeo.tilesFor(bbox, 10, Math.min(zmax, 15), "dem", null));
        if (tiles.topoCfg != null) t.addAll(TileGeo.tilesFor(bbox, 10, Math.min(zmax, 18), "topo", null));
        if (tiles.ready("lbl")) t.addAll(TileGeo.tilesFor(bbox, 10, Math.min(zmax, 18), "lbl", null));
        if (tiles.ready("adr")) t.addAll(TileGeo.tilesFor(bbox, 15, Math.min(zmax, 19), "adr", null));
        return t;
    }

    public Job areaJob(Map<String, Object> area) {
        String id = String.valueOf(area.get("id"));
        return new Job("area:" + id, "area", String.valueOf(area.get("name")), areaTiles(area), id);
    }

    static double[] bboxOf(Object o) {
        List<Object> l = Json.arr(o);
        double[] b = new double[4];
        for (int k = 0; k < 4 && k < l.size(); k++) b[k] = Json.num(l.get(k), 0);
        return b;
    }

    private void markArea(Job job) {
        List<Object> areas = settings.areas();
        for (Object o : areas) {
            Map<String, Object> a = Json.obj(o);
            if (String.valueOf(a.get("id")).equals(job.areaId)) {
                a.put("complete", job.failed == 0);
                a.put("failed", job.failed);
                a.put("checked", new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm", java.util.Locale.US).format(new java.util.Date()));
            }
        }
        settings.saveAreas(areas);
    }
}
