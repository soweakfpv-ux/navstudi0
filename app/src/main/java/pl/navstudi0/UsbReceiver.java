package pl.navstudi0;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;

import pl.navstudi0.core.Radar;

/**
 * Odbiornik Remote ID (ESP32-S3, USB CDC-ACM) podłączony do tabletu przez USB-C (OTG).
 * Czyta linie JSON i przekazuje je do {@link Radar} w lokalnym serwerze.
 */
public final class UsbReceiver {
    static final int VID_ESPRESSIF = 0x303A;
    static final String ACTION_PERMISSION = "pl.navstudi0.USB_PERMISSION";
    private static final String TAG = "NavStudi0-USB";

    private final Context ctx;
    private final UsbManager usb;
    private final Radar radar;
    private UsbDevice device;
    private UsbDeviceConnection conn;
    private UsbInterface dataIf, commIf;
    private volatile boolean running;
    private Thread reader;
    private boolean registered;

    private final BroadcastReceiver events = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            String a = i.getAction();
            UsbDevice d = deviceFrom(i);
            if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(a)) {
                if (d != null && d.getVendorId() == VID_ESPRESSIF) request(d);
            } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(a)) {
                if (d != null && device != null && d.getDeviceName().equals(device.getDeviceName())) {
                    close();
                    radar.setPort(null, null);
                }
            } else if (ACTION_PERMISSION.equals(a)) {
                if (d != null && i.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) connect(d);
                else radar.setPort(null, "Brak zgody na dostęp do odbiornika USB");
            }
        }
    };

    public UsbReceiver(Context ctx, Radar radar) {
        this.ctx = ctx.getApplicationContext();
        this.usb = (UsbManager) ctx.getSystemService(Context.USB_SERVICE);
        this.radar = radar;
    }

    @SuppressWarnings("deprecation")
    static UsbDevice deviceFrom(Intent i) {
        if (Build.VERSION.SDK_INT >= 33) return i.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class);
        return i.getParcelableExtra(UsbManager.EXTRA_DEVICE);
    }

    public void start() {
        if (usb == null) return;
        if (!registered) {
            IntentFilter f = new IntentFilter();
            f.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
            f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
            f.addAction(ACTION_PERMISSION);
            if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(events, f, Context.RECEIVER_NOT_EXPORTED);
            else ctx.registerReceiver(events, f);
            registered = true;
        }
        scan();
    }

    public void stop() {
        if (registered) {
            try { ctx.unregisterReceiver(events); } catch (RuntimeException ignored) { }
            registered = false;
        }
        close();
    }

    /** Szuka podłączonego odbiornika (np. po uruchomieniu aplikacji z wpiętym kablem). */
    public void scan() {
        if (usb == null || running) return;
        for (UsbDevice d : usb.getDeviceList().values()) {
            if (d.getVendorId() == VID_ESPRESSIF) { request(d); return; }
        }
    }

    private void request(UsbDevice d) {
        if (usb.hasPermission(d)) { connect(d); return; }
        Intent i = new Intent(ACTION_PERMISSION).setPackage(ctx.getPackageName());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        usb.requestPermission(d, PendingIntent.getBroadcast(ctx, 0, i, flags));
    }

    private synchronized void connect(UsbDevice d) {
        if (running && device != null && device.getDeviceName().equals(d.getDeviceName())) return;
        close();
        UsbEndpoint in = null;
        dataIf = null;
        commIf = null;
        for (int k = 0; k < d.getInterfaceCount(); k++) {
            UsbInterface f = d.getInterface(k);
            if (f.getInterfaceClass() == UsbConstants.USB_CLASS_COMM && commIf == null) commIf = f;
            if (f.getInterfaceClass() == UsbConstants.USB_CLASS_CDC_DATA && dataIf == null) {
                for (int e = 0; e < f.getEndpointCount(); e++) {
                    UsbEndpoint ep = f.getEndpoint(e);
                    if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && ep.getDirection() == UsbConstants.USB_DIR_IN) { in = ep; dataIf = f; }
                }
            }
        }
        if (dataIf == null) { radar.setPort(null, "To urządzenie USB nie jest odbiornikiem NavStudi0"); return; }
        conn = usb.openDevice(d);
        if (conn == null) { radar.setPort(null, "Nie można otworzyć odbiornika USB"); return; }
        conn.claimInterface(dataIf, true);
        if (commIf != null) {
            conn.claimInterface(commIf, true);
            int ifc = commIf.getId();
            byte[] coding = {0x00, (byte) 0xC2, 0x01, 0x00, 0x00, 0x00, 0x08};  // 115200 8N1
            conn.controlTransfer(0x21, 0x20, 0, ifc, coding, coding.length, 500);   // SET_LINE_CODING
            conn.controlTransfer(0x21, 0x22, 0x03, ifc, null, 0, 500);             // DTR + RTS
        }
        device = d;
        String name = d.getProductName();
        radar.setPort("USB" + (name != null ? " · " + name : ""), null);
        running = true;
        final UsbEndpoint ep = in;
        final UsbDeviceConnection c = conn;
        reader = new Thread(() -> readLoop(c, ep), "usb-radar");
        reader.setDaemon(true);
        reader.start();
        Log.i(TAG, "Odbiornik podłączony: " + d.getDeviceName());
    }

    private void readLoop(UsbDeviceConnection c, UsbEndpoint ep) {
        byte[] buf = new byte[Math.max(512, ep.getMaxPacketSize() * 8)];
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        while (running) {
            int n = c.bulkTransfer(ep, buf, buf.length, 1000);
            if (n <= 0) continue;  // brak danych (timeout); odłączenie zgłasza system osobno
            for (int k = 0; k < n; k++) {
                byte b = buf[k];
                if (b == '\n') {
                    radar.line(new String(line.toByteArray(), StandardCharsets.UTF_8));
                    line.reset();
                } else if (line.size() < 4096) {
                    line.write(b);
                }
            }
        }
    }

    private synchronized void close() {
        running = false;
        if (reader != null) {
            try { reader.join(1500); } catch (InterruptedException ignored) { }
            reader = null;
        }
        if (conn != null) {
            try {
                if (dataIf != null) conn.releaseInterface(dataIf);
                if (commIf != null) conn.releaseInterface(commIf);
            } catch (RuntimeException ignored) { }
            conn.close();
            conn = null;
        }
        device = null;
    }
}
