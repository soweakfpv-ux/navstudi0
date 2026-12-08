package pl.navstudi0.core;

import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import javax.xml.parsers.DocumentBuilderFactory;

/** Źródła kafelków, pobieranie z internetu i pamięć podręczna na dysku. */
public final class Tiles {
    public static final String UA = "Mozilla/5.0 (compatible; NavStudi0/0.7 Android; offline map cache)";
    static final String GUGIK_ORTO = "https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/%s"
            + "?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=Raster&STYLES="
            + "&FORMAT=image/jpeg&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX=%s";
    static final String TOPO_WMS = "https://mapy.geoportal.gov.pl/wss/service/pub/guest/kompozycja_BDOT10k_WMS/MapServer/WMSServer";

    public static final class Source {
        final String id, ext;
        final int maxz;
        final boolean prefetch;
        Source(String id, String ext, int maxz, boolean prefetch) { this.id = id; this.ext = ext; this.maxz = maxz; this.prefetch = prefetch; }
    }

    public static final Map<String, Source> SOURCES = new LinkedHashMap<>();
    static {
        SOURCES.put("orto", new Source("orto", "jpg", 20, true));
        SOURCES.put("sat", new Source("sat", "jpg", 19, false));
        SOURCES.put("topo", new Source("topo", "png", 19, true));
        SOURCES.put("dem", new Source("dem", "png", 15, true));
    }

    public static final class Result {
        public final byte[] data;
        public final String status;   // cache / net / neterr / slow / fail
        Result(byte[] d, String s) { data = d; status = s; }
    }

    final File cacheDir;
    final Settings settings;
    volatile Map<String, Object> topoCfg;
    private volatile long topoLastTry = 0;

    public Tiles(File cacheDir, Settings settings) {
        this.cacheDir = cacheDir;
        this.settings = settings;
        Object t = settings.get("topo");
        if (t instanceof Map) topoCfg = Json.obj(t);
    }

    // ------------------------------------------------------------------ adresy
    static String bbox3857(int z, int x, int y) {
        double origin = Math.PI * 6378137.0;
        double size = 2 * origin / Math.pow(2, z);
        double minx = -origin + x * size, maxy = origin - y * size;
        return String.format(Locale.US, "%.3f,%.3f,%.3f,%.3f", minx, maxy - size, minx + size, maxy);
    }

    static String bbox4326(int z, int x, int y) {
        double[] b = TileGeo.tileBounds(z, x, y);   // w, s, e, n
        return String.format(Locale.US, "%.7f,%.7f,%.7f,%.7f", b[1], b[0], b[3], b[2]);
    }

    /** Lista par (url, czy wolno pobierać masowo). url == null – źródło niedostępne. */
    List<Object[]> urls(String src, int z, int x, int y) {
        List<Object[]> out = new ArrayList<>();
        switch (src) {
            case "orto":
                out.add(new Object[]{String.format(GUGIK_ORTO, "HighResolution", bbox3857(z, x, y)), true});
                out.add(new Object[]{String.format(GUGIK_ORTO, "StandardResolution", bbox3857(z, x, y)), true});
                break;
            case "sat":
                out.add(new Object[]{"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/" + z + "/" + y + "/" + x, false});
                break;
            case "topo":
                out.add(new Object[]{topoUrl(z, x, y), true});
                out.add(new Object[]{"https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/" + z + "/" + y + "/" + x, false});
                break;
            case "dem":
                out.add(new Object[]{"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/" + z + "/" + x + "/" + y + ".png", true});
                break;
            default:
        }
        return out;
    }

    String topoUrl(int z, int x, int y) {
        Map<String, Object> cfg = topoCfg;
        if (cfg == null) return null;
        String crs = String.valueOf(cfg.get("crs"));
        String bbox = "EPSG:4326".equals(crs) ? bbox4326(z, x, y) : bbox3857(z, x, y);
        try {
            return TOPO_WMS + "?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS="
                    + URLEncoder.encode(String.valueOf(cfg.get("layers")), "UTF-8").replace("%2C", ",")
                    + "&STYLES=&FORMAT=" + URLEncoder.encode(String.valueOf(cfg.get("format")), "UTF-8")
                    + "&TRANSPARENT=FALSE&CRS=" + crs + "&WIDTH=256&HEIGHT=256&BBOX=" + bbox;
        } catch (IOException e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ HTTP
    public static final class HttpError extends IOException { public HttpError(String m) { super(m); } }

    /** Podmienialny dla testów sposób pobierania. */
    public interface Fetcher { byte[] get(String url, int timeoutMs) throws IOException; }
    public static volatile Fetcher fetcher = null;

    public static byte[] httpGet(String url, int timeoutMs) throws IOException {
        if (fetcher != null) return fetcher.get(url, timeoutMs);
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(timeoutMs);
        c.setReadTimeout(timeoutMs);
        c.setRequestProperty("User-Agent", UA);
        c.setRequestProperty("Accept", "*/*");
        c.setInstanceFollowRedirects(true);
        try {
            int code = c.getResponseCode();
            if (code >= 400) throw new HttpError("HTTP " + code);
            try (InputStream in = c.getInputStream()) { return readAll(in); }
        } finally {
            c.disconnect();
        }
    }

    public static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    static boolean isImage(byte[] d) {
        if (d == null || d.length < 8) return false;
        if ((d[0] & 0xff) == 0xff && (d[1] & 0xff) == 0xd8 && (d[2] & 0xff) == 0xff) return true;
        return (d[0] & 0xff) == 0x89 && d[1] == 'P' && d[2] == 'N' && d[3] == 'G';
    }

    static void writeAtomic(File f, byte[] data) throws IOException {
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("mkdir " + dir);
        File tmp = new File(f.getPath() + "." + Thread.currentThread().getId() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(data); }
        if (!tmp.renameTo(f)) {
            if (f.exists() && f.delete() && tmp.renameTo(f)) return;
            if (!f.exists()) throw new IOException("rename " + tmp);
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    // ------------------------------------------------------------------ kafelki
    public File tilePath(String src, int z, int x, int y) {
        return new File(cacheDir, src + "/" + z + "/" + x + "/" + y + "." + SOURCES.get(src).ext);
    }

    public Result get(String src, int z, int x, int y, boolean allowNetwork, boolean bulk) {
        File f = tilePath(src, z, x, y);
        if (f.isFile()) {
            try { return new Result(Files.readAllBytes(f.toPath()), "cache"); } catch (IOException ignored) { }
        }
        if (!allowNetwork) return new Result(null, "fail");
        if ("topo".equals(src) && topoCfg == null) maybeDiscoverTopo();
        boolean reachable = false, slow = false;
        for (Object[] u : urls(src, z, x, y)) {
            String url = (String) u[0];
            if (url == null || (bulk && !(Boolean) u[1])) continue;
            try {
                byte[] d = httpGet(url, timeoutMs);
                reachable = true;
                if (isImage(d)) {
                    try { writeAtomic(f, d); } catch (IOException ignored) { }
                    return new Result(d, "net");
                }
            } catch (HttpError e) {
                reachable = true;
            } catch (SocketTimeoutException e) {
                slow = true;                // łącze jest, ale wolne (np. hotspot)
            } catch (IOException e) {
                // brak połączenia, DNS
            }
        }
        return new Result(null, reachable ? "fail" : slow ? "slow" : "neterr");
    }

    /** Czas oczekiwania na kafelek (ms); na wolnym łączu Downloader podnosi go do 45 s. */
    public static volatile int timeoutMs = 20000;

    static final String[] PROBE_URLS = {"https://connectivitycheck.gstatic.com/generate_204",
            "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/0/0/0.png"};

    /** Czy jest jakikolwiek internet? Odróżnia brak sieci od wolnego łącza albo kłopotów jednego serwera map. */
    public static boolean probeOnline() {
        for (String u : PROBE_URLS) {
            try { httpGet(u, 8000); return true; }
            catch (HttpError e) { return true; }
            catch (IOException ignored) { }
        }
        return false;
    }

    // ------------------------------------------------------------------ mapa topograficzna
    void maybeDiscoverTopo() {
        long now = System.currentTimeMillis();
        if (now - topoLastTry > 60000) {
            topoLastTry = now;
            discoverTopo(10000);
        }
    }

    private static List<Element> kids(Element el, String name) {
        List<Element> out = new ArrayList<>();
        NodeList nl = el.getChildNodes();
        for (int k = 0; k < nl.getLength(); k++) {
            Node n = nl.item(k);
            if (n instanceof Element && localName(n).equals(name)) out.add((Element) n);
        }
        return out;
    }

    private static String localName(Node n) {
        String nm = n.getNodeName();
        int p = nm.indexOf(':');
        return p >= 0 ? nm.substring(p + 1) : nm;
    }

    private static void collect(Element el, Set<String> names, List<String> out) {
        if (names.contains(localName(el))) out.add(el.getTextContent().trim());
        NodeList nl = el.getChildNodes();
        for (int k = 0; k < nl.getLength(); k++) if (nl.item(k) instanceof Element) collect((Element) nl.item(k), names, out);
    }

    public synchronized boolean discoverTopo(int timeoutMs) {
        try {
            byte[] xml = httpGet(TOPO_WMS + "?SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0", timeoutMs);
            DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
            f.setNamespaceAware(false);
            Document doc = f.newDocumentBuilder().parse(new ByteArrayInputStream(xml));
            Element root = doc.getDocumentElement();
            List<Element> caps = kids(root, "Capability");
            if (caps.isEmpty()) return false;
            List<Element> layers = kids(caps.get(0), "Layer");
            if (layers.isEmpty()) return false;
            Element layer = layers.get(0);
            List<String> crsAll = new ArrayList<>();
            collect(root, new HashSet<>(java.util.Arrays.asList("CRS", "SRS")), crsAll);
            String crs = null;
            for (String c : new String[]{"EPSG:3857", "EPSG:102100", "EPSG:900913", "EPSG:4326"}) if (crsAll.contains(c)) { crs = c; break; }
            List<String> names = new ArrayList<>();
            for (Element n : kids(layer, "Name")) if (!n.getTextContent().trim().isEmpty()) names.add(n.getTextContent().trim());
            if (names.isEmpty()) {
                for (Element sub : kids(layer, "Layer")) for (Element n : kids(sub, "Name")) if (!n.getTextContent().trim().isEmpty()) names.add(n.getTextContent().trim());
                Collections.reverse(names);
            }
            List<String> formats = new ArrayList<>();
            collect(root, Collections.singleton("Format"), formats);
            String fmt = "image/png";
            for (String c : new String[]{"image/png", "image/png8", "image/jpeg"}) if (formats.contains(c)) { fmt = c; break; }
            if (names.isEmpty() || crs == null) return false;
            Map<String, Object> cfg = new LinkedHashMap<>();
            cfg.put("layers", String.join(",", names));
            cfg.put("crs", crs);
            cfg.put("format", fmt);
            topoCfg = cfg;
            settings.put("topo", cfg);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    // ------------------------------------------------------------------ statystyki
    public Map<String, Object> stats() {
        Map<String, Object> out = new LinkedHashMap<>();
        for (String src : SOURCES.keySet()) {
            long[] acc = new long[2];
            walk(new File(cacheDir, src), acc);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("tiles", acc[0]);
            m.put("mb", Math.round(acc[1] / 1048576.0 * 10) / 10.0);
            out.put(src, m);
        }
        return out;
    }

    private static void walk(File dir, long[] acc) {
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            if (f.isDirectory()) walk(f, acc);
            else if (!f.getName().endsWith(".tmp")) { acc[0]++; acc[1] += f.length(); }
        }
    }
}
