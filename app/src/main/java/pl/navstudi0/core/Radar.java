package pl.navstudi0.core;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Stan odbiornika Remote ID (ESP32 przez USB) – port logiki z server.py.
 * Odbiornik wysyła linie JSON: {"src":"hb"...}, {"src":"rid"...}.
 */
public final class Radar {
    static final int TRACK_MAX = 900;
    static final double CONTACT_KEEP = 900;
    static final String SIM_OWN = "60:60:1f:00:00:01", SIM_FOREIGN = "a4:c1:38:00:00:02";

    private final Map<String, Map<String, Object>> contacts = new LinkedHashMap<>();
    private String port, fw, error;
    private Map<String, Object> hb;
    private double hbTime;
    private volatile boolean sim;
    private double simLat, simLon, simT0;
    private Thread simThread;

    static double now() { return System.currentTimeMillis() / 1000.0; }

    static double distM(double lat1, double lon1, double lat2, double lon2) {
        double dy = (lat2 - lat1) * 111320.0;
        double dx = (lon2 - lon1) * 111320.0 * Math.cos(Math.toRadians((lat1 + lat2) / 2));
        return Math.hypot(dx, dy);
    }

    public synchronized void setPort(String p, String err) { port = p; error = err; }

    public boolean isSim() { return sim; }

    public void line(String raw) { line(raw, now()); }

    @SuppressWarnings("unchecked")
    public synchronized void line(String raw, double t) {
        if (raw == null) return;
        raw = raw.trim();
        if (!raw.startsWith("{")) return;
        Map<String, Object> msg;
        try { msg = Json.obj(Json.parse(raw)); } catch (RuntimeException e) { return; }
        if (msg == null) return;
        Object src = msg.get("src");
        if ("hb".equals(src) || "info".equals(src)) {
            hbTime = t;
            if (msg.get("fw") != null) fw = String.valueOf(msg.get("fw"));
            if ("hb".equals(src)) hb = msg;
            return;
        }
        if (!"rid".equals(src) && !"lora".equals(src)) return;
        Object key = msg.get("mac") != null ? msg.get("mac") : msg.get("id");
        if (key == null) return;
        Map<String, Object> c = contacts.get(String.valueOf(key));
        if (c == null) {
            c = new LinkedHashMap<>();
            c.put("first", t);
            c.put("track", new ArrayList<Object>());
            contacts.put(String.valueOf(key), c);
        }
        for (Map.Entry<String, Object> e : msg.entrySet()) if (!e.getKey().equals("track")) c.put(e.getKey(), e.getValue());
        c.put("t", t);
        if (msg.get("lat") != null && msg.get("lon") != null) {
            double lat = Json.num(msg.get("lat"), 0), lon = Json.num(msg.get("lon"), 0);
            c.put("tpos", t);
            List<Object> tr = (List<Object>) c.get("track");
            boolean add = tr.isEmpty();
            if (!add) {
                List<Object> last = (List<Object>) tr.get(tr.size() - 1);
                add = distM(Json.num(last.get(1), 0), Json.num(last.get(0), 0), lat, lon) > 3 || t - Json.num(last.get(2), 0) > 10;
            }
            if (add) {
                List<Object> pt = new ArrayList<>();
                pt.add(Math.round(lon * 1e7) / 1e7);
                pt.add(Math.round(lat * 1e7) / 1e7);
                pt.add(Math.round(t * 10) / 10.0);
                tr.add(pt);
                while (tr.size() > TRACK_MAX) tr.remove(0);
            }
        }
        for (Iterator<Map<String, Object>> it = contacts.values().iterator(); it.hasNext(); )
            if (t - Json.num(it.next().get("t"), 0) > CONTACT_KEEP) it.remove();
    }

    public synchronized double lastHb() { return hbTime; }

    public synchronized Map<String, Object> snapshot() {
        double t = now();
        boolean alive = t - hbTime < 3.5;
        Map<String, Object> st = new LinkedHashMap<>();
        st.put("connected", alive);
        st.put("port", port);
        st.put("fw", fw);
        st.put("hb", alive ? hb : null);
        st.put("error", error);
        st.put("sim", sim);
        st.put("lastHb", hbTime > 0 ? Math.round((t - hbTime) * 10) / 10.0 : null);
        List<Object> list = new ArrayList<>();
        for (Map.Entry<String, Map<String, Object>> e : contacts.entrySet()) {
            Map<String, Object> d = new LinkedHashMap<>(e.getValue());
            d.put("track", new ArrayList<>((List<?>) e.getValue().get("track")));
            d.put("key", e.getKey());
            d.put("age", Math.round((t - Json.num(e.getValue().get("t"), t)) * 10) / 10.0);
            if (e.getValue().get("tpos") != null) d.put("posAge", Math.round((t - Json.num(e.getValue().get("tpos"), t)) * 10) / 10.0);
            list.add(d);
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("status", st);
        m.put("contacts", list);
        m.put("now", t);
        return m;
    }

    // ------------------------------------------------------------------ tryb demonstracyjny
    public synchronized void sim(boolean on, double lat, double lon) {
        sim = on;
        if (on) {
            simLat = lat;
            simLon = lon;
            simT0 = now();
            port = "symulator";
            if (simThread == null) {
                simThread = new Thread(this::simLoop, "radar-sim");
                simThread.setDaemon(true);
                simThread.start();
            }
        } else {
            hbTime = 0;
            port = null;
            contacts.remove(SIM_OWN);
            contacts.remove(SIM_FOREIGN);
        }
    }

    private static String f7(double v) { return String.format(java.util.Locale.ROOT, "%.7f", v); }

    private void simLoop() {
        while (true) {
            try { Thread.sleep(500); } catch (InterruptedException e) { return; }
            if (!sim) continue;
            double t, lat0, lon0;
            synchronized (this) { t = now() - simT0; lat0 = simLat; lon0 = simLon; }
            double k = 1.0 / (111320.0 * Math.cos(Math.toRadians(lat0)));
            line("{\"src\":\"hb\",\"fw\":\"sim\",\"ch\":6,\"lock\":1,\"ble\":1,\"n\":2}");
            double a = t / 60.0 * 2 * Math.PI, e = 350 * Math.sin(a), n = 350 * Math.cos(a);
            long trk = Math.round((Math.toDegrees(a) + 90) % 360);
            line("{\"src\":\"rid\",\"mac\":\"" + SIM_OWN + "\",\"tr\":\"wb\",\"rssi\":-62,\"ch\":6,\"sn\":\"1581FSIM0000000OWN01\",\"idt\":1,\"uat\":2,"
                    + "\"op\":\"POLsimowner00001\",\"lat\":" + f7(lat0 + n / 111320.0) + ",\"lon\":" + f7(lon0 + e * k)
                    + ",\"st\":2,\"ht\":0,\"alt\":190.0,\"h\":80.0,\"spd\":36.6,\"vs\":0.0,\"trk\":" + trk
                    + ",\"oplat\":" + f7(lat0) + ",\"oplon\":" + f7(lon0) + ",\"cat\":1,\"cls\":1}");
            double s = (t % 240) - 120, e2 = -600 + 12 * (s + 120) * 0.7, n2 = -900 + 12 * (s + 120) * 0.7;
            if (e2 > -1000 && e2 < 1400)
                line("{\"src\":\"rid\",\"mac\":\"" + SIM_FOREIGN + "\",\"tr\":\"ble\",\"rssi\":-84,\"sn\":\"SIMOBCY0002\",\"idt\":1,\"uat\":2,"
                        + "\"op\":\"POLsimobcy000002\",\"lat\":" + f7(lat0 + n2 / 111320.0) + ",\"lon\":" + f7(lon0 + e2 * k)
                        + ",\"st\":2,\"ht\":0,\"h\":95.0,\"spd\":12.0,\"trk\":45,\"oplat\":" + f7(lat0 - 0.012) + ",\"oplon\":" + f7(lon0 - 0.008) + "}");
        }
    }
}
