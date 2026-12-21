package pl.navstudi0.core;

import java.util.ArrayList;
import java.util.List;

/** Geometria kafelków XYZ i obrys Polski do filtrowania podkładu. */
public final class TileGeo {
    private TileGeo() { }

    public static final class Tile {
        public final String src;
        public final int z, x, y;
        public Tile(String src, int z, int x, int y) { this.src = src; this.z = z; this.x = x; this.y = y; }
    }

    public interface Filter { boolean accept(int z, int x, int y); }

    public static int lon2x(double lon, int z) { return (int) Math.floor((lon + 180.0) / 360.0 * Math.pow(2, z)); }

    public static int lat2y(double lat, int z) {
        lat = Math.max(Math.min(lat, 85.0511), -85.0511);
        double r = Math.toRadians(lat);
        return (int) Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z));
    }

    /** [w, s, e, n] */
    public static double[] tileBounds(int z, int x, int y) {
        double n = Math.pow(2, z);
        double w = x / n * 360 - 180, e = (x + 1) / n * 360 - 180;
        double nl = Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))));
        double sl = Math.toDegrees(Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / n))));
        return new double[]{w, sl, e, nl};
    }

    static final double[][] POLAND = {
            {14.21, 53.94}, {14.60, 54.05}, {15.58, 54.19}, {16.85, 54.60}, {17.55, 54.77}, {18.33, 54.84},
            {18.82, 54.62}, {18.65, 54.40}, {19.45, 54.39}, {19.65, 54.46}, {20.50, 54.41}, {21.40, 54.33},
            {22.79, 54.37}, {23.35, 54.21}, {23.50, 53.95}, {23.92, 53.20}, {23.62, 52.60}, {23.18, 52.28},
            {23.65, 52.08}, {23.68, 51.60}, {24.14, 50.86}, {23.90, 50.42}, {23.43, 50.31}, {22.68, 49.57},
            {22.89, 49.00}, {22.00, 49.21}, {21.00, 49.40}, {20.30, 49.38}, {19.95, 49.18}, {19.45, 49.60},
            {18.85, 49.52}, {18.55, 49.92}, {18.00, 50.03}, {17.65, 50.27}, {16.90, 50.45}, {16.60, 50.10},
            {16.22, 50.42}, {16.30, 50.68}, {15.70, 50.74}, {14.82, 50.87}, {14.98, 51.38}, {14.72, 51.95},
            {14.56, 52.35}, {14.13, 52.85}, {14.42, 53.28}, {14.21, 53.94},
    };
    public static final double[] POLAND_BBOX = {14.0, 48.95, 24.25, 54.95};
    static final double BUFFER = 0.12;

    static boolean inside(double lon, double lat) {
        boolean in = false;
        for (int i = 0; i < POLAND.length - 1; i++) {
            double x1 = POLAND[i][0], y1 = POLAND[i][1], x2 = POLAND[i + 1][0], y2 = POLAND[i + 1][1];
            if ((y1 > lat) != (y2 > lat) && lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1) in = !in;
        }
        return in;
    }

    static boolean nearEdge(double lon, double lat) {
        double k = Math.cos(Math.toRadians(lat));
        for (int i = 0; i < POLAND.length - 1; i++) {
            double x1 = POLAND[i][0] * k, y1 = POLAND[i][1], x2 = POLAND[i + 1][0] * k, y2 = POLAND[i + 1][1];
            double px = lon * k, dx = x2 - x1, dy = y2 - y1;
            double den = dx * dx + dy * dy;
            double t = Math.max(0, Math.min(1, ((px - x1) * dx + (lat - y1) * dy) / (den == 0 ? 1 : den)));
            if (Math.hypot(px - (x1 + t * dx), lat - (y1 + t * dy)) < BUFFER) return true;
        }
        return false;
    }

    public static boolean inPoland(int z, int x, int y) {
        double[] b = tileBounds(z, x, y);
        double[][] pts = {{(b[0] + b[2]) / 2, (b[1] + b[3]) / 2}, {b[0], b[1]}, {b[0], b[3]}, {b[2], b[1]}, {b[2], b[3]}};
        for (double[] p : pts) if (inside(p[0], p[1])) return true;
        for (double[] p : POLAND) if (b[0] <= p[0] && p[0] <= b[2] && b[1] <= p[1] && p[1] <= b[3]) return true;
        for (double[] p : pts) if (nearEdge(p[0], p[1])) return true;
        return false;
    }

    public static List<Tile> tilesFor(double[] bbox, int zmin, int zmax, String src, Filter flt) {
        List<Tile> out = new ArrayList<>();
        Tiles.Source so = Tiles.SOURCES.get(src);
        for (int z = Math.max(zmin, so.minz); z <= Math.min(zmax, so.maxz); z++) {
            int x0 = lon2x(bbox[0], z), x1 = lon2x(bbox[2], z);
            int y0 = lat2y(bbox[3], z), y1 = lat2y(bbox[1], z);
            for (int x = x0; x <= x1; x++)
                for (int y = y0; y <= y1; y++)
                    if (flt == null || flt.accept(z, x, y)) out.add(new Tile(src, z, x, y));
        }
        return out;
    }

    public static double[] bboxAround(double lat, double lon, double km) {
        double dlat = km / 111.32;
        double dlon = km / (111.32 * Math.max(Math.cos(Math.toRadians(lat)), 0.1));
        return new double[]{lon - dlon, lat - dlat, lon + dlon, lat + dlat};
    }
}
