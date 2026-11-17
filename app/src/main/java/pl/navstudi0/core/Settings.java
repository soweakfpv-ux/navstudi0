package pl.navstudi0.core;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Trwałe dane serwera: settings.json i areas.json w katalogu danych aplikacji. */
public final class Settings {
    private final File settingsFile, areasFile;

    public Settings(File dataDir) {
        settingsFile = new File(dataDir, "settings.json");
        areasFile = new File(dataDir, "areas.json");
    }

    private static Object load(File f) {
        try { return Json.parse(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8)); }
        catch (IOException | RuntimeException e) { return null; }
    }

    private static void save(File f, Object o) {
        try { Tiles.writeAtomic(f, Json.stringify(o).getBytes(StandardCharsets.UTF_8)); } catch (IOException ignored) { }
    }

    public synchronized Object get(String key) { return Json.obj(load(settingsFile)).get(key); }

    public synchronized void put(String key, Object value) {
        Map<String, Object> m = new LinkedHashMap<>(Json.obj(load(settingsFile)));
        m.put(key, value);
        save(settingsFile, m);
    }

    public synchronized List<Object> areas() { return new ArrayList<>(Json.arr(load(areasFile))); }

    public synchronized void saveAreas(List<Object> areas) { save(areasFile, areas); }
}
