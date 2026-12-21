package pl.navstudi0.core;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lokalny serwer HTTP NavStudi0 – odpowiednik server.py:
 * aplikacja, kafelki z cache, kolejka pobierania, obszary offline, ekran pilota.
 */
public final class NavServer {
    /** Dostęp do plików aplikacji (assets na Androidzie, katalog na desktopie). */
    public interface Assets { byte[] read(String path) throws IOException; }

    static final String[] LIBS = {"maplibre-gl.js", "maplibre-gl.css", "qrcode.min.js"};
    static final Map<String, String> LIB_URLS = new LinkedHashMap<>();
    static {
        LIB_URLS.put("maplibre-gl.js", "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js");
        LIB_URLS.put("maplibre-gl.css", "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css");
        LIB_URLS.put("qrcode.min.js", "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js");
    }
    static final int MAX_PREFETCH_TILES = 60000;

    public final int port;
    public final boolean lan;
    private final Assets assets;
    private final File dataDir, libDir;
    public final Settings settings;
    public final Tiles tiles;
    public final Downloader dl;
    public final Radar radar = new Radar();
    private ServerSocket server;
    private final ExecutorService pool = Executors.newFixedThreadPool(24);
    private volatile Map<String, Object> pilot = new LinkedHashMap<>();
    private volatile boolean running = false;

    public NavServer(Assets assets, File dataDir, int port, boolean lan) {
        this.assets = assets;
        this.dataDir = dataDir;
        this.port = port;
        this.lan = lan;
        //noinspection ResultOfMethodCallIgnored
        dataDir.mkdirs();
        libDir = new File(dataDir, "lib");
        settings = new Settings(dataDir);
        tiles = new Tiles(new File(dataDir, "cache"), settings);
        dl = new Downloader(tiles, settings);
        pilot.put("ts", 0);
        pilot.put("off", true);
    }

    public synchronized void start() throws IOException {
        if (running) return;
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(lan ? "0.0.0.0" : "127.0.0.1", port), 64);
        running = true;
        Thread t = new Thread(() -> {
            while (running) {
                try {
                    Socket s = server.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    if (!running) return;
                }
            }
        }, "navstudi0-http");
        t.setDaemon(true);
        t.start();
        // automatyczne pobieranie: mapa topograficzna, obszary lotów, podkład Polski
        Thread jobs = new Thread(() -> {
            if (tiles.topoCfg == null) tiles.discoverTopo(15000);
            for (String ep : Tiles.WMS_EP.keySet()) if (!tiles.wmsCfg.containsKey(ep)) tiles.discoverWms(ep, 15000);
            for (Object o : settings.areas()) dl.enqueue(dl.areaJob(Json.obj(o)));
            dl.enqueue(dl.baseJob());
        }, "navstudi0-start");
        jobs.setDaemon(true);
        jobs.start();
    }

    public synchronized void stop() {
        running = false;
        try { if (server != null) server.close(); } catch (IOException ignored) { }
    }

    public boolean isRunning() { return running; }

    // ------------------------------------------------------------------ HTTP
    static final class Req {
        String method, path, query;
        Map<String, String> headers = new LinkedHashMap<>();
        byte[] body = new byte[0];
        boolean local;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 16384) throw new IOException("line too long");
        }
        if (c < 0 && b.size() == 0) return null;
        return b.toString("ISO-8859-1");
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(sock.getInputStream());
            OutputStream out = sock.getOutputStream();
            String line = readLine(in);
            if (line == null || line.isEmpty()) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            Req r = new Req();
            r.method = parts[0];
            String target = parts[1];
            int q = target.indexOf('?');
            r.path = java.net.URLDecoder.decode(q >= 0 ? target.substring(0, q) : target, "UTF-8");
            r.query = q >= 0 ? target.substring(q + 1) : "";
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) {
                int c = h.indexOf(':');
                if (c > 0) r.headers.put(h.substring(0, c).trim().toLowerCase(Locale.ROOT), h.substring(c + 1).trim());
            }
            int len = 0;
            try { len = Integer.parseInt(r.headers.getOrDefault("content-length", "0")); } catch (NumberFormatException ignored) { }
            if (len > 0) {
                if (len > 64 * 1024 * 1024) { send(out, 413, "text/plain", "too large".getBytes(), null); return; }
                byte[] body = new byte[len];
                int off = 0;
                while (off < len) { int n = in.read(body, off, len - off); if (n < 0) break; off += n; }
                r.body = body;
            }
            InetAddress a = sock.getInetAddress();
            r.local = a.isLoopbackAddress();
            route(r, out);
        } catch (IOException ignored) {
            // klient się rozłączył
        } catch (RuntimeException e) {
            // błąd w obsłudze – nie zabijamy serwera
        }
    }

    private static void send(OutputStream out, int code, String type, byte[] body, String cache) throws IOException {
        String reason = code == 200 ? "OK" : code == 404 ? "Not Found" : code == 403 ? "Forbidden" : code == 400 ? "Bad Request" : code == 409 ? "Conflict" : "Error";
        StringBuilder hb = new StringBuilder();
        hb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        hb.append("Content-Type: ").append(type).append("\r\n");
        hb.append("Content-Length: ").append(body.length).append("\r\n");
        hb.append("Cache-Control: ").append(cache != null ? cache : "no-store").append("\r\n");
        hb.append("Connection: close\r\n\r\n");
        out.write(hb.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    private static void json(OutputStream out, int code, Object o) throws IOException {
        send(out, code, "application/json; charset=utf-8", Json.stringify(o).getBytes(StandardCharsets.UTF_8), null);
    }

    private static Map<String, Object> err(String msg) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("error", msg);
        return m;
    }

    private static Map<String, Object> ok() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", true);
        return m;
    }

    static String mime(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    private void route(Req r, OutputStream out) throws IOException {
        String p = r.path;
        boolean remoteOk = p.equals("/pilot") || p.equals("/pilot.html") || (p.equals("/api/pilot") && r.method.equals("GET"));
        if (!r.local && !remoteOk) { send(out, 403, "text/plain; charset=utf-8", "Tylko ekran pilota: /pilot".getBytes(StandardCharsets.UTF_8), null); return; }

        if (r.method.equals("POST")) { post(r, out); return; }

        if (p.equals("/pilot") || p.equals("/pilot.html")) { staticFile("pilot.html", out, "no-cache"); return; }
        if (p.equals("/api/pilot")) {
            Map<String, Object> m = new LinkedHashMap<>(pilot);
            m.put("now", System.currentTimeMillis());
            json(out, 200, m);
            return;
        }
        if (p.startsWith("/tiles/")) { tile(p, out); return; }
        if (p.startsWith("/lib/")) { lib(p.substring(5), out); return; }
        if (p.equals("/api/jobs")) { json(out, 200, dl.status()); return; }
        if (p.equals("/api/areas")) { json(out, 200, settings.areas()); return; }
        if (p.equals("/api/stats")) { json(out, 200, tiles.stats()); return; }
        if (p.equals("/api/radar")) { json(out, 200, radar.snapshot()); return; }
        if (p.equals("/api/netinfo")) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("lan", lan);
            m.put("port", port);
            m.put("ips", lan ? lanIps() : new ArrayList<>());
            json(out, 200, m);
            return;
        }
        if (p.equals("/") || p.isEmpty()) p = "/index.html";
        if (p.contains("..")) { send(out, 400, "text/plain", new byte[0], null); return; }
        boolean fresh = p.equals("/index.html") || p.equals("/app.js") || p.equals("/app.css");
        staticFile(p.substring(1), out, fresh ? "no-cache" : "public, max-age=3600");
    }

    private void staticFile(String path, OutputStream out, String cache) throws IOException {
        byte[] d;
        try { d = assets.read(path); } catch (IOException e) { d = null; }
        if (d == null) { send(out, 404, "text/plain", "404".getBytes(), null); return; }
        send(out, 200, mime(path), d, cache);
    }

    private void tile(String p, OutputStream out) throws IOException {
        String[] parts = p.substring(1).split("/");
        if (parts.length != 5 || !Tiles.SOURCES.containsKey(parts[1])) { send(out, 404, "text/plain", new byte[0], null); return; }
        int z, x, y;
        try {
            z = Integer.parseInt(parts[2]);
            x = Integer.parseInt(parts[3]);
            y = Integer.parseInt(parts[4].split("\\.")[0]);
        } catch (NumberFormatException e) { send(out, 400, "text/plain", new byte[0], null); return; }
        if (z < 0 || z > Tiles.SOURCES.get(parts[1]).maxz) { send(out, 404, "text/plain", new byte[0], null); return; }
        Tiles.Result res = tiles.get(parts[1], z, x, y, System.currentTimeMillis() >= dl.offlineUntil, false);
        if (res.data == null) { send(out, 404, "text/plain", new byte[0], null); return; }
        boolean png = res.data[0] == (byte) 0x89;
        send(out, 200, png ? "image/png" : "image/jpeg", res.data, "public, max-age=86400");
    }

    private void lib(String name, OutputStream out) throws IOException {
        if (!LIB_URLS.containsKey(name)) { send(out, 404, "text/plain", new byte[0], null); return; }
        byte[] d = null;
        try { d = assets.read("lib/" + name); } catch (IOException ignored) { }
        File f = new File(libDir, name);
        if (d == null && f.isFile()) d = Files.readAllBytes(f.toPath());
        if (d == null) {
            try { d = Tiles.httpGet(LIB_URLS.get(name), 30000); Tiles.writeAtomic(f, d); } catch (IOException e) { d = null; }
        }
        if (d == null) { send(out, 404, "text/plain", new byte[0], null); return; }
        send(out, 200, mime(name), d, "public, max-age=86400");
    }

    // ------------------------------------------------------------------ POST
    private void post(Req r, OutputStream out) throws IOException {
        if (!r.local) { send(out, 403, "text/plain", new byte[0], null); return; }
        Map<String, Object> body;
        try { body = Json.obj(Json.parse(new String(r.body, StandardCharsets.UTF_8))); }
        catch (RuntimeException e) { json(out, 400, err("Niepoprawny JSON")); return; }
        try {
            switch (r.path) {
                case "/api/pilot":
                    pilot = new LinkedHashMap<>(body);
                    json(out, 200, ok());
                    return;
                case "/api/radar/sim": {
                    boolean on = Boolean.TRUE.equals(body.get("on"));
                    double lat = Json.num(body.get("lat"), Double.NaN), lon = Json.num(body.get("lon"), Double.NaN);
                    if (on && (Double.isNaN(lat) || Double.isNaN(lon))) { json(out, 400, err("Brak pozycji")); return; }
                    radar.sim(on, lat, lon);
                    Map<String, Object> m = ok();
                    m.put("sim", on);
                    json(out, 200, m);
                    return;
                }
                case "/api/auto": {
                    Object en = body.get("enabled");
                    dl.setAuto(!(en instanceof Boolean) || (Boolean) en);
                    Map<String, Object> m = ok();
                    m.put("auto", dl.isAuto());
                    json(out, 200, m);
                    return;
                }
                case "/api/view": {
                    double lat = Json.num(body.get("lat"), Double.NaN), lon = Json.num(body.get("lon"), Double.NaN);
                    if (Double.isNaN(lat) || Double.isNaN(lon)) { json(out, 400, err("Brak lub złe parametry")); return; }
                    dl.enqueue(dl.viewJob(lat, lon));
                    json(out, 200, ok());
                    return;
                }
                case "/api/prefetch": {
                    double[] bbox = Downloader.bboxOf(body.get("bbox"));
                    int zmin = (int) Json.num(body.get("zmin"), 10), zmax = (int) Json.num(body.get("zmax"), 16);
                    List<TileGeo.Tile> t = new ArrayList<>();
                    for (Object s : Json.arr(body.get("sources"))) {
                        Tiles.Source src = Tiles.SOURCES.get(String.valueOf(s));
                        if (src != null && src.prefetch && tiles.ready(src.id)) t.addAll(TileGeo.tilesFor(bbox, zmin, zmax, src.id, null));
                    }
                    if (t.isEmpty()) { json(out, 400, err("Nic do pobrania")); return; }
                    if (t.size() > MAX_PREFETCH_TILES) {
                        json(out, 400, err("Za dużo kafelków (" + t.size() + "). Zmniejsz obszar lub maks. zoom (limit " + MAX_PREFETCH_TILES + ")."));
                        return;
                    }
                    dl.enqueue(new Downloader.Job("manual", "manual", "Bieżący widok", t, null));
                    Map<String, Object> m = ok();
                    m.put("total", t.size());
                    json(out, 200, m);
                    return;
                }
                case "/api/cancel":
                    dl.cancel(body.get("key") == null ? null : String.valueOf(body.get("key")));
                    json(out, 200, ok());
                    return;
                case "/api/areas": {
                    double[] bbox = Downloader.bboxOf(body.get("bbox"));
                    int zmax = Math.max(12, Math.min((int) Json.num(body.get("zmax"), 18), 20));
                    Map<String, Object> area = new LinkedHashMap<>();
                    area.put("id", "a" + System.currentTimeMillis());
                    String name = body.get("name") == null ? "Obszar" : String.valueOf(body.get("name"));
                    area.put("name", name.length() > 60 ? name.substring(0, 60) : name);
                    List<Object> bl = new ArrayList<>();
                    for (double v : bbox) bl.add(v);
                    area.put("bbox", bl);
                    area.put("zmax", zmax);
                    area.put("created", new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new java.util.Date()));
                    area.put("complete", false);
                    int n = dl.areaTiles(area).size();
                    if (n > Downloader.AREA_MAX_TILES) { json(out, 400, err("Obszar za duży (" + n + " kafelków). Zmniejsz go lub obniż szczegółowość.")); return; }
                    area.put("total", n);
                    List<Object> areas = settings.areas();
                    areas.add(area);
                    settings.saveAreas(areas);
                    dl.enqueue(dl.areaJob(area));
                    json(out, 200, area);
                    return;
                }
                case "/api/areas/delete": {
                    String id = String.valueOf(body.get("id"));
                    List<Object> areas = settings.areas();
                    areas.removeIf(o -> String.valueOf(Json.obj(o).get("id")).equals(id));
                    settings.saveAreas(areas);
                    dl.cancel("area:" + id);
                    json(out, 200, ok());
                    return;
                }
                case "/api/areas/refresh": {
                    String id = String.valueOf(body.get("id"));
                    boolean found = false;
                    for (Object o : settings.areas()) {
                        Map<String, Object> a = Json.obj(o);
                        if (String.valueOf(a.get("id")).equals(id)) { dl.enqueue(dl.areaJob(a)); found = true; }
                    }
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("ok", found);
                    json(out, 200, m);
                    return;
                }
                default:
                    send(out, 404, "text/plain", new byte[0], null);
            }
        } catch (RuntimeException e) {
            json(out, 400, err("Brak lub złe parametry"));
        }
    }

    // ------------------------------------------------------------------ sieć lokalna
    public static List<String> lanIps() {
        List<String> ips = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a instanceof Inet4Address && !a.isLoopbackAddress() && !a.isLinkLocalAddress()) ips.add(a.getHostAddress());
                }
            }
        } catch (Exception ignored) { }
        Collections.sort(ips);
        return ips;
    }
}
