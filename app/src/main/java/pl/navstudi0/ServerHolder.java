package pl.navstudi0;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;

import pl.navstudi0.core.NavServer;
import pl.navstudi0.core.Tiles;

/** Jeden serwer NavStudi0 na cały proces aplikacji. */
public final class ServerHolder {
    public static final int PORT = 8765;
    public static final String URL = "http://127.0.0.1:" + PORT + "/";
    private static NavServer server;

    private ServerHolder() { }

    public static synchronized NavServer get(Context ctx) {
        if (server == null) {
            Context app = ctx.getApplicationContext();
            final AssetManager am = app.getAssets();
            File data = app.getExternalFilesDir(null);
            if (data == null) data = app.getFilesDir();
            server = new NavServer(path -> {
                try (InputStream in = am.open("www/" + path)) {
                    return Tiles.readAll(in);
                } catch (FileNotFoundException e) {
                    return null;
                }
            }, data, PORT, true);
        }
        return server;
    }

    public static synchronized void ensureStarted(Context ctx) {
        try {
            get(ctx).start();
        } catch (IOException e) {
            Log.e("NavStudi0", "Nie można uruchomić serwera", e);
        }
    }
}
