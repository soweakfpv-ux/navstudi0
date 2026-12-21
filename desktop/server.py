#!/usr/bin/env python3
"""
NavStudi0 – lokalny serwer.

* serwuje aplikację (index.html, app.js, app.css),
* pośredniczy w pobieraniu kafelków map i zapisuje je na dysku (folder cache/),
  dzięki czemu raz obejrzany lub pobrany obszar działa później bez internetu,
* pobiera i zapisuje lokalnie biblioteki JS (MapLibre, QR), żeby aplikacja
  startowała offline,
* w tle sam pobiera mapy: podkład całej Polski, Twoje obszary lotów
  w pełnej szczegółowości i okolicę ostatnio oglądanego miejsca.

Wymaga tylko Pythona 3.8+ (bez dodatkowych pakietów).
Uruchomienie:  python server.py      (opcjonalnie: --port 8765 --no-browser --local-only --no-radar)

Odbiornik Remote ID (ESP32, firmware z folderu firmware/) wykrywany jest sam po podłączeniu USB.
"""
import glob
import json
import math
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
import shutil
import socket
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urlparse

# Wersja .exe (PyInstaller) trzyma pliki obok programu, a nie w katalogu tymczasowym
ROOT = os.path.dirname(os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__))
CACHE = os.path.join(ROOT, "cache")
LIBDIR = os.path.join(ROOT, "lib")
UA = "Mozilla/5.0 (compatible; NavStudi0/0.4; offline map cache)"


# --------------------------------------------------------------------------
# Źródła kafelków
# --------------------------------------------------------------------------
def bbox3857(z, x, y):
    """Granice kafelka XYZ w EPSG:3857 (dla zapytań WMS)."""
    origin = math.pi * 6378137.0
    size = 2 * origin / (2 ** z)
    minx = -origin + x * size
    maxy = origin - y * size
    return f"{minx:.3f},{maxy - size:.3f},{minx + size:.3f},{maxy:.3f}"


GUGIK_ORTO = ("https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/{res}"
              "?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=Raster&STYLES="
              "&FORMAT=image/jpeg&CRS=EPSG:3857&WIDTH=256&HEIGHT=256&BBOX={bbox}")

# Mapa topograficzna GUGiK (BDOT10k + BDOO) – parametry WMS odczytywane automatycznie
TOPO_WMS = "https://mapy.geoportal.gov.pl/wss/service/pub/guest/kompozycja_BDOT10k_WMS/MapServer/WMSServer"
TOPO_CFG = None          # {"layers", "crs", "format"} – z GetCapabilities, zapamiętane w settings.json
_topo_last_try = 0


def bbox4326_wms13(z, x, y):
    w, s, e, n = tile_bounds(z, x, y)
    return f"{s:.7f},{w:.7f},{n:.7f},{e:.7f}"  # WMS 1.3.0 + EPSG:4326 = kolejność lat,lon


def topo_url(z, x, y):
    cfg = TOPO_CFG
    if not cfg:
        return None
    bbox = bbox4326_wms13(z, x, y) if cfg["crs"] == "EPSG:4326" else bbox3857(z, x, y)
    return (f"{TOPO_WMS}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS={quote(cfg['layers'], safe=',')}"
            f"&STYLES=&FORMAT={quote(cfg['format'])}&TRANSPARENT=FALSE&CRS={cfg['crs']}"
            f"&WIDTH=256&HEIGHT=256&BBOX={bbox}")


# Warstwy napisów (przezroczyste PNG nakładane na ortofotomapę / satelitę) – usługi WMS GUGiK.
# Nazwy warstw, układ i format odczytywane z GetCapabilities i zapamiętywane w settings.json ("wms").
WMS_EP = {
    # Państwowy Rejestr Nazw Geograficznych: miejscowości, części wsi, lasy, rzeki, wzniesienia
    "prng": {"url": "https://mapy.geoportal.gov.pl/wss/service/PZGiK/PRNG/WMS/GeographicalNames", "prefer": None},
    # Krajowa Integracja Numeracji Adresowej: ulice, place, numery porządkowe
    "kin": {"url": "https://integracja.gugik.gov.pl/cgi-bin/KrajowaIntegracjaNumeracjiAdresowej",
            "prefer": ["prg-ulice", "prg-place", "prg-adresy"]},
    # zapas: punkty adresowe INSPIRE
    "inspire_ad": {"url": "https://mapy.geoportal.gov.pl/wss/service/INSPIRE/Addresses", "prefer": None},
}
WMS_CFG = {}             # id -> {"layers", "crs", "format"}
_wms_last_try = {}
SRC_EPS = {"lbl": ["prng"], "adr": ["kin", "inspire_ad"]}


def wms_url(ep, z, x, y):
    cfg = WMS_CFG.get(ep)
    if not cfg:
        return None
    bbox = bbox4326_wms13(z, x, y) if cfg["crs"] == "EPSG:4326" else bbox3857(z, x, y)
    sep = "&" if "?" in WMS_EP[ep]["url"] else "?"
    return (f"{WMS_EP[ep]['url']}{sep}SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS={quote(cfg['layers'], safe=',')}"
            f"&STYLES=&FORMAT={quote(cfg['format'])}&TRANSPARENT=TRUE&CRS={cfg['crs']}"
            f"&WIDTH=256&HEIGHT=256&BBOX={bbox}")


def esri_ref(name):
    return lambda z, x, y: f"https://server.arcgisonline.com/ArcGIS/rest/services/Reference/{name}/MapServer/tile/{z}/{y}/{x}"


# każde źródło: lista (funkcja URL, czy wolno używać przy pobieraniu masowym)
SOURCES = {
    # Ortofotomapa GUGiK – najpierw wysoka rozdzielczość, w razie błędu standardowa
    "orto": {
        "ext": "jpg", "maxz": 20, "prefetch": True,
        "urls": [
            (lambda z, x, y: GUGIK_ORTO.format(res="HighResolution", bbox=bbox3857(z, x, y)), True),
            (lambda z, x, y: GUGIK_ORTO.format(res="StandardResolution", bbox=bbox3857(z, x, y)), True),
        ],
    },
    # Zdjęcia satelitarne Esri – licencja nie pozwala na masowe pobieranie,
    # więc zapisujemy tylko to, co faktycznie oglądasz.
    "sat": {
        "ext": "jpg", "maxz": 19, "prefetch": False,
        "urls": [(lambda z, x, y:
                  f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", False)],
    },
    # Mapa topograficzna GUGiK (darmowa, można pobierać na zapas); zapasowo Esri Topo – tylko podczas oglądania
    "topo": {
        "ext": "png", "maxz": 19, "prefetch": True,
        "urls": [
            (topo_url, True),
            (lambda z, x, y:
             f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", False),
        ],
    },
    # Napisy: nazwy geograficzne (GUGiK PRNG); zapasowo Esri – tylko podczas oglądania
    "lbl": {
        "ext": "png", "maxz": 19, "minz": 6, "prefetch": True,
        "urls": [(lambda z, x, y: wms_url("prng", z, x, y), True), (esri_ref("World_Boundaries_and_Places"), False)],
    },
    # Napisy: ulice i numery domów (GUGiK) – od przybliżenia 15
    "adr": {
        "ext": "png", "maxz": 20, "minz": 15, "prefetch": True,
        "urls": [(lambda z, x, y: wms_url("kin", z, x, y), True), (lambda z, x, y: wms_url("inspire_ad", z, x, y), True)],
    },
    # Drogi z opisami (Esri) – licencja: tylko to, co oglądasz
    "roads": {
        "ext": "png", "maxz": 19, "prefetch": False,
        "urls": [(esri_ref("World_Transportation"), False)],
    },
    # Model wysokości (Terrarium, AWS Open Data) – do widoku 3D i wysokości terenu
    "dem": {
        "ext": "png", "maxz": 15, "prefetch": True,
        "urls": [(lambda z, x, y:
                  f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", True)],
    },
}

LIBS = {
    "maplibre-gl.js": "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js",
    "maplibre-gl.css": "https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css",
    "qrcode.min.js": "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js",
}

MAX_PREFETCH_TILES = 60000


NET = {"timeout": 20}   # s; na wolnym łączu (np. hotspot) rośnie do 45


def http_get(url, timeout=None):
    timeout = timeout or NET["timeout"]
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def is_image(data):
    return data[:3] == b"\xff\xd8\xff" or data[:8] == b"\x89PNG\r\n\x1a\n"


def write_atomic(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{threading.get_ident()}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)

def tile_path(src, z, x, y):
    return os.path.join(CACHE, src, str(z), str(x), f"{y}.{SOURCES[src]['ext']}")


def get_tile(src, z, x, y, allow_network=True, bulk=False):
    """Zwraca (bytes | None, status): cache / net / neterr (brak internetu) / slow (przekroczony czas) / fail.
    bulk=True – pobieranie masowe: tylko źródła, których licencja na to pozwala."""
    path = tile_path(src, z, x, y)
    if os.path.exists(path):
        with open(path, "rb") as f:
            return f.read(), "cache"
    if not allow_network:
        return None, "fail"
    reachable = slow = False
    if src == "topo" and not TOPO_CFG:
        maybe_discover_topo()
    for ep in SRC_EPS.get(src, ()):
        if ep not in WMS_CFG:
            maybe_discover_wms(ep)
    for make_url, bulk_ok in SOURCES[src]["urls"]:
        if bulk and not bulk_ok:
            continue
        url = make_url(z, x, y)
        if not url:
            continue
        try:
            data = http_get(url)
            reachable = True
            if is_image(data):
                write_atomic(path, data)
                return data, "net"
        except urllib.error.HTTPError:
            reachable = True
        except (socket.timeout, TimeoutError):
            slow = True
        except urllib.error.URLError as e:  # DNS, brak trasy, odmowa połączenia…
            if isinstance(e.reason, (socket.timeout, TimeoutError)):
                slow = True
        except Exception:
            pass
    status = "fail" if reachable else ("slow" if slow else "neterr")
    return None, status


PROBE_URLS = ("https://connectivitycheck.gstatic.com/generate_204",
              "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/0/0/0.png")


def probe_online():
    """Czy jest jakikolwiek internet? Odróżnia brak sieci od wolnego łącza albo kłopotów jednego serwera map."""
    for u in PROBE_URLS:
        try:
            http_get(u, timeout=8)
            return True
        except urllib.error.HTTPError:
            return True
        except Exception:
            continue
    return False


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def parse_caps(xml, prefer=None):
    """Z GetCapabilities WMS: {"layers", "crs", "format"} albo None.
    prefer – lista nazw warstw, których użyć, jeśli serwer je ma (w tej kolejności, od spodu)."""
    root = ET.fromstring(xml)
    kids = lambda el, name: [c for c in el if _local(c.tag) == name]
    cap = next(iter(kids(root, "Capability")), None)
    layer = next(iter(kids(cap, "Layer")), None) if cap is not None else None
    if layer is None:
        return None
    crs_all = {(c.text or "").strip() for c in root.iter() if _local(c.tag) in ("CRS", "SRS")}
    crs = next((c for c in ("EPSG:3857", "EPSG:102100", "EPSG:900913", "EPSG:4326") if c in crs_all), None)
    names = []
    if prefer:
        all_names = {(n.text or "").strip() for n in layer.iter() if _local(n.tag) == "Name"}
        names = [n for n in prefer if n in all_names]
    if not names:
        names = [n.text.strip() for n in kids(layer, "Name") if n.text]
    if not names:  # korzeń bez nazwy – bierzemy grupy pierwszego poziomu (od spodu do góry)
        names = [n.text.strip() for sub in kids(layer, "Layer") for n in kids(sub, "Name") if n.text][::-1]
    formats = [(f.text or "").strip() for f in root.iter() if _local(f.tag) == "Format"]
    fmt = next((f for f in ("image/png", "image/png8", "image/jpeg") if f in formats), "image/png")
    if not names or not crs:
        return None
    return {"layers": ",".join(names), "crs": crs, "format": fmt}


def discover_topo(timeout=15):
    """Odczytuje z GetCapabilities nazwy warstw, układ i format mapy topograficznej."""
    global TOPO_CFG
    try:
        cfg = parse_caps(http_get(TOPO_WMS + "?SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0", timeout))
    except Exception as e:
        print(f"  ! mapa topograficzna: brak dostępu do GetCapabilities ({e})")
        return False
    if not cfg:
        print("  ! mapa topograficzna: nie rozpoznano warstw / układu")
        return False
    TOPO_CFG = cfg
    s = load_json(SETTINGS_FILE, {})
    s["topo"] = TOPO_CFG
    save_json(SETTINGS_FILE, s)
    print(f"  mapa topograficzna: {len(cfg['layers'].split(','))} warstw, {cfg['crs']}")
    return True


def discover_wms(ep, timeout=15):
    """Odczytuje parametry jednej z usług napisów (WMS_EP)."""
    url = WMS_EP[ep]["url"]
    sep = "&" if "?" in url else "?"
    try:
        cfg = parse_caps(http_get(url + sep + "SERVICE=WMS&REQUEST=GetCapabilities&VERSION=1.3.0", timeout),
                         WMS_EP[ep]["prefer"])
    except Exception as e:
        print(f"  ! napisy ({ep}): brak dostępu do GetCapabilities ({e})")
        return False
    if not cfg:
        print(f"  ! napisy ({ep}): nie rozpoznano warstw / układu")
        return False
    if cfg["format"] == "image/jpeg":   # napisy muszą mieć przezroczystość
        cfg["format"] = "image/png"
    WMS_CFG[ep] = cfg
    s = load_json(SETTINGS_FILE, {})
    s.setdefault("wms", {})[ep] = cfg
    save_json(SETTINGS_FILE, s)
    print(f"  napisy ({ep}): {cfg['layers']} · {cfg['crs']}")
    return True


def maybe_discover_wms(ep):
    if time.time() - _wms_last_try.get(ep, 0) > 60:
        _wms_last_try[ep] = time.time()
        discover_wms(ep, timeout=10)


def src_ready(src):
    """Czy źródło da się pobierać masowo (zna parametry usługi)?"""
    if src == "topo":
        return bool(TOPO_CFG)
    if src in SRC_EPS:
        return any(ep in WMS_CFG for ep in SRC_EPS[src])
    return True


def maybe_discover_topo():
    global _topo_last_try
    if time.time() - _topo_last_try > 60:
        _topo_last_try = time.time()
        discover_topo(timeout=10)


# --------------------------------------------------------------------------
# Geometria kafelków i granica Polski
# --------------------------------------------------------------------------
def lon2x(lon, z):
    return int(math.floor((lon + 180.0) / 360.0 * 2 ** z))


def lat2y(lat, z):
    lat = max(min(lat, 85.0511), -85.0511)
    r = math.radians(lat)
    return int(math.floor((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * 2 ** z))


def tile_bounds(z, x, y):
    n = 2 ** z
    w = x / n * 360 - 180
    e = (x + 1) / n * 360 - 180
    nlat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    slat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    return w, slat, e, nlat


# Uproszczony obrys Polski (lon, lat) – z buforem ~10 km wystarcza do filtrowania kafelków
POLAND = [
    (14.21, 53.94), (14.60, 54.05), (15.58, 54.19), (16.85, 54.60), (17.55, 54.77), (18.33, 54.84),
    (18.82, 54.62), (18.65, 54.40), (19.45, 54.39), (19.65, 54.46), (20.50, 54.41), (21.40, 54.33),
    (22.79, 54.37), (23.35, 54.21), (23.50, 53.95), (23.92, 53.20), (23.62, 52.60), (23.18, 52.28),
    (23.65, 52.08), (23.68, 51.60), (24.14, 50.86), (23.90, 50.42), (23.43, 50.31), (22.68, 49.57),
    (22.89, 49.00), (22.00, 49.21), (21.00, 49.40), (20.30, 49.38), (19.95, 49.18), (19.45, 49.60),
    (18.85, 49.52), (18.55, 49.92), (18.00, 50.03), (17.65, 50.27), (16.90, 50.45), (16.60, 50.10),
    (16.22, 50.42), (16.30, 50.68), (15.70, 50.74), (14.82, 50.87), (14.98, 51.38), (14.72, 51.95),
    (14.56, 52.35), (14.13, 52.85), (14.42, 53.28), (14.21, 53.94),
]
POLAND_BBOX = (14.0, 48.95, 24.25, 54.95)
BUFFER_DEG = 0.12


def _inside(lon, lat, poly):
    inside = False
    for i in range(len(poly) - 1):
        x1, y1 = poly[i]
        x2, y2 = poly[i + 1]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def _near_edge(lon, lat, poly, buf):
    k = math.cos(math.radians(lat))
    for i in range(len(poly) - 1):
        x1, y1 = poly[i][0] * k, poly[i][1]
        x2, y2 = poly[i + 1][0] * k, poly[i + 1][1]
        px, py = lon * k, lat
        dx, dy = x2 - x1, y2 - y1
        t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy or 1)))
        if math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)) < buf:
            return True
    return False


def tile_in_poland(z, x, y):
    w, s, e, n = tile_bounds(z, x, y)
    pts = [((w + e) / 2, (s + n) / 2), (w, s), (w, n), (e, s), (e, n)]
    if any(_inside(lo, la, POLAND) for lo, la in pts):
        return True
    # kafelek większy niż Polska lub zawierający jej fragment
    if any(w <= lo <= e and s <= la <= n for lo, la in POLAND):
        return True
    return any(_near_edge(lo, la, POLAND, BUFFER_DEG) for lo, la in pts)


def tiles_for(bbox, zmin, zmax, src, flt=None):
    w, s, e, n = bbox
    out = []
    for z in range(max(zmin, SOURCES[src].get("minz", 0)), min(zmax, SOURCES[src]["maxz"]) + 1):
        x0, x1 = lon2x(w, z), lon2x(e, z)
        y0, y1 = lat2y(n, z), lat2y(s, z)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                if flt is None or flt(z, x, y):
                    out.append((src, z, x, y))
    return out


def bbox_around(lat, lon, km):
    dlat = km / 111.32
    dlon = km / (111.32 * max(math.cos(math.radians(lat)), 0.1))
    return [lon - dlon, lat - dlat, lon + dlon, lat + dlat]


# --------------------------------------------------------------------------
# Kolejka pobierania w tle
# --------------------------------------------------------------------------
PRIORITY = {"manual": 0, "view": 1, "area": 2, "base": 3}
BASE_ORTO_MAXZ, BASE_DEM_MAXZ, BASE_TOPO_MAXZ = 13, 11, 12
VIEW_KM, VIEW_ORTO_MAXZ, VIEW_DEM_MAXZ = 5, 17, 14
AREA_MAX_TILES = 400000
WORKERS = 4
BATCH = 48
OFFLINE_WAIT = 60


class Job:
    def __init__(self, key, kind, name, tiles, area_id=None):
        self.key, self.kind, self.name, self.tiles = key, kind, name, tiles
        self.area_id = area_id
        self.pos = 0
        self.done = self.cached = self.failed = 0
        self.cancel = False
        self.status = "w kolejce"

    @property
    def total(self):
        return len(self.tiles)

    def info(self):
        return {"key": self.key, "kind": self.kind, "name": self.name, "total": self.total, "done": self.done,
                "cached": self.cached, "failed": self.failed, "status": self.status,
                "pct": round(self.done / self.total * 100, 1) if self.total else 100}


class Downloader:
    def __init__(self):
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.pending = []
        self.current = None
        self.finished = []          # ostatnie zakończone (do podglądu)
        self.auto = load_json(SETTINGS_FILE, {}).get("auto", True)
        self.offline_until = 0
        self.slow_until = 0         # wolne łącze: mniejsze partie i dłuższy czas oczekiwania
        threading.Thread(target=self._loop, daemon=True).start()

    # --- zarządzanie kolejką ---
    def enqueue(self, job):
        with self.lock:
            self.pending = [j for j in self.pending if j.key != job.key]
            if self.current and self.current.key == job.key:
                self.current.cancel = True
            self.pending.append(job)
            self.pending.sort(key=lambda j: PRIORITY[j.kind])
        self.wake.set()

    def cancel(self, key=None):
        with self.lock:
            if self.current and (key is None or self.current.key == key):
                self.current.cancel = True
            if key is not None:
                self.pending = [j for j in self.pending if j.key != key]

    def set_auto(self, on):
        self.auto = bool(on)
        s = load_json(SETTINGS_FILE, {})
        s["auto"] = self.auto
        save_json(SETTINGS_FILE, s)
        self.wake.set()

    def status(self):
        with self.lock:
            return {
                "auto": self.auto,
                "offline": time.time() < self.offline_until,
                "slow": time.time() < self.slow_until,
                "current": self.current.info() if self.current else None,
                "pending": [j.info() for j in self.pending],
                "finished": self.finished[-5:],
            }

    # --- pętla robocza ---
    def _next(self):
        with self.lock:
            if not self.pending:
                return None
            # zadania ręczne zawsze, automatyczne tylko gdy włączone
            for j in self.pending:
                if j.kind == "manual" or self.auto:
                    self.pending.remove(j)
                    self.current = j
                    return j
            return None

    def _higher_waiting(self, job):
        with self.lock:
            return any(PRIORITY[j.kind] < PRIORITY[job.kind] and (j.kind == "manual" or self.auto)
                       for j in self.pending)

    def _loop(self):
        pool = ThreadPoolExecutor(max_workers=WORKERS)
        while True:
            job = self._next()
            if not job:
                self.wake.wait(2)
                self.wake.clear()
                continue
            result = self._run(job, pool)
            with self.lock:
                self.current = None
                if result == "requeue":
                    self.pending.append(job)
                    self.pending.sort(key=lambda j: PRIORITY[j.kind])
                elif result == "done":
                    job.status = "gotowe" if not job.failed else f"gotowe, błędy: {job.failed}"
                    self.finished.append(job.info())
                    if job.kind == "area":
                        mark_area(job.area_id, job)

    def _run(self, job, pool):
        def one(t):
            src, z, x, y = t
            if os.path.exists(tile_path(src, z, x, y)):
                return "cache"
            return get_tile(src, z, x, y, bulk=True)[1]

        while job.pos < job.total:
            if job.cancel:
                job.status = "przerwane"
                return "cancel"
            if job.kind != "manual" and not self.auto:
                job.status = "wstrzymane"
                return "requeue"
            if self._higher_waiting(job):
                job.status = "wstrzymane (pierwszeństwo)"
                return "requeue"
            wait = self.offline_until - time.time()
            if wait > 0:
                job.status = f"brak internetu – ponowię za {int(wait)} s"
                time.sleep(min(wait, 2))
                continue
            slow_mode = time.time() < self.slow_until
            NET["timeout"] = 45 if slow_mode else 20
            job.status = "pobieranie (wolne łącze)" if slow_mode else "pobieranie"
            batch = job.tiles[job.pos:job.pos + (8 if slow_mode else BATCH)]
            results = list(pool.map(one, batch))
            bad = results.count("neterr") + results.count("slow")
            attempted = len(results) - results.count("cache")
            if attempted and bad == attempted and attempted >= min(8, len(batch)):
                # nic nie przyszło: sprawdzamy, czy to brak internetu, czy tylko wolne łącze / jeden serwer
                if probe_online():
                    self.slow_until = time.time() + 600
                    job.status = "wolne łącze – zwalniam pobieranie"
                    time.sleep(3)
                else:
                    self.offline_until = time.time() + OFFLINE_WAIT
                continue  # partii nie zaliczamy – spróbujemy jeszcze raz
            if results.count("slow") * 4 > max(attempted, 1):
                self.slow_until = time.time() + 600
            job.pos += len(batch)
            job.done += len(batch)
            job.cached += results.count("cache")
            job.failed += bad + results.count("fail")
        return "done"


# --------------------------------------------------------------------------
# Trwałe dane: ustawienia i obszary lotów
# --------------------------------------------------------------------------
SETTINGS_FILE = os.path.join(ROOT, "settings.json")
AREAS_FILE = os.path.join(ROOT, "areas.json")
AREAS_LOCK = threading.Lock()


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_json(path, obj):
    write_atomic(path, json.dumps(obj, ensure_ascii=False, indent=1).encode("utf-8"))


def area_tiles(area):
    zmax = int(area["zmax"])
    tiles = tiles_for(area["bbox"], 10, zmax, "orto") + tiles_for(area["bbox"], 10, min(zmax, 15), "dem")
    if TOPO_CFG:
        tiles += tiles_for(area["bbox"], 10, min(zmax, 18), "topo")
    if src_ready("lbl"):
        tiles += tiles_for(area["bbox"], 10, min(zmax, 18), "lbl")
    if src_ready("adr"):
        tiles += tiles_for(area["bbox"], 15, min(zmax, 19), "adr")
    return tiles


def area_job(area):
    return Job(f"area:{area['id']}", "area", area["name"], area_tiles(area), area["id"])


def mark_area(area_id, job):
    with AREAS_LOCK:
        areas = load_json(AREAS_FILE, [])
        for a in areas:
            if a["id"] == area_id:
                a["complete"] = job.failed == 0
                a["failed"] = job.failed
                a["checked"] = time.strftime("%Y-%m-%d %H:%M")
        save_json(AREAS_FILE, areas)


def base_job():
    tiles = (tiles_for(POLAND_BBOX, 6, BASE_ORTO_MAXZ, "orto", tile_in_poland) +
             tiles_for(POLAND_BBOX, 6, BASE_DEM_MAXZ, "dem", tile_in_poland))
    if TOPO_CFG:
        tiles += tiles_for(POLAND_BBOX, 6, BASE_TOPO_MAXZ, "topo", tile_in_poland)
    if src_ready("lbl"):
        tiles += tiles_for(POLAND_BBOX, 6, BASE_TOPO_MAXZ, "lbl", tile_in_poland)
    return Job("base", "base", "Cała Polska – podkład", tiles)


def view_job(lat, lon):
    bbox = bbox_around(lat, lon, VIEW_KM)
    tiles = tiles_for(bbox, 12, VIEW_ORTO_MAXZ, "orto") + tiles_for(bbox, 10, VIEW_DEM_MAXZ, "dem")
    if TOPO_CFG:
        tiles += tiles_for(bbox, 12, VIEW_ORTO_MAXZ, "topo")
    if src_ready("lbl"):
        tiles += tiles_for(bbox, 12, VIEW_ORTO_MAXZ, "lbl")
    if src_ready("adr"):
        tiles += tiles_for(bbox, 15, VIEW_ORTO_MAXZ, "adr")
    return Job("view", "view", "Okolica ostatniego widoku", tiles)


DL = None  # tworzony w main()
LAN = True            # czy serwer słucha w sieci lokalnej (ekran pilota)
PORT = 8765
PILOT = {"ts": 0, "off": True}
PILOT_LOCK = threading.Lock()
REMOTE_ALLOWED = ("/pilot", "/pilot.html", "/api/pilot")


def lan_ips():
    ips = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    for target in ("10.255.255.255", "192.168.255.255", "172.31.255.255", "8.8.8.8"):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect((target, 1))   # nic nie jest wysyłane – tylko wybór interfejsu
            ips.add(s.getsockname()[0])
            s.close()
        except OSError:
            pass
    return sorted(ip for ip in ips if not ip.startswith(("127.", "0.", "169.254.")))


def cache_stats():
    out = {}
    for src in SOURCES:
        count, size = 0, 0
        base = os.path.join(CACHE, src)
        for dirpath, _, files in os.walk(base):
            for fn in files:
                if not fn.endswith(".tmp"):
                    count += 1
                    size += os.path.getsize(os.path.join(dirpath, fn))
        out[src] = {"tiles": count, "mb": round(size / 1048576, 1)}
    return out


def ensure_libs():
    os.makedirs(LIBDIR, exist_ok=True)
    missing = []
    for name, url in LIBS.items():
        path = os.path.join(LIBDIR, name)
        if os.path.exists(path):
            continue
        try:
            write_atomic(path, http_get(url, timeout=30))
            print(f"  pobrano bibliotekę {name}")
        except Exception as e:
            missing.append(name)
            print(f"  ! nie udało się pobrać {name}: {e}")
    return missing


# --------------------------------------------------------------------------
# Odbiornik Remote ID (ESP32 przez USB) – linie JSON z firmware NavStudi0
# --------------------------------------------------------------------------
RADAR_LOCK = threading.Lock()
RADAR = {"port": None, "fw": None, "hb": None, "hbTime": 0.0, "error": None, "sim": False}
CONTACTS = {}           # mac -> ostatni stan drona
TRACK_MAX = 900         # ok. 15 min śladu przy 1 Hz
CONTACT_KEEP = 900      # s – po tym czasie kontakt znika z listy


def _dist_m(lat1, lon1, lat2, lon2):
    dy = (lat2 - lat1) * 111320.0
    dx = (lon2 - lon1) * 111320.0 * math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot(dx, dy)


def radar_line(raw, now=None):
    """Jedna linia z odbiornika (bytes albo str)."""
    now = now or time.time()
    try:
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", "replace")
        raw = raw.strip()
        if not raw.startswith("{"):
            return
        msg = json.loads(raw)
    except ValueError:
        return
    src = msg.get("src")
    with RADAR_LOCK:
        if src in ("hb", "info"):
            RADAR["hbTime"] = now
            if msg.get("fw"):
                RADAR["fw"] = msg["fw"]
            if src == "hb":
                RADAR["hb"] = msg
            return
        if src not in ("rid", "lora") or not msg.get("mac") and not msg.get("id"):
            return
        key = msg.get("mac") or msg.get("id")
        c = CONTACTS.get(key)
        if c is None:
            c = CONTACTS[key] = {"first": now, "track": []}
        c.update({k: v for k, v in msg.items() if k != "track"})
        c["t"] = now
        if "lat" in msg and "lon" in msg:
            c["tpos"] = now
            tr = c["track"]
            if not tr or _dist_m(tr[-1][1], tr[-1][0], msg["lat"], msg["lon"]) > 3 or now - tr[-1][2] > 10:
                tr.append([round(msg["lon"], 7), round(msg["lat"], 7), round(now, 1)])
                del tr[:-TRACK_MAX]
        for k in [k for k, v in CONTACTS.items() if now - v["t"] > CONTACT_KEEP]:
            del CONTACTS[k]


def radar_snapshot():
    now = time.time()
    with RADAR_LOCK:
        alive = now - RADAR["hbTime"] < 3.5
        contacts = []
        for key, c in CONTACTS.items():
            d = dict(c, key=key, age=round(now - c["t"], 1))
            if "tpos" in c:
                d["posAge"] = round(now - c["tpos"], 1)
            contacts.append(d)
        return {
            "status": {"connected": alive, "port": RADAR["port"] if alive or RADAR["sim"] else RADAR["port"],
                       "fw": RADAR["fw"], "hb": RADAR["hb"] if alive else None, "error": RADAR["error"],
                       "sim": RADAR["sim"], "lastHb": round(now - RADAR["hbTime"], 1) if RADAR["hbTime"] else None},
            "contacts": contacts, "now": now,
        }


def find_receiver_ports():
    """Porty szeregowe, które mogą być odbiornikiem (Espressif VID 303A)."""
    ports = []
    if sys.platform.startswith("win"):
        try:
            import winreg
        except ImportError:
            return []
        present = set()
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DEVICEMAP\SERIALCOMM") as k:
                i = 0
                while True:
                    try:
                        present.add(str(winreg.EnumValue(k, i)[1]))
                    except OSError:
                        break
                    i += 1
        except OSError:
            return []
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Enum\USB") as k:
                i = 0
                while True:
                    try:
                        name = winreg.EnumKey(k, i)
                    except OSError:
                        break
                    i += 1
                    if not name.upper().startswith("VID_303A"):
                        continue
                    with winreg.OpenKey(k, name) as k2:
                        j = 0
                        while True:
                            try:
                                inst = winreg.EnumKey(k2, j)
                            except OSError:
                                break
                            j += 1
                            try:
                                with winreg.OpenKey(k2, inst + r"\Device Parameters") as k3:
                                    pn = str(winreg.QueryValueEx(k3, "PortName")[0])
                                    if pn in present and pn not in ports:
                                        ports.append(pn)
                            except OSError:
                                pass
        except OSError:
            pass
    elif sys.platform == "darwin":
        ports = sorted(glob.glob("/dev/cu.usbmodem*"))
    else:
        for dev in sorted(glob.glob("/dev/ttyACM*")):
            vid = ""
            p = os.path.realpath("/sys/class/tty/%s/device" % os.path.basename(dev))
            for _ in range(5):
                f = os.path.join(p, "idVendor")
                if os.path.exists(f):
                    try:
                        vid = open(f).read().strip().lower()
                    except OSError:
                        pass
                    break
                p = os.path.dirname(p)
            if vid in ("303a", ""):
                ports.append(dev)
    return ports


def _read_port(dev, on_line, stop_after=12.0):
    """Czyta port do odłączenia. Zwraca, gdy przez stop_after s nie przyszła poprawna linia."""
    opened = time.time()
    buf = b""
    if sys.platform.startswith("win"):
        f = open("\\\\.\\" + dev, "rb", buffering=0)
        try:
            while True:
                ch = f.read(1)
                if not ch:
                    break
                if ch == b"\n":
                    on_line(buf)
                    buf = b""
                elif len(buf) < 4096:
                    buf += ch
                with RADAR_LOCK:
                    last = RADAR["hbTime"]
                if time.time() - max(last, opened) > stop_after:
                    break
        finally:
            f.close()
        return
    import select
    import termios
    import tty
    fd = os.open(dev, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        tty.setraw(fd)
        attrs = termios.tcgetattr(fd)
        attrs[4] = attrs[5] = termios.B115200
        attrs[2] |= termios.CLOCAL | termios.CREAD
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
        while True:
            r, _, _ = select.select([fd], [], [], 1.0)
            if r:
                chunk = os.read(fd, 4096)
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    ln, buf = buf.split(b"\n", 1)
                    on_line(ln)
                buf = buf[-4096:]
            with RADAR_LOCK:
                last = RADAR["hbTime"]
            if time.time() - max(last, opened) > stop_after:
                break
    finally:
        os.close(fd)


def radar_loop():
    while True:
        if RADAR["sim"]:
            time.sleep(1)
            continue
        ports = find_receiver_ports()
        if not ports:
            with RADAR_LOCK:
                RADAR["port"] = None
            time.sleep(2)
            continue
        for dev in ports:
            with RADAR_LOCK:
                RADAR["port"], RADAR["error"] = dev, None
            try:
                _read_port(dev, radar_line)
            except OSError as e:
                with RADAR_LOCK:
                    RADAR["error"] = f"{dev}: {e.strerror or e}"
            if RADAR["sim"]:
                break
        time.sleep(1.5)


SIM = {"lat": 52.2297, "lon": 21.0122, "t0": 0.0}


def sim_loop():
    """Tryb demonstracyjny: własny dron krąży, obcy przelatuje obok."""
    while True:
        time.sleep(0.5)
        if not RADAR["sim"]:
            continue
        now = time.time()
        t = now - SIM["t0"]
        lat0, lon0 = SIM["lat"], SIM["lon"]
        k = 1.0 / (111320.0 * math.cos(math.radians(lat0)))
        radar_line(json.dumps({"src": "hb", "fw": "sim", "ch": 6, "lock": 1, "ble": 1, "n": 2}), now)
        a = t / 60.0 * 2 * math.pi  # 1 okrążenie na minutę, promień 350 m
        e, n = 350 * math.sin(a), 350 * math.cos(a)
        trk = (math.degrees(a) + 90) % 360
        radar_line(json.dumps({"src": "rid", "mac": "60:60:1f:00:00:01", "tr": "wb", "rssi": -62, "ch": 6,
                               "sn": "1581FSIM0000000OWN01", "idt": 1, "uat": 2, "op": "POLsimowner00001",
                               "lat": lat0 + n / 111320.0, "lon": lon0 + e * k, "st": 2, "ht": 0, "alt": 190.0,
                               "h": 80.0, "spd": 36.6, "vs": 0.0, "trk": round(trk),
                               "oplat": lat0, "oplon": lon0, "cat": 1, "cls": 1}), now)
        s = (t % 240) - 120  # obcy: przelot z SW na NE co 4 min, 12 m/s
        e2, n2 = -600 + 12 * (s + 120) * 0.7, -900 + 12 * (s + 120) * 0.7
        if -1000 < e2 < 1400:
            radar_line(json.dumps({"src": "rid", "mac": "a4:c1:38:00:00:02", "tr": "ble", "rssi": -84,
                                   "sn": "SIMOBCY0002", "idt": 1, "uat": 2, "op": "POLsimobcy000002",
                                   "lat": lat0 + n2 / 111320.0, "lon": lon0 + e2 * k, "st": 2, "ht": 0,
                                   "h": 95.0, "spd": 12.0, "trk": 45, "oplat": lat0 - 0.012, "oplon": lon0 - 0.008}), now)


def radar_sim(on, lat=None, lon=None):
    with RADAR_LOCK:
        RADAR["sim"] = bool(on)
        if on:
            SIM["lat"], SIM["lon"] = float(lat), float(lon)
            SIM["t0"] = time.time()
            RADAR["port"] = "symulator"
        else:
            RADAR["hbTime"] = 0.0
            RADAR["port"] = None
            for k in [k for k in CONTACTS if k in ("60:60:1f:00:00:01", "a4:c1:38:00:00:02")]:
                del CONTACTS[k]


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):  # cisza w konsoli
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_bytes(self, data, ctype, cache="public, max-age=86400"):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(data)

    def end_headers(self):
        if self.path.split("?")[0] in ("/", "/index.html", "/app.js", "/app.css"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def is_local(self):
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def do_GET(self):
        path = urlparse(self.path).path
        if not self.is_local() and path not in REMOTE_ALLOWED:
            return self.send_error(403, "Tylko ekran pilota: /pilot")
        try:
            if path in ("/pilot", "/pilot.html"):
                with open(os.path.join(ROOT, "pilot.html"), "rb") as f:
                    return self.send_bytes(f.read(), "text/html; charset=utf-8", cache="no-cache")
            if path == "/api/pilot":
                with PILOT_LOCK:
                    return self.send_json(dict(PILOT, now=time.time() * 1000))
            if path == "/api/netinfo":
                return self.send_json({"lan": LAN, "port": PORT, "ips": lan_ips() if LAN else []})
            if path.startswith("/tiles/"):
                return self.handle_tile(path)
            if path.startswith("/lib/"):
                return self.handle_lib(path)
            if path == "/api/jobs":
                return self.send_json(DL.status())
            if path == "/api/areas":
                with AREAS_LOCK:
                    return self.send_json(load_json(AREAS_FILE, []))
            if path == "/api/stats":
                return self.send_json(cache_stats())
            if path == "/api/radar":
                return self.send_json(radar_snapshot())
            if path.startswith(("/cache/", "/settings.json", "/areas.json")):
                return self.send_error(404)
            return super().do_GET()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def handle_tile(self, path):
        parts = path.strip("/").split("/")
        if len(parts) != 5 or parts[1] not in SOURCES:
            return self.send_error(404)
        try:
            src, z, x, y = parts[1], int(parts[2]), int(parts[3]), int(parts[4].split(".")[0])
        except ValueError:
            return self.send_error(400)
        if z > SOURCES[src]["maxz"] or z < 0:
            return self.send_error(404)
        # gdy wiadomo, że nie ma internetu, nie czekamy na timeout
        data, _ = get_tile(src, z, x, y, allow_network=time.time() >= DL.offline_until)
        if data is None:
            return self.send_error(404)
        ctype = "image/png" if data[:4] == b"\x89PNG" else "image/jpeg"
        self.send_bytes(data, ctype)

    def handle_lib(self, path):
        name = os.path.basename(path)
        if name not in LIBS:
            return self.send_error(404)
        fp = os.path.join(LIBDIR, name)
        if not os.path.exists(fp):
            try:
                write_atomic(fp, http_get(LIBS[name], timeout=30))
            except Exception:
                return self.send_error(404)
        with open(fp, "rb") as f:
            data = f.read()
        ctype = "text/css" if name.endswith(".css") else "application/javascript"
        self.send_bytes(data, ctype + "; charset=utf-8")

    def do_POST(self):
        path = urlparse(self.path).path
        if not self.is_local():
            return self.send_error(403)
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return self.send_json({"error": "Niepoprawny JSON"}, 400)
        try:
            return self.route_post(path, body)
        except (KeyError, ValueError, TypeError):
            return self.send_json({"error": "Brak lub złe parametry"}, 400)

    def route_post(self, path, body):
        if path == "/api/pilot":
            with PILOT_LOCK:
                PILOT.clear()
                PILOT.update(body if isinstance(body, dict) else {})
            return self.send_json({"ok": True})

        if path == "/api/radar/sim":
            on = bool(body.get("on"))
            if on and (body.get("lat") is None or body.get("lon") is None):
                return self.send_json({"ok": False, "error": "Brak pozycji"}, 400)
            radar_sim(on, body.get("lat"), body.get("lon"))
            return self.send_json({"ok": True, "sim": on})
        if path == "/api/auto":
            DL.set_auto(body.get("enabled", True))
            return self.send_json({"ok": True, "auto": DL.auto})

        if path == "/api/view":  # aplikacja zgłasza miejsce startu
            lat, lon = float(body["lat"]), float(body["lon"])
            DL.enqueue(view_job(lat, lon))
            return self.send_json({"ok": True})

        if path == "/api/prefetch":  # ręczne pobranie bieżącego widoku
            bbox = [float(v) for v in body["bbox"]]
            zmin, zmax = int(body["zmin"]), int(body["zmax"])
            srcs = [s for s in body.get("sources", []) if s in SOURCES and SOURCES[s]["prefetch"] and src_ready(s)]
            tiles = []
            for s in srcs:
                tiles += tiles_for(bbox, zmin, zmax, s)
            if not tiles:
                return self.send_json({"error": "Nic do pobrania"}, 400)
            if len(tiles) > MAX_PREFETCH_TILES:
                return self.send_json({"error": f"Za dużo kafelków ({len(tiles)}). Zmniejsz obszar lub "
                                                f"maks. zoom (limit {MAX_PREFETCH_TILES})."}, 400)
            DL.enqueue(Job("manual", "manual", "Bieżący widok", tiles))
            return self.send_json({"ok": True, "total": len(tiles)})

        if path == "/api/cancel":
            DL.cancel(body.get("key"))
            return self.send_json({"ok": True})

        if path == "/api/areas":
            bbox = [float(v) for v in body["bbox"]]
            zmax = max(12, min(int(body.get("zmax", 18)), 20))
            area = {"id": f"a{int(time.time() * 1000)}", "name": str(body.get("name") or "Obszar")[:60],
                    "bbox": bbox, "zmax": zmax, "created": time.strftime("%Y-%m-%d"), "complete": False}
            n = len(area_tiles(area))
            if n > AREA_MAX_TILES:
                return self.send_json({"error": f"Obszar za duży ({n} kafelków). Zmniejsz go lub "
                                                f"obniż szczegółowość."}, 400)
            area["total"] = n
            with AREAS_LOCK:
                areas = load_json(AREAS_FILE, [])
                areas.append(area)
                save_json(AREAS_FILE, areas)
            DL.enqueue(area_job(area))
            return self.send_json(area)

        if path == "/api/areas/delete":
            aid = str(body["id"])
            with AREAS_LOCK:
                areas = [a for a in load_json(AREAS_FILE, []) if a["id"] != aid]
                save_json(AREAS_FILE, areas)
            DL.cancel(f"area:{aid}")
            return self.send_json({"ok": True})

        if path == "/api/areas/refresh":
            aid = str(body["id"])
            with AREAS_LOCK:
                area = next((a for a in load_json(AREAS_FILE, []) if a["id"] == aid), None)
            if area:
                DL.enqueue(area_job(area))
            return self.send_json({"ok": bool(area)})

        self.send_error(404)


def main():
    global DL, TOPO_CFG, LAN, PORT
    port = 8765
    open_browser = True
    args = sys.argv[1:]
    if "--port" in args:
        port = int(args[args.index("--port") + 1])
    if "--no-browser" in args:
        open_browser = False
    if "--local-only" in args:
        LAN = False
    PORT = port

    print("NavStudi0 – start")
    missing = ensure_libs()
    if missing:
        print("  Biblioteki pobiorą się przy pierwszym uruchomieniu z internetem.")
    os.makedirs(CACHE, exist_ok=True)

    # OpenStreetMap usunięte (zasady OSMF) – kasujemy stare kafelki, także zablokowane
    shutil.rmtree(os.path.join(CACHE, "osm"), ignore_errors=True)

    TOPO_CFG = load_json(SETTINGS_FILE, {}).get("topo")
    WMS_CFG.update({k: v for k, v in (load_json(SETTINGS_FILE, {}).get("wms") or {}).items() if k in WMS_EP and v})
    DL = Downloader()

    def start_jobs():
        if not TOPO_CFG:
            discover_topo()
        for ep in WMS_EP:
            if ep not in WMS_CFG:
                discover_wms(ep)
        # automatyczne pobieranie: obszary lotów i podkład całej Polski
        for area in load_json(AREAS_FILE, []):
            DL.enqueue(area_job(area))
        DL.enqueue(base_job())
    threading.Thread(target=start_jobs, daemon=True).start()
    if "--no-radar" not in args:
        threading.Thread(target=radar_loop, daemon=True).start()
    threading.Thread(target=sim_loop, daemon=True).start()

    try:
        server = ThreadingHTTPServer(("0.0.0.0" if LAN else "127.0.0.1", port), Handler)
    except OSError as e:
        print(f"  ! nie można uruchomić serwera na porcie {port}: {e}")
        print("    Czy aplikacja nie jest już uruchomiona? Spróbuj: python server.py --port 8766")
        return
    server.daemon_threads = True
    url = f"http://localhost:{port}/"
    print(f"  Aplikacja działa pod adresem: {url}")
    print("  Mapy pobierają się w tle (podgląd postępu: zakładka Offline).")
    if LAN:
        ips = lan_ips()
        print("  Ekran pilota (telefon w tej samej sieci): " + (", ".join(f"http://{ip}:{port}/pilot" for ip in ips) or "brak sieci – włącz Wi-Fi/hotspot"))
    print("  Zamknij to okno (lub Ctrl+C), aby zatrzymać.")
    if open_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
