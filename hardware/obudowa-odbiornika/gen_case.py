"""NavStudi0 – obudowa odbiornika Remote ID (Seeed XIAO ESP32S3 + Wio-SX1262).

Generator STL bez programów CAD: bryła składa się z zamkniętych prostopadłościanów
i pryzmatów z otworami (slicer łączy je w jedną całość). Wymiary w mm.
Uruchomienie: python3 gen_case.py  ->  pliki .stl w bieżącym folderze.
"""
import math
import struct
import sys
from collections import Counter

# ----------------------------------------------------------------- parametry
T = 2.0            # grubość ścian i dna
IN_L, IN_W = 56.0, 34.0   # wnętrze: długość (oś X, od strony USB) i szerokość
IN_H = 18.0        # wysokość wnętrza (od dna do pokrywy)
LID_T = 2.0        # grubość pokrywy
CLR = 0.25         # luz kołnierza pokrywy

PCB_L, PCB_W = 21.0, 17.8     # XIAO / Wio-SX1262 (zestaw ma ten sam obrys)
PCB_GAP = 0.3                 # luz kieszeni na płytkę
PCB_FROM_WALL = 0.5           # odstęp krawędzi z USB od ściany
RIM_T, RIM_H = 1.2, 2.5       # obrzeże kieszeni

USB_W, USB_Z0, USB_Z1 = 13.0, 3.5, 13.5   # otwór na wtyk USB-C (szeroki i wysoki – pasuje bez względu na kolejność płytek w stosie)

POST_R, POST_HOLE_R = 3.5, 1.3           # słupki na wkręty M3 (otwór 2,6 mm pod wkręt samogwintujący)
LID_SCREW_R = 1.7                         # otwór M3 w pokrywie
SMA_R = 3.3                               # gniazdo SMA (gwint 1/4"-36 = 6,35 mm)
SMA_X = 31.0                              # odległość osi SMA od zewnętrznej ściany z USB

TRIPOD = True                             # gniazdo statywowe 1/4" (nakrętka w dnie)
NUT_AF, NUT_H = 11.4, 6.0                 # nakrętka 1/4"-20: 11,1 mm pod klucz, 5,5 mm wysokości
BOLT_R = 3.4
TRIPOD_X = 46.0

SEG = 64                                  # dokładność okręgów

L = IN_L + 2 * T
W = IN_W + 2 * T
H = T + IN_H                              # wysokość podstawy (bez pokrywy)
CY = W / 2


# ----------------------------------------------------------------- bryły
def box(x0, y0, z0, x1, y1, z1):
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
         (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    q = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    tris = []
    for a, b, c, d in q:
        tris += [(v[a], v[b], v[c]), (v[a], v[c], v[d])]
    return tris


def square_r(s):
    h = s / 2
    return lambda th: h / max(abs(math.cos(th)), abs(math.sin(th)))


def circle_r(r):
    return lambda th: r


def hex_r(af):
    def f(th):
        a = (th % (math.pi / 3)) - math.pi / 6
        return (af / 2) / math.cos(a)
    return f


def ring_prism(cx, cy, z0, z1, outer, inner, extra_angles=()):
    """Pryzmat: kształt zewnętrzny outer(θ) z otworem inner(θ), oba gwiaździste względem środka."""
    angs = {round(2 * math.pi * k / SEG, 9) for k in range(SEG)}
    angs |= {round(a % (2 * math.pi), 9) for a in extra_angles}
    angs = sorted(angs)
    o = [(cx + outer(a) * math.cos(a), cy + outer(a) * math.sin(a)) for a in angs]
    i = [(cx + inner(a) * math.cos(a), cy + inner(a) * math.sin(a)) for a in angs]
    n = len(angs)
    tris = []
    for k in range(n):
        m = (k + 1) % n
        O0, O1, I0, I1 = o[k], o[m], i[k], i[m]
        # góra (+z) i dół (-z)
        t = [(O0[0], O0[1], z1), (O1[0], O1[1], z1), (I1[0], I1[1], z1), (I0[0], I0[1], z1)]
        tris += [(t[0], t[1], t[2]), (t[0], t[2], t[3])]
        b = [(O0[0], O0[1], z0), (I0[0], I0[1], z0), (I1[0], I1[1], z0), (O1[0], O1[1], z0)]
        tris += [(b[0], b[1], b[2]), (b[0], b[2], b[3])]
        # ściana zewnętrzna
        w = [(O0[0], O0[1], z0), (O1[0], O1[1], z0), (O1[0], O1[1], z1), (O0[0], O0[1], z1)]
        tris += [(w[0], w[1], w[2]), (w[0], w[2], w[3])]
        # ściana otworu (normalna do środka)
        u = [(I1[0], I1[1], z0), (I0[0], I0[1], z0), (I0[0], I0[1], z1), (I1[0], I1[1], z1)]
        tris += [(u[0], u[1], u[2]), (u[0], u[2], u[3])]
    return tris


CORNERS = [math.pi / 4 * k for k in (1, 3, 5, 7)]
HEXV = [math.pi / 3 * k for k in range(6)]


def holed_tile(cx, cy, s, z0, z1, r=None, hex_af=None):
    inner = hex_r(hex_af) if hex_af else circle_r(r)
    return ring_prism(cx, cy, z0, z1, square_r(s), inner, CORNERS + (HEXV if hex_af else []))


def tube(cx, cy, ro, ri, z0, z1):
    return ring_prism(cx, cy, z0, z1, circle_r(ro), circle_r(ri))


def plate(x0, y0, x1, y1, z0, z1, gaps, axis="z"):
    """Płyta prostokątna z prostokątnymi przerwami (gaps: (a0,b0,a1,b1) w układzie płyty)."""
    xs = sorted({x0, x1} | {g[0] for g in gaps} | {g[2] for g in gaps})
    ys = sorted({y0, y1} | {g[1] for g in gaps} | {g[3] for g in gaps})
    xs = [x for x in xs if x0 <= x <= x1]
    ys = [y for y in ys if y0 <= y <= y1]
    tris = []
    for j in range(len(ys) - 1):
        run = None
        for i in range(len(xs) - 1):
            mx, my = (xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2
            free = not any(g[0] <= mx <= g[2] and g[1] <= my <= g[3] for g in gaps)
            if free and run is None:
                run = xs[i]
            if (not free or i == len(xs) - 2) and run is not None:
                end = xs[i + 1] if free else xs[i]
                a0, b0, a1, b1 = run, ys[j], end, ys[j + 1]
                if axis == "z":
                    tris += box(a0, b0, z0, a1, b1, z1)
                elif axis == "x":   # płyta w płaszczyźnie YZ: (a,b) = (y,z), z0..z1 = zakres x
                    tris += box(z0, a0, b0, z1, a1, b1)
                elif axis == "y":   # płaszczyzna XZ: (a,b) = (x,z)
                    tris += box(a0, z0, b0, a1, z1, b1)
                run = None
    return tris


# ----------------------------------------------------------------- części
def post_centers():
    o = T + POST_R
    return [(o, o), (L - o, o), (L - o, W - o), (o, W - o)]


def base():
    shells = []
    # dno (z otworem na śrubę statywu)
    gaps = []
    if TRIPOD:
        s = NUT_AF + 5.6
        gaps.append((TRIPOD_X - s / 2, CY - s / 2, TRIPOD_X + s / 2, CY + s / 2))
        shells.append(holed_tile(TRIPOD_X, CY, s, 0, T, r=BOLT_R))
        shells.append(holed_tile(TRIPOD_X, CY, s, T, T + NUT_H, hex_af=NUT_AF))
    shells.append(plate(0, 0, L, W, 0, T, gaps))
    # ściany; w ścianie x=0 otwór na USB-C
    shells.append(plate(0, 0, W, H, 0, T, [(CY - USB_W / 2, USB_Z0, CY + USB_W / 2, USB_Z1)], axis="x"))
    shells.append(box(L - T, 0, 0, L, W, H))
    shells.append(box(T, 0, 0, L - T, T, H))
    shells.append(box(T, W - T, 0, L - T, W, H))
    # kieszeń na płytkę (obrzeże z trzech stron; od strony USB płytka dochodzi do ściany)
    px0 = T + PCB_FROM_WALL
    px1 = px0 + PCB_L + PCB_GAP
    py0 = CY - (PCB_W + PCB_GAP) / 2
    py1 = CY + (PCB_W + PCB_GAP) / 2
    shells.append(box(px1, py0 - RIM_T, T, px1 + RIM_T, py1 + RIM_T, T + RIM_H))
    shells.append(box(px0 + 3, py0 - RIM_T, T, px1, py0, T + RIM_H))
    shells.append(box(px0 + 3, py1, T, px1, py1 + RIM_T, T + RIM_H))
    # słupki
    for cx, cy in post_centers():
        shells.append(tube(cx, cy, POST_R, POST_HOLE_R, T, H))
    return shells


def lid(n_sma=1):
    shells = []
    gaps, tiles = [], []
    for cx, cy in post_centers():
        tiles.append((cx, cy, 2 * POST_R, LID_SCREW_R))
    smas = [(SMA_X, CY)] if n_sma == 1 else [(SMA_X, CY - 8), (SMA_X, CY + 8)]
    for cx, cy in smas:
        tiles.append((cx, cy, 12.0, SMA_R))
    for cx, cy, s, r in tiles:
        gaps.append((cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2))
        shells.append(holed_tile(cx, cy, s, 0, LID_T, r=r))
    # okienko na diodę (nad płytką, przy USB)
    led = (T + 4, CY - 1.5, T + 12, CY + 1.5)
    gaps.append(led)
    shells.append(plate(0, 0, L, W, 0, LID_T, gaps))
    # kołnierz centrujący (drukowany do góry; po złożeniu wchodzi do środka), bez narożników ze słupkami
    a0, a1 = T + CLR, T + CLR + 1.2
    z0, z1 = LID_T, LID_T + 2.0
    xa, xb = T + 2 * POST_R + 1, L - T - 2 * POST_R - 1
    ya, yb = T + 2 * POST_R + 1, W - T - 2 * POST_R - 1
    shells.append(box(xa, a0, z0, xb, a1, z1))
    shells.append(box(xa, W - a1, z0, xb, W - a0, z1))
    shells.append(box(a0, ya, z0, a1, yb, z1))
    shells.append(box(L - a1, ya, z0, L - a0, yb, z1))
    return shells


# ----------------------------------------------------------------- kontrola i zapis
def check_closed(tris):
    edges = Counter()
    for a, b, c in tris:
        for p, q in ((a, b), (b, c), (c, a)):
            edges[(tuple(round(x, 6) for x in p), tuple(round(x, 6) for x in q))] += 1
    bad = 0
    for (p, q), n in edges.items():
        if edges.get((q, p), 0) != n:
            bad += 1
    vol = sum(
        (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
        for a, b, c in tris)
    return bad, vol


def normal(a, b, c):
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    n = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    m = math.sqrt(sum(x * x for x in n)) or 1
    return tuple(x / m for x in n)


def write_stl(path, shells, name):
    tris = []
    for i, s in enumerate(shells):
        bad, vol = check_closed(s)
        if bad or vol <= 0:
            sys.exit(f"{name}: bryła {i} niezamknięta ({bad} krawędzi) albo odwrócona (V={vol:.2f})")
        tris += [t for t in s if normal(*t) != (0, 0, 0)]
    with open(path, "wb") as f:
        f.write(name.encode()[:80].ljust(80, b" "))
        f.write(struct.pack("<I", len(tris)))
        for a, b, c in tris:
            f.write(struct.pack("<12fH", *normal(a, b, c), *a, *b, *c, 0))
    return len(tris)


if __name__ == "__main__":
    out = {
        "navstudi0-odbiornik-podstawa.stl": base(),
        "navstudi0-odbiornik-pokrywa-1sma.stl": lid(1),
        "navstudi0-odbiornik-pokrywa-2sma.stl": lid(2),
    }
    for fn, sh in out.items():
        n = write_stl(fn, sh, fn)
        print(f"{fn}: {n} trójkątów, {len(sh)} brył")
    print(f"Wymiary zewnętrzne: {L:.0f} × {W:.0f} × {H + LID_T:.0f} mm")
