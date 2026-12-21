/* NavStudi0 – mapa offline, współrzędne, azymuty, rysowanie, ikony, podgląd z drona */
'use strict';

/* =====================================================================
   Narzędzia ogólne
   ===================================================================== */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const store = {
  get(k, d) { try { const v = localStorage.getItem('djs.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('djs.' + k, JSON.stringify(v)); } catch { /* brak miejsca */ } },
};

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

const IS_ANDROID = !!window.NavAndroid;
if (IS_ANDROID) document.documentElement.classList.add('android');

async function copyText(text, label = 'Skopiowano') {
  if (IS_ANDROID) { try { window.NavAndroid.copy(text); toast(label); return; } catch { /* zwykła ścieżka */ } }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  toast(label);
}

function downloadFile(name, text, type = 'application/json') {
  if (IS_ANDROID) { window.NavAndroid.saveFile(name, type, text); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const fmtDist = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`);
const fmtArea = (m2) => (m2 < 10000 ? `${Math.round(m2)} m²` : `${(m2 / 10000).toFixed(2)} ha`);
const norm360 = (d) => ((d % 360) + 360) % 360;

/* =====================================================================
   Ustawienia
   ===================================================================== */
const DEFAULT_SETTINGS = {
  decl: 6.8,            // deklinacja magnetyczna (°, + = wschodnia)
  azMode: 'both',       // geo | mag | both
  mgrsPrec: 5,          // 5 = 1 m, 4 = 10 m
  ddDec: 6,
  videoSide: 'left',
  videoPreset: '1080p60',
  exag: 1.3,
  compassSize: 300,
  theme: 'normal',      // normal | night | sun
  djiMag: false,        // kursy odczytywane z DJI Fly są magnetyczne?
  relTip: true,         // podpowiedź kierunku względem drona przy kursorze
  lblNames: true,       // napisy: nazwy miejscowości (GUGiK PRNG)
  lblAddr: true,        // napisy: ulice i numery domów (GUGiK)
  lblRoads: false,      // napisy: drogi z opisami (Esri, tylko online)
  lblOnTopo: false,     // napisy także na mapie topograficznej
};
const settings = Object.assign({}, DEFAULT_SETTINGS, store.get('settings', {}));
const saveSettings = () => store.set('settings', settings);

/* =====================================================================
   Geodezja: Transverse Mercator (Krüger), UTM, MGRS, PUWG, Vincenty
   ===================================================================== */
const GEO = (() => {
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const WGS84 = { a: 6378137, f: 1 / 298.257223563 };
  const GRS80 = { a: 6378137, f: 1 / 298.257222101 };

  function coeffs(ell) {
    const n = ell.f / (2 - ell.f);
    const n2 = n * n, n3 = n2 * n, n4 = n3 * n;
    return {
      n, e: Math.sqrt(ell.f * (2 - ell.f)),
      A: ell.a / (1 + n) * (1 + n2 / 4 + n4 / 64),
      al: [n / 2 - 2 * n2 / 3 + 5 * n3 / 16 + 41 * n4 / 180, 13 * n2 / 48 - 3 * n3 / 5 + 557 * n4 / 1440,
        61 * n3 / 240 - 103 * n4 / 140, 49561 * n4 / 161280],
      be: [n / 2 - 2 * n2 / 3 + 37 * n3 / 96 - n4 / 360, n2 / 48 + n3 / 15 - 437 * n4 / 1440,
        17 * n3 / 480 - 37 * n4 / 840, 4397 * n4 / 161280],
      de: [2 * n - 2 * n2 / 3 - 2 * n3 + 116 * n4 / 45, 7 * n2 / 3 - 8 * n3 / 5 - 227 * n4 / 45,
        56 * n3 / 15 - 136 * n4 / 35, 4279 * n4 / 630],
    };
  }
  const C_WGS = coeffs(WGS84), C_GRS = coeffs(GRS80);

  function tmFwd(lat, lon, lon0, k0, fe, fn, C) {
    const phi = lat * D2R, lam = (lon - lon0) * D2R;
    const t = Math.sinh(Math.atanh(Math.sin(phi)) - C.e * Math.atanh(C.e * Math.sin(phi)));
    const xi0 = Math.atan2(t, Math.cos(lam));
    const eta0 = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
    let xi = xi0, eta = eta0;
    for (let j = 1; j <= 4; j++) {
      xi += C.al[j - 1] * Math.sin(2 * j * xi0) * Math.cosh(2 * j * eta0);
      eta += C.al[j - 1] * Math.cos(2 * j * xi0) * Math.sinh(2 * j * eta0);
    }
    return { E: fe + k0 * C.A * eta, N: fn + k0 * C.A * xi };
  }

  function tmInv(E, N, lon0, k0, fe, fn, C) {
    const xi = (N - fn) / (k0 * C.A), eta = (E - fe) / (k0 * C.A);
    let xi1 = xi, eta1 = eta;
    for (let j = 1; j <= 4; j++) {
      xi1 -= C.be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
      eta1 -= C.be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    }
    const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
    let phi = chi;
    for (let j = 1; j <= 4; j++) phi += C.de[j - 1] * Math.sin(2 * j * chi);
    const lam = Math.atan2(Math.sinh(eta1), Math.cos(xi1));
    return { lat: phi * R2D, lon: lon0 + lam * R2D };
  }

  const BANDS = 'CDEFGHJKLMNPQRSTUVWX';
  const bandOf = (lat) => BANDS[clamp(Math.floor((lat + 80) / 8), 0, 19)];
  const utmZone = (lat, lon) => {
    let z = Math.floor((lon + 180) / 6) + 1;
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) z = 32;
    if (lat >= 72 && lat < 84) {
      if (lon >= 0 && lon < 9) z = 31; else if (lon >= 9 && lon < 21) z = 33;
      else if (lon >= 21 && lon < 33) z = 35; else if (lon >= 33 && lon < 42) z = 37;
    }
    return clamp(z, 1, 60);
  };

  function utm(lat, lon, zone = utmZone(lat, lon)) {
    const r = tmFwd(lat, lon, zone * 6 - 183, 0.9996, 500000, lat < 0 ? 10000000 : 0, C_WGS);
    return { zone, band: bandOf(lat), E: r.E, N: r.N };
  }
  function utmInv(zone, south, E, N) {
    return tmInv(E, N, zone * 6 - 183, 0.9996, 500000, south ? 10000000 : 0, C_WGS);
  }

  const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
  const ROWS = 'ABCDEFGHJKLMNPQRSTUV';
  function mgrs(lat, lon, prec = 5) {
    if (lat < -80 || lat > 84) return '— (poza zakresem MGRS)';
    const u = utm(lat, lon);
    const col = COLS[(u.zone - 1) % 3][Math.floor(u.E / 100000) - 1];
    let row = Math.floor(u.N / 100000) % 20;
    if (u.zone % 2 === 0) row = (row + 5) % 20;
    const d = 10 ** (5 - prec);
    const e = String(Math.floor((u.E % 100000) / d)).padStart(prec, '0');
    const n = String(Math.floor((u.N % 100000) / d)).padStart(prec, '0');
    return `${u.zone}${u.band} ${col}${ROWS[row]} ${e} ${n}`;
  }
  function mgrsInv(str) {
    const m = str.toUpperCase().replace(/\s+/g, '').match(/^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d*)$/);
    if (!m) return null;
    const zone = +m[1], band = m[2], digits = m[5];
    if (digits.length % 2 || digits.length > 10) return null;
    const prec = digits.length / 2;
    const colIdx = COLS[(zone - 1) % 3].indexOf(m[3]);
    let rowIdx = ROWS.indexOf(m[4]);
    if (colIdx < 0 || rowIdx < 0) return null;
    if (zone % 2 === 0) rowIdx = (rowIdx - 5 + 20) % 20;
    const mul = 10 ** (5 - prec);
    const E = (colIdx + 1) * 100000 + (prec ? +digits.slice(0, prec) * mul : 0) + mul / 2;
    let N = rowIdx * 100000 + (prec ? +digits.slice(prec) * mul : 0) + mul / 2;
    const bandLat = -80 + BANDS.indexOf(band) * 8;
    const south = bandLat < 0;
    const minN = tmFwd(bandLat, zone * 6 - 183, zone * 6 - 183, 0.9996, 500000, south ? 10000000 : 0, C_WGS).N;
    while (N < minN - 100000) N += 2000000;
    return utmInv(zone, south, E, N);
  }

  // PUWG 1992 (EPSG:2180) i PUWG 2000 (EPSG:2176–2179); X = północ, Y = wschód
  const puwg92 = (lat, lon) => { const r = tmFwd(lat, lon, 19, 0.9993, 500000, -5300000, C_GRS); return { X: r.N, Y: r.E }; };
  const puwg92Inv = (X, Y) => tmInv(Y, X, 19, 0.9993, 500000, -5300000, C_GRS);
  const puwg2000Zone = (lon) => clamp(Math.round(lon / 3), 5, 8);
  const puwg2000 = (lat, lon) => {
    const z = puwg2000Zone(lon);
    const r = tmFwd(lat, lon, z * 3, 0.999923, z * 1e6 + 500000, 0, C_GRS);
    return { X: r.N, Y: r.E, zone: z };
  };
  const puwg2000Inv = (X, Y) => { const z = Math.floor(Y / 1e6); return tmInv(Y, X, z * 3, 0.999923, z * 1e6 + 500000, 0, C_GRS); };

  // Vincenty – odległość i azymut początkowy na elipsoidzie WGS84
  function inverse(lat1, lon1, lat2, lon2) {
    const { a, f } = WGS84, b = (1 - f) * a;
    const L = (lon2 - lon1) * D2R;
    const U1 = Math.atan((1 - f) * Math.tan(lat1 * D2R)), U2 = Math.atan((1 - f) * Math.tan(lat2 * D2R));
    const sU1 = Math.sin(U1), cU1 = Math.cos(U1), sU2 = Math.sin(U2), cU2 = Math.cos(U2);
    let lam = L, lamP, iter = 0, sS, cS, sig, sA, c2A, c2Sm;
    do {
      const sL = Math.sin(lam), cL = Math.cos(lam);
      sS = Math.sqrt((cU2 * sL) ** 2 + (cU1 * sU2 - sU1 * cU2 * cL) ** 2);
      if (sS === 0) return { dist: 0, az: 0 };
      cS = sU1 * sU2 + cU1 * cU2 * cL;
      sig = Math.atan2(sS, cS);
      sA = cU1 * cU2 * sL / sS;
      c2A = 1 - sA * sA;
      c2Sm = c2A ? cS - 2 * sU1 * sU2 / c2A : 0;
      const Cc = f / 16 * c2A * (4 + f * (4 - 3 * c2A));
      lamP = lam;
      lam = L + (1 - Cc) * f * sA * (sig + Cc * sS * (c2Sm + Cc * cS * (-1 + 2 * c2Sm * c2Sm)));
    } while (Math.abs(lam - lamP) > 1e-12 && ++iter < 200);
    if (iter >= 200) { // brak zbieżności (punkty antypodyczne) – sfera
      const R = 6371008.8, p1 = lat1 * D2R, p2 = lat2 * D2R, dl = L;
      const d = 2 * R * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
      const az = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl));
      return { dist: d, az: norm360(az * R2D) };
    }
    const u2 = c2A * (a * a - b * b) / (b * b);
    const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    const dS = B * sS * (c2Sm + B / 4 * (cS * (-1 + 2 * c2Sm * c2Sm) - B / 6 * c2Sm * (-3 + 4 * sS * sS) * (-3 + 4 * c2Sm * c2Sm)));
    const sL = Math.sin(lam), cL = Math.cos(lam);
    const az = Math.atan2(cU2 * sL, cU1 * sU2 - sU1 * cU2 * cL);
    return { dist: b * A * (sig - dS), az: norm360(az * R2D) };
  }

  // Vincenty – zadanie wprost: punkt z azymutu i odległości
  function direct(lat1, lon1, az, s) {
    const { a, f } = WGS84, b = (1 - f) * a;
    const a1 = az * D2R, sA1 = Math.sin(a1), cA1 = Math.cos(a1);
    const tanU1 = (1 - f) * Math.tan(lat1 * D2R), cU1 = 1 / Math.sqrt(1 + tanU1 * tanU1), sU1 = tanU1 * cU1;
    const sig1 = Math.atan2(tanU1, cA1);
    const sA = cU1 * sA1, c2A = 1 - sA * sA;
    const u2 = c2A * (a * a - b * b) / (b * b);
    const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    let sig = s / (b * A), sigP, c2Sm, sS, cS, iter = 0;
    do {
      c2Sm = Math.cos(2 * sig1 + sig); sS = Math.sin(sig); cS = Math.cos(sig);
      const dS = B * sS * (c2Sm + B / 4 * (cS * (-1 + 2 * c2Sm * c2Sm) - B / 6 * c2Sm * (-3 + 4 * sS * sS) * (-3 + 4 * c2Sm * c2Sm)));
      sigP = sig; sig = s / (b * A) + dS;
    } while (Math.abs(sig - sigP) > 1e-12 && ++iter < 100);
    c2Sm = Math.cos(2 * sig1 + sig); sS = Math.sin(sig); cS = Math.cos(sig);
    const x = sU1 * sS - cU1 * cS * cA1;
    const lat2 = Math.atan2(sU1 * cS + cU1 * sS * cA1, (1 - f) * Math.sqrt(sA * sA + x * x));
    const lam = Math.atan2(sS * sA1, cU1 * cS - sU1 * sS * cA1);
    const C = f / 16 * c2A * (4 + f * (4 - 3 * c2A));
    const L = lam - (1 - C) * f * sA * (sig + C * sS * (c2Sm + C * cS * (-1 + 2 * c2Sm * c2Sm)));
    return { lat: lat2 * R2D, lon: ((lon1 + L * R2D + 540) % 360) - 180 };
  }

  function lengthOf(coords) {
    let s = 0;
    for (let i = 1; i < coords.length; i++) s += inverse(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]).dist;
    return s;
  }
  function areaOf(coords) { // rzut lokalny – wystarczający dla obszarów rzędu km
    if (coords.length < 3) return 0;
    const lat0 = coords.reduce((s, c) => s + c[1], 0) / coords.length * D2R;
    const R = 6371008.8;
    const pts = coords.map((c) => [c[0] * D2R * R * Math.cos(lat0), c[1] * D2R * R]);
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      s += x1 * y2 - x2 * y1;
    }
    return Math.abs(s / 2);
  }

  return { utm, utmInv, mgrs, mgrsInv, puwg92, puwg92Inv, puwg2000, puwg2000Inv, inverse, direct, lengthOf, areaOf, bandOf };
})();

/* ---------- formaty współrzędnych ---------- */
const FORMATS = [
  { id: 'dd', label: 'DD' },
  { id: 'dms', label: 'DMS' },
  { id: 'ddm', label: 'DDM' },
  { id: 'utm', label: 'UTM' },
  { id: 'mgrs', label: 'MGRS' },
  { id: 'puwg92', label: 'PUWG 1992' },
  { id: 'puwg2000', label: 'PUWG 2000' },
  { id: 'link', label: 'Link do mapy' },
];

function dmsPart(v, pos, neg, withSec) {
  const h = v >= 0 ? pos : neg;
  v = Math.abs(v);
  let d = Math.floor(v);
  const minTotal = (v - d) * 60;
  if (!withSec) {
    let m = +minTotal.toFixed(3);
    if (m >= 60) { m -= 60; d += 1; }
    return `${d}°${m.toFixed(3).padStart(6, '0')}'${h}`;
  }
  let m = Math.floor(minTotal);
  let s = +((minTotal - m) * 60).toFixed(1);
  if (s >= 60) { s -= 60; m += 1; }
  if (m >= 60) { m -= 60; d += 1; }
  return `${d}°${String(m).padStart(2, '0')}'${s.toFixed(1).padStart(4, '0')}"${h}`;
}

const mapLink = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lon.toFixed(6)}`;

function formatCoord(id, lat, lon) {
  switch (id) {
    case 'dd': return `${lat.toFixed(settings.ddDec)}, ${lon.toFixed(settings.ddDec)}`;
    case 'dms': return `${dmsPart(lat, 'N', 'S', true)} ${dmsPart(lon, 'E', 'W', true)}`;
    case 'ddm': return `${dmsPart(lat, 'N', 'S', false)} ${dmsPart(lon, 'E', 'W', false)}`;
    case 'utm': { const u = GEO.utm(lat, lon); return `${u.zone}${u.band} ${Math.round(u.E)}E ${Math.round(u.N)}N`; }
    case 'mgrs': return GEO.mgrs(lat, lon, settings.mgrsPrec);
    case 'puwg92': { const p = GEO.puwg92(lat, lon); return `X=${p.X.toFixed(1)} Y=${p.Y.toFixed(1)}`; }
    case 'puwg2000': { const p = GEO.puwg2000(lat, lon); return `X=${p.X.toFixed(1)} Y=${p.Y.toFixed(1)} (str. ${p.zone})`; }
    case 'link': return mapLink(lat, lon);
    default: return '';
  }
}

/* ---------- rozpoznawanie wpisanych współrzędnych ---------- */
function parseCoordInput(raw) {
  const s = raw.trim();
  if (!s) return null;
  const num = (t) => parseFloat(String(t).replace(',', '.'));

  const link = s.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
  if (/^https?:/i.test(s) && link) return { lat: +link[1], lon: +link[2] };

  if (/^\d{1,2}\s*[C-HJ-NP-X]\s*[A-HJ-NP-Z]{2}\s*\d*\s*\d*$/i.test(s)) {
    const r = GEO.mgrsInv(s); if (r) return r;
  }
  const u = s.match(/^(\d{1,2})\s*([C-HJ-NP-X])\s+(\d+(?:[.,]\d+)?)\s*E?\s*[,;]?\s+(\d+(?:[.,]\d+)?)\s*N?$/i);
  if (u) return GEO.utmInv(+u[1], u[2].toUpperCase() < 'N', num(u[3]), num(u[4]));

  const xy = s.match(/X\s*[=:]?\s*(\d+(?:[.,]\d+)?)\s*[,;]?\s*Y\s*[=:]?\s*(\d+(?:[.,]\d+)?)/i);
  let big = null;
  if (xy) big = [num(xy[1]), num(xy[2])];
  else {
    const m2 = s.match(/^(\d{5,8}(?:[.,]\d+)?)\s*[,;\s]\s*(\d{5,8}(?:[.,]\d+)?)$/);
    if (m2) big = [num(m2[1]), num(m2[2])];
  }
  if (big) {
    const [X, Y] = big;
    if (X > 4e6 && Y > 4e6) return GEO.puwg2000Inv(X, Y);
    if (X < 1e6 && Y < 1e6) return GEO.puwg92Inv(X, Y);
  }

  const degPart = (str) => {
    const ns = (str.match(/\d+(?:[.,]\d+)?/g) || []).map(num);
    if (!ns.length) return NaN;
    let v = ns[0] + (ns[1] || 0) / 60 + (ns[2] || 0) / 3600;
    if (/-|[SW]/i.test(str)) v = -v;
    return v;
  };
  for (const re of [/^(.*?\d.*?[NS])\s*[,;]?\s*(.*?\d.*?[EW])$/i, /^([NS].*?)\s*[,;]?\s*([EW].*)$/i]) {
    const hm = s.match(re);
    if (!hm) continue;
    const lat = degPart(hm[1]), lon = degPart(hm[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  let t = s.replace(/[°'"′″]/g, ' ');
  if (t.includes('.')) t = t.replace(/,/g, ' ');
  else if (/\d,\d+\s+-?\d/.test(t)) t = t.replace(/,/g, '.');
  else t = t.replace(/,/g, ' ');
  const ns = t.trim().split(/[\s;]+/).map(Number).filter((v) => !Number.isNaN(v));
  let lat, lon;
  if (ns.length === 2) [lat, lon] = ns;
  else if (ns.length === 4) { lat = ns[0] + ns[1] / 60; lon = ns[2] + ns[3] / 60; }
  else if (ns.length === 6) { lat = ns[0] + ns[1] / 60 + ns[2] / 3600; lon = ns[3] + ns[4] / 60 + ns[5] / 3600; }
  if (lat != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  return null;
}

/* =====================================================================
   Ikony
   ===================================================================== */
const BUILTIN_ICONS = [
  { id: 'target', name: 'Cel', svg: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>' },
  { id: 'helipad', name: 'Start / lądowanie', svg: '<circle cx="12" cy="12" r="9"/><path d="M9 7.5v9M15 7.5v9M9 12h6"/>' },
  { id: 'flag', name: 'Flaga', svg: '<path d="M5 21V4h11l-2 4 2 4H5"/>' },
  { id: 'pin', name: 'Punkt', svg: '<path d="M12 21s-7-6.3-7-12a7 7 0 0 1 14 0c0 5.7-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>' },
  { id: 'drone', name: 'Dron', svg: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8 8l2.2 2.2M16 8l-2.2 2.2M8 16l2.2-2.2M16 16l-2.2-2.2"/><rect x="10" y="10" width="4" height="4" rx="1"/>' },
  { id: 'camera', name: 'Ujęcie / zdjęcie', svg: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>' },
  { id: 'eye', name: 'Obserwacja', svg: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>' },
  { id: 'warning', name: 'Uwaga', svg: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>' },
  { id: 'nofly', name: 'Zakaz / strefa', svg: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>' },
  { id: 'power', name: 'Linia energetyczna', svg: '<path d="M12 2L7 22M12 2l5 20M4 7h16M6 12h12M8 17h8"/>' },
  { id: 'tower', name: 'Maszt / antena', svg: '<path d="M12 9l-5 12M12 9l5 12M8.6 17h6.8M10.3 13h3.4"/><circle cx="12" cy="7" r="1.8"/><path d="M7.8 3.5a5.5 5.5 0 0 0 0 7M16.2 3.5a5.5 5.5 0 0 1 0 7"/>' },
  { id: 'tree', name: 'Drzewa', svg: '<path d="M12 3l6 9h-3l4 6H5l4-6H6z"/><path d="M12 18v3"/>' },
  { id: 'house', name: 'Budynek', svg: '<path d="M3 11l9-7 9 7M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>' },
  { id: 'person', name: 'Osoba', svg: '<circle cx="12" cy="5.5" r="2.5"/><path d="M12 8v8M7.5 11h9M12 16l-4 5M12 16l4 5"/>' },
  { id: 'car', name: 'Pojazd', svg: '<path d="M3 16v-4l2-5h14l2 5v4z"/><path d="M3 12h18"/><circle cx="7" cy="17" r="1.8"/><circle cx="17" cy="17" r="1.8"/>' },
  { id: 'fire', name: 'Ogień', svg: '<path d="M12 21c4 0 7-2.7 7-6.5 0-3-2-5.3-3.5-7-.4 2-1.5 3-2.5 3.5C13 7.5 11.5 4.5 9 3c.5 3-1.5 5-3 7-1 1.3-1 2.7-1 4.5C5 18.3 8 21 12 21z"/>' },
  { id: 'star', name: 'Ważne', svg: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>' },
];
let customIcons = store.get('customIcons', []);
const allIcons = () => [...BUILTIN_ICONS, ...customIcons];
const iconById = (id) => allIcons().find((i) => i.id === id) || BUILTIN_ICONS[0];
function iconHTML(ic) {
  return ic.dataUrl
    ? `<img src="${esc(ic.dataUrl)}" alt="">`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ic.svg}</svg>`;
}

const COLORS = ['#ffb020', '#ff5a5a', '#3ad0ff', '#4cd98a', '#c77dff', '#ffffff'];
const ICON_SIZES = { S: 28, M: 36, L: 48 };

/* =====================================================================
   Stan aplikacji
   ===================================================================== */
const state = {
  tool: 'select',
  features: store.get('features', []),
  color: store.get('color', COLORS[0]),
  iconId: store.get('iconId', 'target'),
  selectedId: null,
  draft: null,          // { kind, coords:[[lng,lat]], cursor }
  history: [],
  base: ((b) => (b === 'osm' ? 'topo' : b))(store.get('base', 'orto')),
  labels: store.get('labels', false),
  is3d: store.get('is3d', false),
  fmt: store.get('fmt', 'dd'),
};
const featById = (id) => state.features.find((f) => f.id === id);

function pushHistory() {
  state.history.push(JSON.stringify(state.features));
  if (state.history.length > 60) state.history.shift();
}
function commit() {
  store.set('features', state.features);
  renderFeatures();
  if (Side.current === 'feature') Side.refresh();
}
function undo() {
  if (state.draft) { removeLastVertex(); return; }
  const prev = state.history.pop();
  if (!prev) { toast('Nie ma czego cofnąć'); return; }
  state.features = JSON.parse(prev);
  if (state.selectedId && !featById(state.selectedId)) { state.selectedId = null; if (Side.current === 'feature') Side.close(); }
  commit();
  toast('Cofnięto');
}

/* =====================================================================
   Mapa
   ===================================================================== */
if (!window.maplibregl) {
  $('#bootError').hidden = false;
  throw new Error('Brak MapLibre – uruchom przez server.py');
}

const BASES = {
  orto: { tiles: ['/tiles/orto/{z}/{x}/{y}'], maxzoom: 20, attribution: 'Ortofotomapa © GUGiK' },
  sat: { tiles: ['/tiles/sat/{z}/{x}/{y}'], maxzoom: 19, attribution: 'Zdjęcia © Esri, Maxar, Earthstar Geographics' },
  topo: { tiles: ['/tiles/topo/{z}/{x}/{y}'], maxzoom: 19, attribution: 'Mapa topograficzna © GUGiK (BDOT10k, BDOO)' },
};
/* napisy nakładane na zdjęcia (przezroczyste kafelki) */
const LABELS = {
  roads: { tiles: ['/tiles/roads/{z}/{x}/{y}'], minzoom: 6, maxzoom: 19, key: 'lblRoads', attribution: 'Drogi © Esri' },
  lbl: { tiles: ['/tiles/lbl/{z}/{x}/{y}'], minzoom: 6, maxzoom: 19, key: 'lblNames', attribution: 'Nazwy: PRNG © GUGiK' },
  adr: { tiles: ['/tiles/adr/{z}/{x}/{y}'], minzoom: 15, maxzoom: 20, key: 'lblAddr', attribution: 'Ulice i adresy © GUGiK (PRG)' },
};
const EMPTY_FC = { type: 'FeatureCollection', features: [] };
const view = store.get('view', { center: [19.4, 52.1], zoom: 6, bearing: 0, pitch: 0 });

const style = {
  version: 8,
  sources: {
    ...Object.fromEntries(Object.entries(BASES).map(([k, b]) => [`base-${k}`,
      { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution }])),
    ...Object.fromEntries(Object.entries(LABELS).map(([k, l]) => [`lbl-${k}`,
      { type: 'raster', tiles: l.tiles, tileSize: 256, minzoom: l.minzoom, maxzoom: l.maxzoom, attribution: l.attribution }])),
    dem: { type: 'raster-dem', tiles: ['/tiles/dem/{z}/{x}/{y}'], tileSize: 256, maxzoom: 15, encoding: 'terrarium',
      attribution: 'Teren: Terrain Tiles (AWS Open Data)' },
    draw: { type: 'geojson', data: EMPTY_FC },
    areas: { type: 'geojson', data: EMPTY_FC },
    grid: { type: 'geojson', data: EMPTY_FC },
    aux: { type: 'geojson', data: EMPTY_FC },
    ticks: { type: 'geojson', data: EMPTY_FC },
    radar: { type: 'geojson', data: EMPTY_FC },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0b0f14' } },
    ...Object.keys(BASES).map((k) => ({ id: `base-${k}`, type: 'raster', source: `base-${k}`,
      layout: { visibility: k === state.base ? 'visible' : 'none' } })),
    ...Object.entries(LABELS).map(([k, l]) => ({ id: `lbl-${k}`, type: 'raster', source: `lbl-${k}`, minzoom: l.minzoom,
      layout: { visibility: 'none' } })),
    { id: 'areas-fill', type: 'fill', source: 'areas',
      paint: { 'fill-color': '#4cd98a', 'fill-opacity': ['case', ['==', ['get', 'pending'], true], 0.12, 0.04] } },
    { id: 'areas-line', type: 'line', source: 'areas',
      paint: { 'line-color': '#4cd98a', 'line-width': 2, 'line-dasharray': [3, 2] } },
    { id: 'grid-line', type: 'line', source: 'grid', paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': 1 } },
    { id: 'aux-fill', type: 'fill', source: 'aux', filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['coalesce', ['get', 'op'], 0.15] } },
    { id: 'aux-line', type: 'line', source: 'aux', filter: ['all', ['!=', ['get', 'dash'], true], ['!=', ['get', 'noline'], true]],
      paint: { 'line-color': ['get', 'color'], 'line-width': 1.6, 'line-opacity': 0.85 } },
    { id: 'aux-dash', type: 'line', source: 'aux', filter: ['all', ['==', ['get', 'dash'], true], ['!=', ['get', 'noline'], true]],
      paint: { 'line-color': ['get', 'color'], 'line-width': 1.6, 'line-opacity': 0.85, 'line-dasharray': [4, 3] } },
    { id: 'draw-fill', type: 'fill', source: 'draw', filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.18 } },
    { id: 'draw-casing', type: 'line', source: 'draw', filter: ['!=', ['get', 'draft'], true],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#000', 'line-opacity': 0.55, 'line-width': ['case', ['==', ['get', 'sel'], true], 9, 6] } },
    { id: 'draw-line', type: 'line', source: 'draw', filter: ['!=', ['get', 'draft'], true],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['==', ['get', 'sel'], true], 5, 3] } },
    { id: 'draw-draft', type: 'line', source: 'draw', filter: ['==', ['get', 'draft'], true],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [2, 1.5] } },
    { id: 'route-ticks', type: 'circle', source: 'ticks', minzoom: 13,
      paint: { 'circle-radius': ['case', ['==', ['get', 'major'], true], 3.6, 2.2], 'circle-color': '#ffffff',
        'circle-stroke-color': '#001018', 'circle-stroke-width': 1.2 } },
    { id: 'radar-track', type: 'line', source: 'radar', filter: ['==', ['get', 'kind'], 'track'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 2.2, 'line-opacity': 0.75 } },
    { id: 'radar-vec', type: 'line', source: 'radar', filter: ['==', ['get', 'kind'], 'vec'],
      paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-dasharray': [1.5, 1.5] } },
    { id: 'radar-op', type: 'line', source: 'radar', filter: ['==', ['get', 'kind'], 'op'],
      paint: { 'line-color': ['get', 'color'], 'line-width': 1, 'line-opacity': 0.5, 'line-dasharray': [2, 3] } },
  ],
};

const map = new maplibregl.Map({
  container: 'map', style, center: view.center, zoom: view.zoom, bearing: view.bearing, pitch: view.pitch,
  maxZoom: 21, maxPitch: 80, attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 140 }), 'bottom-left');
new ResizeObserver(() => map.resize()).observe($('#map'));

map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
  if (Side.current === 'offline') updatePrefetchEstimate();
});
map.on('zoom', () => { $('#stZoom').textContent = `z ${map.getZoom().toFixed(1)}`; });
map.on('rotate', updateLegArrows);

function setBase(id) {
  state.base = id;
  store.set('base', id);
  for (const k of Object.keys(BASES)) map.setLayoutProperty(`base-${k}`, 'visibility', k === id ? 'visible' : 'none');
  $$('#baseSeg button').forEach((b) => b.classList.toggle('on', b.dataset.base === id));
  applyLabels();
}
/* napisy (H): nazwy miejscowości, ulice i numery domów, drogi */
function applyLabels() {
  const show = state.labels && (state.base !== 'topo' || settings.lblOnTopo);
  for (const [k, l] of Object.entries(LABELS)) {
    try { map.setLayoutProperty(`lbl-${k}`, 'visibility', show && settings[l.key] ? 'visible' : 'none'); } catch { /* styl się ładuje */ }
  }
  const b = $('#btnLabels');
  if (b) { b.classList.toggle('on', !!state.labels); b.classList.toggle('dim', !!state.labels && !show); }
}
function setLabels(on) {
  state.labels = on;
  store.set('labels', on);
  applyLabels();
  if (on && state.base === 'topo' && !settings.lblOnTopo) toast('Mapa topograficzna ma własne napisy – nakładka działa na Orto i Satelicie (zmienisz w Ustawieniach)');
}
function set3D(on, animate = true) {
  state.is3d = on;
  store.set('is3d', on);
  map.setTerrain(on ? { source: 'dem', exaggeration: settings.exag } : null);
  if (animate) map.easeTo({ pitch: on ? Math.max(map.getPitch(), 60) : 0, duration: 600 });
  $('#btn3d').classList.toggle('on', on);
}

/* =====================================================================
   Renderowanie obiektów
   ===================================================================== */
let markers = [];          // markery obiektów
let draftMarkers = [];     // wierzchołki rysowanego obiektu
let legEls = [];           // etykiety odcinków tras (do obracania strzałek)
let pickMarker = null;     // pinezka wskazanego punktu

function featureGeoJSON(f) {
  const props = { id: f.id, kind: f.kind, color: f.color, sel: f.id === state.selectedId, draft: false };
  if (f.kind === 'polygon') return { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...f.coords, f.coords[0]]] } };
  if (['line', 'freehand', 'route', 'shot'].includes(f.kind)) return { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: f.coords } };
  return null;
}

function updateDrawSource() {
  const feats = state.features.map(featureGeoJSON).filter(Boolean);
  const d = state.draft;
  if (d && d.coords.length) {
    const pts = d.cursor && d.kind !== 'freehand' ? [...d.coords, d.cursor] : [...d.coords];
    const props = { id: '_draft', kind: d.kind, color: d.kind === 'route' ? routeColor() : state.color, sel: false, draft: true };
    if (d.kind === 'polygon' && pts.length >= 3) feats.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]]] } });
    else if (pts.length >= 2) feats.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: pts } });
  }
  map.getSource('draw')?.setData({ type: 'FeatureCollection', features: feats });
}

const routeColor = () => (state.color === COLORS[0] ? '#3ad0ff' : state.color);

function legInfo(a, b) {
  const r = GEO.inverse(a[1], a[0], b[1], b[0]);
  return { az: r.az, mag: norm360(r.az - settings.decl), dist: r.dist };
}
function azText(info, decimals = 0) {
  const g = `${info.az.toFixed(decimals)}°`, m = `${info.mag.toFixed(decimals)}°`;
  if (settings.azMode === 'geo') return g;
  if (settings.azMode === 'mag') return `M ${m}`;
  return `${g} <small>M ${m}</small>`;
}
const azPlain = (info, dec = 1) => (settings.azMode === 'geo' ? `${info.az.toFixed(dec)}°`
  : settings.azMode === 'mag' ? `${info.mag.toFixed(dec)}° (mag.)` : `${info.az.toFixed(dec)}° (mag. ${info.mag.toFixed(dec)}°)`);

function makeIconMarker(f) {
  const ic = iconById(f.icon);
  const size = ICON_SIZES[f.size || 'M'];
  const el = document.createElement('div');
  el.className = 'mk mk-icon' + (f.id === state.selectedId ? ' sel' : '');
  el.style.color = f.color;
  el.innerHTML = `<div class="mk-badge" style="width:${size}px;height:${size}px">${iconHTML(ic)}</div>` +
    (f.label ? `<div class="mk-label">${esc(f.label)}</div>` : '');
  const m = new maplibregl.Marker({ element: el, draggable: state.tool === 'select', anchor: 'center' })
    .setLngLat(f.coords).addTo(map);
  el.addEventListener('click', (ev) => { ev.stopPropagation(); onFeatureClick(f.id); });
  m.on('dragstart', pushHistory);
  m.on('dragend', () => { const ll = m.getLngLat(); f.coords = [ll.lng, ll.lat]; commit(); });
  return m;
}

function makeRouteMarkers(f) {
  const out = [];
  f.coords.forEach((c, i) => {
    const el = document.createElement('div');
    el.className = 'mk mk-wp' + (i === 0 ? ' start' : '');
    el.textContent = i + 1;
    el.title = `WP${i + 1}`;
    const m = new maplibregl.Marker({ element: el, draggable: state.tool === 'select' }).setLngLat(c).addTo(map);
    el.addEventListener('click', (ev) => { ev.stopPropagation(); onFeatureClick(f.id); });
    m.on('dragstart', pushHistory);
    m.on('drag', () => { const ll = m.getLngLat(); f.coords[i] = [ll.lng, ll.lat]; updateDrawSource(); rebuildLegs(f); window.Compass?.updateMarks(); });
    m.on('dragend', () => commit());
    out.push(m);
  });
  return out;
}

const legMarkersByRoute = new Map();
function rebuildLegs(f) {
  (legMarkersByRoute.get(f.id) || []).forEach((m) => m.remove());
  legEls = legEls.filter((l) => l.route !== f.id);
  const ms = [];
  for (let i = 1; i < f.coords.length; i++) {
    const a = f.coords[i - 1], b = f.coords[i];
    const info = typeof legFull === 'function' ? legFull(a, b) : legInfo(a, b);
    const el = document.createElement('div');
    el.className = 'mk-leg' + (state.pilot?.on && state.pilot.routeId === f.id && state.pilot.leg === i ? ' active' : '');
    el.innerHTML = `<svg class="arr" viewBox="0 0 12 12"><path d="M6 1l4 9-4-2.2L2 10z" fill="currentColor"/></svg>` +
      `<span>${azText(info)}</span>` +
      (info.hdg != null && windOn() ? `<em title="Kurs do ustawienia z poprawką na wiatr">ust. ${hdgShown(info).toFixed(0)}°</em>` : '') +
      `<small>· ${fmtDist(info.dist)}${info.time != null ? ` · ${fmtTime(info.time)}` : ''}</small>`;
    const m = new maplibregl.Marker({ element: el }).setLngLat([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]).addTo(map);
    legEls.push({ route: f.id, el: el.querySelector('.arr'), az: info.az });
    ms.push(m);
  }
  legMarkersByRoute.set(f.id, ms);
  updateLegArrows();
}
function updateLegArrows() {
  const b = map.getBearing();
  for (const l of legEls) l.el.style.transform = `rotate(${l.az - b}deg)`;
}

function renderFeatures() {
  updateDrawSource();
  markers.forEach((m) => m.remove());
  markers = [];
  legMarkersByRoute.forEach((ms) => ms.forEach((m) => m.remove()));
  legMarkersByRoute.clear();
  legEls = [];
  for (const f of state.features) {
    if (f.kind === 'icon') markers.push(makeIconMarker(f));
    if (f.kind === 'route') { markers.push(...makeRouteMarkers(f)); rebuildLegs(f); }
    if (f.kind === 'shot') markers.push(...makeShotMarkers(f));
  }
  if (typeof updateTicks === 'function') updateTicks();
  if (typeof schedulePilotPush === 'function') schedulePilotPush();
  window.Compass?.updateMarks();
}

function renderDraftMarkers() {
  const bar = $('#draftBar');
  if (bar) bar.hidden = !(state.draft && state.draft.coords.length && ['line', 'polygon', 'route'].includes(state.draft.kind));
  draftMarkers.forEach((m) => m.remove());
  draftMarkers = [];
  const d = state.draft;
  if (!d || d.kind === 'freehand') return;
  d.coords.forEach((c, i) => {
    const el = document.createElement('div');
    if (d.kind === 'route') { el.className = 'mk-wp' + (i === 0 ? ' start' : ''); el.textContent = i + 1; } else el.className = 'mk-vertex';
    el.style.pointerEvents = 'none';
    draftMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(c).addTo(map));
  });
}

/* =====================================================================
   Narzędzia
   ===================================================================== */
const TOOLS = [
  { id: 'select', key: 'V', name: 'Zaznacz / przesuń', desc: 'Kliknij obiekt, aby go edytować w panelu. Przeciągaj ikony, punkty trasy i pozycję drona.', svg: '<path d="M5 3l14 8-6 2-2 6z"/>' },
  { id: 'coords', key: 'C', name: 'Współrzędne punktu', desc: 'Kliknij punkt – współrzędne w wybranym formacie trafią do schowka. Panel pokaże wszystkie formaty.', svg: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>' },
  { id: 'icon', key: 'I', name: 'Postaw ikonę', desc: 'Stawia ikonę wybraną na pasku u góry mapy. Ikonę można też przeciągnąć z paska na mapę.', svg: '<path d="M12 21s-6-5.5-6-10.5a6 6 0 0 1 12 0C18 15.5 12 21 12 21z"/><path d="M12 7.5v6M9 10.5h6"/>' },
  { id: 'route', key: 'R', name: 'Trasa z azymutami', desc: 'Punkty WP z kursem, odległością i czasem do następnego punktu. Przy wietrze – kurs z poprawką.', svg: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="M7 17l4-4 2 2 4.5-7.5"/><path d="M14 4h5v5"/>' },
  { id: 'bearing', key: 'N', name: 'Namiar (azymut + odległość)', desc: 'Kliknij swoją pozycję, wpisz azymut i odległość – aplikacja wyznaczy punkt i poda jego współrzędne.', svg: '<circle cx="6" cy="18" r="2.2"/><path d="M7.6 16.4L18 6"/><path d="M13 6h5v5"/><path d="M6 11a7 7 0 0 1 7 7"/>' },
  { id: 'resect', key: 'B', name: 'Wcięcie wstecz – pozycja drona', desc: 'Pozycja drona bez GPS: kursy drona na 2–3 obiekty widoczne w kamerze, wskazane na mapie.', svg: '<circle cx="12" cy="13" r="2.5"/><path d="M4 4l6.4 7.4M20 4l-6.4 7.4M12 22v-6.5"/><circle cx="4" cy="4" r="1.6"/><circle cx="20" cy="4" r="1.6"/>' },
  { id: 'camera', key: 'A', name: 'Kamera drona – namiar i ślad kadru', desc: 'Z kursu, wysokości H i kąta gimbala: punkt na środku kadru i obszar widziany przez kamerę – albo odwrotnie, pozycja drona ze znanego celu.', svg: '<path d="M3 8h3l2-3h8l2 3h3v11H3z"/><circle cx="12" cy="13" r="3.5"/><path d="M12 13l5 7"/>' },
  { id: 'search', key: 'Q', name: 'Wzorzec przeszukiwania', desc: 'Kliknij punkt startowy: rozszerzający się kwadrat, pasy równoległe albo sektor – gotowa trasa z kursami.', svg: '<path d="M12 12h3v-3H9v6h9V6H6v12h12"/>' },
  { id: 'line', key: 'L', name: 'Linia', desc: 'Rysuje linię z punktów i mierzy jej długość.', svg: '<path d="M4 18l5-7 5 4 6-9"/>' },
  { id: 'polygon', key: 'P', name: 'Obszar', desc: 'Rysuje obszar i liczy jego pole oraz obwód.', svg: '<path d="M12 3l8 6-3 10H7L4 9z"/>' },
  { id: 'freehand', key: 'F', name: 'Rysuj odręcznie', desc: 'Przytrzymaj przycisk myszy i rysuj na mapie jak pisakiem.', svg: '<path d="M4 20c3-1 4-5 7-5s3 3 6 2 3-6 3-9"/><path d="M15 4l5 5"/>' },
  { id: 'area', key: 'O', name: 'Obszar offline', desc: 'Zaznacz prostokątem miejsce lotów – mapy pobiorą się w pełnej szczegółowości do pracy bez internetu.', svg: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><path d="M12 8v7M9 12l3 3 3-3"/>' },
  { id: 'erase', key: 'X', name: 'Usuń obiekt', desc: 'Kliknij obiekt na mapie, aby go usunąć (Ctrl+Z przywróci).', svg: '<path d="M16 3l5 5-11 11H5v-5z"/><path d="M12 7l5 5M3 21h18"/>' },
];
const DRAW_TOOLS = ['line', 'polygon', 'route', 'freehand'];

function buildToolbar() {
  const tb = $('#toolbar');
  tb.innerHTML = TOOLS.map((t) => `<button class="tool" data-tool="${t.id}">` +
    `<svg viewBox="0 0 24 24">${t.svg}</svg><span class="k">${t.key}</span></button>`).join('') +
    `<div class="tool-sep"></div>
     <button class="tool" id="btnLog"><svg viewBox="0 0 24 24"><path d="M6 3h10l3 3v15H6z"/><path d="M9 9h7M9 13h7M9 17h4"/></svg><span class="k">J</span></button>
     <button class="tool" id="btnUndo"><svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg></button>
     <div class="tool-sep"></div>
     <div class="swatches">${COLORS.map((c) => `<div class="swatch" data-color="${c}" style="background:${c}"></div>`).join('')}</div>`;
  tb.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tool]'); if (t) setTool(t.dataset.tool);
    const s = e.target.closest('[data-color]'); if (s) setColor(s.dataset.color);
  });
  $('#btnUndo').addEventListener('click', undo);
  $('#btnLog').addEventListener('click', () => Side.toggle('log'));
  setColor(state.color, false);
}

function setColor(c, applyToSelected = true) {
  state.color = c;
  store.set('color', c);
  $$('.swatch').forEach((s) => s.classList.toggle('on', s.dataset.color === c));
  const f = applyToSelected && featById(state.selectedId);
  if (f) { pushHistory(); f.color = c; commit(); }
  if (state.draft) updateDrawSource();
  $$('#iconBar .ib').forEach((b) => { b.style.color = c; });
}

const HINTS = {
  coords: () => `Kliknij punkt – współrzędne trafią do schowka (${FORMATS.find((f) => f.id === state.fmt).label})`,
  icon: () => `Kliknij, aby postawić: „${iconById(state.iconId).name}” · możesz też przeciągnąć ikonę z paska`,
  route: () => (IS_ANDROID ? 'Dotykaj kolejne punkty trasy · przyciski na mapie: Zakończ / Cofnij punkt / Anuluj' : 'Klikaj kolejne punkty trasy · Enter / dwuklik = koniec · Backspace = cofnij punkt · Esc = anuluj'),
  line: () => (IS_ANDROID ? 'Dotykaj kolejne punkty · przyciski na mapie: Zakończ / Cofnij punkt / Anuluj' : 'Klikaj kolejne punkty · Enter / dwuklik = koniec · Backspace = cofnij punkt · Esc = anuluj'),
  polygon: () => (IS_ANDROID ? 'Dotykaj wierzchołki obszaru · przyciski na mapie: Zakończ / Cofnij punkt / Anuluj' : 'Klikaj wierzchołki obszaru · Enter / dwuklik = koniec · Esc = anuluj'),
  freehand: () => 'Przytrzymaj przycisk i rysuj',
  erase: () => 'Kliknij obiekt, aby go usunąć',
  area: () => 'Przeciągnij prostokąt wokół miejsca lotów – pobierze się w pełnej szczegółowości',
  bearing: () => 'Kliknij punkt startowy (swoją pozycję), potem wpisz azymut i odległość w panelu',
  resect: () => 'Kliknij obiekt widoczny w kamerze drona i wpisz kurs, pod którym dron go widzi (min. 2 obiekty)',
  camera: () => (state.cam.mode === 'fwd' ? 'Kliknij mapę, aby ustawić pozycję drona – uzupełnij kurs, H i kąt gimbala w panelu' : 'Kliknij cel widoczny na środku kadru – aplikacja wyznaczy pozycję drona'),
  search: () => 'Kliknij punkt startowy (datum) wzorca przeszukiwania, parametry ustawisz w panelu',
};

function setTool(id) {
  if (state.draft) finishDraft(true);
  state.tool = id;
  $$('.tool[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === id));
  const cont = map.getContainer();
  cont.classList.toggle('map-cursor-cross', ['coords', 'icon', 'area', 'bearing', 'resect', 'camera', 'search', ...DRAW_TOOLS].includes(id));
  if (id === 'camera') Side.open('camera');
  if (id === 'search') Side.open('search');
  cont.classList.toggle('map-cursor-erase', id === 'erase');
  if (DRAW_TOOLS.includes(id)) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
  if (id === 'freehand' || id === 'area') map.dragPan.disable(); else map.dragPan.enable();
  const hint = $('#drawHint');
  hint.textContent = HINTS[id] ? HINTS[id]() : '';
  $('#stDefault').hidden = !!HINTS[id];
  $('#stTool').textContent = TOOLS.find((t) => t.id === id).name;
  $$('#iconBar .ib').forEach((b) => b.classList.toggle('on', id === 'icon' && b.dataset.icon === state.iconId));
  renderFeatures(); // przełącza możliwość przeciągania markerów
}

/* ---------- pasek ikon ---------- */
function buildIconBar() {
  const bar = $('#iconBar');
  bar.innerHTML = allIcons().map((ic) => `<button class="ib" data-icon="${esc(ic.id)}" data-tip-title="${esc(ic.name)}" data-tip="Kliknij i postaw na mapie albo przeciągnij ikonę na mapę." draggable="true" style="color:${state.color}">${iconHTML(ic)}</button>`).join('');
  $$('#iconBar .ib').forEach((b) => b.classList.toggle('on', state.tool === 'icon' && b.dataset.icon === state.iconId));
}
$('#iconBar').addEventListener('click', (e) => {
  const b = e.target.closest('.ib'); if (!b) return;
  state.iconId = b.dataset.icon; store.set('iconId', state.iconId);
  const f = featById(state.selectedId);
  if (f && f.kind === 'icon' && state.tool === 'select') { pushHistory(); f.icon = state.iconId; commit(); return; }
  setTool('icon');
});
$('#iconBar').addEventListener('dragstart', (e) => {
  const b = e.target.closest('.ib'); if (!b) return;
  e.dataTransfer.setData('text/x-djs-icon', b.dataset.icon);
  e.dataTransfer.effectAllowed = 'copy';
});
map.getContainer().addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-djs-icon')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
map.getContainer().addEventListener('drop', (e) => {
  const id = e.dataTransfer.getData('text/x-djs-icon'); if (!id) return;
  e.preventDefault();
  const r = map.getContainer().getBoundingClientRect();
  const ll = map.unproject([e.clientX - r.left, e.clientY - r.top]);
  state.iconId = id; store.set('iconId', id);
  addIcon(ll);
});

function addIcon(ll) {
  pushHistory();
  const f = { id: uid(), kind: 'icon', coords: [ll.lng, ll.lat], icon: state.iconId, color: state.color, size: 'M', label: '' };
  state.features.push(f);
  state.selectedId = f.id;
  commit();
  Side.open('feature', f.id);
}

/* ---------- rysowanie ---------- */
function snapLngLat(ll, point) {
  let best = null, bestD = 14;
  for (const f of state.features) {
    const pts = f.kind === 'icon' ? [f.coords] : f.kind === 'route' ? f.coords : [];
    for (const c of pts) {
      const p = map.project(c);
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bestD) { bestD = d; best = c; }
    }
  }
  return best ? [best[0], best[1]] : [ll.lng, ll.lat];
}

function addVertex(ll, point) {
  const c = snapLngLat(ll, point);
  if (!state.draft) state.draft = { kind: state.tool, coords: [], cursor: null };
  state.draft.coords.push(c);
  renderDraftMarkers();
  updateDrawSource();
}
function removeLastVertex() {
  const d = state.draft; if (!d) return;
  d.coords.pop();
  if (!d.coords.length) { cancelDraft(); return; }
  renderDraftMarkers(); updateDrawSource();
}
function cancelDraft() {
  state.draft = null;
  renderDraftMarkers(); updateDrawSource();
  $('#cursorTip').hidden = true;
}
function finishDraft(silent = false) {
  const d = state.draft; if (!d) return;
  const coords = d.coords.filter((c, i, arr) => {
    if (i === 0) return true;
    const p1 = map.project(arr[i - 1]), p2 = map.project(c);
    return Math.hypot(p1.x - p2.x, p1.y - p2.y) > 2;
  });
  const min = d.kind === 'polygon' ? 3 : 2;
  state.draft = null;
  renderDraftMarkers();
  $('#cursorTip').hidden = true;
  if (coords.length < min) { updateDrawSource(); if (!silent) toast('Za mało punktów'); return; }
  pushHistory();
  const f = { id: uid(), kind: d.kind, coords, color: d.kind === 'route' ? routeColor() : state.color, label: '' };
  if (d.kind === 'route') f.label = `Trasa ${state.features.filter((x) => x.kind === 'route').length + 1}`;
  state.features.push(f);
  state.selectedId = f.id;
  commit();
  if (!silent) Side.open('feature', f.id);
}

function hitFeature(point) {
  const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
  const hit = map.queryRenderedFeatures(box, { layers: ['draw-line', 'draw-fill'] }).find((f) => !f.properties.draft);
  return hit ? hit.properties.id : null;
}

function deleteFeature(id) {
  pushHistory();
  state.features = state.features.filter((f) => f.id !== id);
  if (state.selectedId === id) { state.selectedId = null; if (Side.current === 'feature') Side.close(); }
  commit();
}

function selectFeature(id) {
  state.selectedId = id;
  renderFeatures();
  if (id) Side.open('feature', id);
  else if (Side.current === 'feature') Side.close();
}

function onFeatureClick(id) {
  if (state.tool === 'erase') { deleteFeature(id); return; }
  if (state.tool === 'select') selectFeature(id);
  else if (state.tool === 'coords') { const f = featById(id); if (f?.kind === 'icon') showCoords(f.coords[1], f.coords[0], true); }
  else if (state.tool === 'bearing') { const f = featById(id); if (f?.kind === 'icon') setShotOrigin([...f.coords]); else if (f?.kind === 'shot') setShotOrigin([...f.coords[1]]); }
  else if (state.tool === 'resect') { const f = featById(id); if (f?.kind === 'icon') addObs([...f.coords], f.label || iconById(f.icon).name); }
  else if (state.tool === 'camera') {
    const f = featById(id); if (f?.kind !== 'icon') return;
    if (state.cam.mode === 'inv') { state.cam.target = [...f.coords]; saveCam(); } else setDrone([...f.coords], `ikona ${f.label || iconById(f.icon).name}`);
    Side.open('camera'); runCamera();
  } else if (state.tool === 'search') { const f = featById(id); if (f?.kind === 'icon') setSearchDatum([...f.coords]); }
}

/* ---------- zdarzenia mapy ---------- */
const isMarkerEvent = (e) => e.originalEvent?.target?.closest?.('.mk');

map.on('click', (e) => {
  if (isMarkerEvent(e)) return;
  const t = state.tool;
  if (t === 'coords') showCoords(e.lngLat.lat, e.lngLat.lng, true);
  else if (t === 'icon') addIcon(e.lngLat);
  else if (['line', 'polygon', 'route'].includes(t)) addVertex(e.lngLat, e.point);
  else if (t === 'erase') { const id = hitFeature(e.point); if (id) deleteFeature(id); }
  else if (t === 'select') selectFeature(hitFeature(e.point));
  else if (t === 'bearing') setShotOrigin(snapLngLat(e.lngLat, e.point));
  else if (t === 'resect') addObs(snapLngLat(e.lngLat, e.point));
  else if (t === 'camera') {
    const c = snapLngLat(e.lngLat, e.point);
    if (state.cam.mode === 'fwd') setDrone(c, 'wskazana (kamera)'); else { state.cam.target = c; saveCam(); }
    Side.open('camera'); runCamera();
  } else if (t === 'search') setSearchDatum(snapLngLat(e.lngLat, e.point));
});
$('#draftBar')?.addEventListener('click', (e) => {
  const a = e.target.closest('[data-draft]')?.dataset.draft;
  if (a === 'finish') finishDraft(); else if (a === 'undo') removeLastVertex(); else if (a === 'cancel') cancelDraft();
});
map.on('dblclick', (e) => {
  if (['line', 'polygon', 'route'].includes(state.tool) && state.draft) { e.preventDefault(); finishDraft(); }
});
map.getCanvas().addEventListener('contextmenu', (e) => e.preventDefault());
let lpTimer = null, lpStart = null;
map.on('touchstart', (e) => {
  clearTimeout(lpTimer); lpTimer = null;
  if ((e.originalEvent?.touches?.length || 1) !== 1) return;
  if (['freehand', 'area', 'line', 'polygon', 'route'].includes(state.tool)) return;
  lpStart = e.point;
  const ll = e.lngLat;
  lpTimer = setTimeout(() => { lpTimer = null; navigator.vibrate?.(25); showCoords(ll.lat, ll.lng, false); }, 650);
});
map.on('touchmove', (e) => { if (lpTimer && lpStart && Math.hypot(e.point.x - lpStart.x, e.point.y - lpStart.y) > 10) { clearTimeout(lpTimer); lpTimer = null; } });
map.on('touchend', () => { clearTimeout(lpTimer); lpTimer = null; });
map.on('movestart', () => { clearTimeout(lpTimer); lpTimer = null; });
map.on('contextmenu', (e) => {
  if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
  e.preventDefault?.();
  showCoords(e.lngLat.lat, e.lngLat.lng, false);
});

function onPointerMove(e) {
  const ll = e.lngLat;
  const pref = state.fmt === 'link' ? 'dd' : state.fmt;
  $('#stCursor').textContent = formatCoord(pref, ll.lat, ll.lng);
  const d = state.draft;
  if (!d) { cursorRelTip(e); return; }
  if (d.kind === 'freehand') {
    if (!freehandActive) return;
    const last = map.project(d.coords[d.coords.length - 1]);
    if (Math.hypot(last.x - e.point.x, last.y - e.point.y) > 4) { d.coords.push([ll.lng, ll.lat]); updateDrawSource(); }
    return;
  }
  d.cursor = [ll.lng, ll.lat];
  updateDrawSource();
  window.Compass?.updateMarks();
  const tip = $('#cursorTip');
  if (d.coords.length) {
    const info = legInfo(d.coords[d.coords.length - 1], d.cursor);
    tip.innerHTML = d.kind === 'route'
      ? `WP${d.coords.length}→WP${d.coords.length + 1}: <b>${azText(info, 1)}</b> · ${fmtDist(info.dist)}`
      : `${fmtDist(info.dist)} · ${info.az.toFixed(1)}°`;
    tip.style.left = `${e.point.x}px`; tip.style.top = `${e.point.y}px`;
    tip.hidden = false;
  }
}
function cursorRelTip(e) {
  const tip = $('#cursorTip');
  const ll = [e.lngLat.lng, e.lngLat.lat];
  let html = '';
  if (state.tool === 'bearing' && state.shotOrigin) {
    const r = legInfo(state.shotOrigin, ll);
    html = `od punktu: <b>${r.az.toFixed(1)}°</b> <small>mag. ${r.mag.toFixed(1)}°</small> · ${fmtDist(r.dist)}`;
  } else if (settings.relTip && state.drone?.pos && !['freehand', 'area'].includes(state.tool)) {
    html = `<span class="tip-drone">dron →</span> ${relText(ll)}`;
  }
  tip.hidden = !html;
  if (html) { tip.innerHTML = html; tip.style.left = `${e.point.x}px`; tip.style.top = `${e.point.y}px`; }
}
map.on('mousemove', onPointerMove);
map.on('touchmove', onPointerMove);
map.getCanvas().addEventListener('mouseleave', () => { $('#cursorTip').hidden = true; });

let freehandActive = false;
function freehandStart(e) {
  if (state.tool !== 'freehand') return;
  e.preventDefault?.();
  freehandActive = true;
  state.draft = { kind: 'freehand', coords: [[e.lngLat.lng, e.lngLat.lat]], cursor: null };
}
function freehandEnd() {
  if (!freehandActive) return;
  freehandActive = false;
  finishDraft(true);
}
map.on('mousedown', freehandStart);
map.on('touchstart', freehandStart);
map.on('mouseup', freehandEnd);
map.on('touchend', freehandEnd);

/* ---------- obszary offline (prostokąt) ---------- */
let areaDrag = null;          // { start:[lng,lat], end:[lng,lat] }
let pendingArea = null;       // bbox [w,s,e,n] czekający na zapis
const rectBbox = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
function areaStart(e) {
  if (state.tool !== 'area') return;
  e.preventDefault?.();
  areaDrag = { start: [e.lngLat.lng, e.lngLat.lat], end: [e.lngLat.lng, e.lngLat.lat], p0: e.point };
}
function areaMove(e) {
  if (!areaDrag) return;
  areaDrag.end = [e.lngLat.lng, e.lngLat.lat];
  pendingArea = rectBbox(areaDrag.start, areaDrag.end);
  renderAreas();
}
function areaEnd(e) {
  if (!areaDrag) return;
  const p0 = areaDrag.p0, p1 = e.point || p0;
  areaDrag = null;
  if (Math.abs(p1.x - p0.x) < 12 || Math.abs(p1.y - p0.y) < 12) { pendingArea = null; renderAreas(); toast('Przeciągnij większy prostokąt'); return; }
  setTool('select');
  Side.open('offline', { newArea: pendingArea });
}
map.on('mousedown', areaStart);
map.on('touchstart', areaStart);
map.on('mousemove', areaMove);
map.on('touchmove', areaMove);
map.on('mouseup', areaEnd);
map.on('touchend', areaEnd);

let areas = [];
let areaMarkers = [];
const bboxPoly = (b) => [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]];
function renderAreas() {
  const feats = areas.map((a) => ({ type: 'Feature', properties: { id: a.id, pending: false }, geometry: { type: 'Polygon', coordinates: bboxPoly(a.bbox) } }));
  if (pendingArea) feats.push({ type: 'Feature', properties: { id: '_pending', pending: true }, geometry: { type: 'Polygon', coordinates: bboxPoly(pendingArea) } });
  map.getSource('areas')?.setData({ type: 'FeatureCollection', features: feats });
  areaMarkers.forEach((m) => m.remove());
  areaMarkers = areas.map((a) => {
    const el = document.createElement('div');
    el.className = 'mk mk-area';
    el.textContent = a.name + (a.complete ? ' ✓' : '');
    el.title = 'Obszar offline – kliknij, aby zobaczyć szczegóły';
    el.addEventListener('click', (ev) => { ev.stopPropagation(); Side.open('offline'); });
    return new maplibregl.Marker({ element: el, anchor: 'top-left' }).setLngLat([a.bbox[0], a.bbox[3]]).addTo(map);
  });
}
async function loadAreas() {
  try { areas = await (await fetch('/api/areas')).json(); } catch { areas = []; }
  renderAreas();
  if (Side.current === 'offline') Side.refresh();
}
const areaBounds = (b) => ({ getWest: () => b[0], getSouth: () => b[1], getEast: () => b[2], getNorth: () => b[3] });
const AREA_ZOOMS = [[17, '~0,7 m/px'], [18, '~0,4 m/px'], [19, '~0,2 m/px (maks. GUGiK poza miastami)'], [20, '~0,1 m/px (miasta)']];
function areaEstimate(b, zmax) {
  const orto = tileCount(areaBounds(b), 10, zmax, 20), dem = tileCount(areaBounds(b), 10, Math.min(zmax, 15), 15);
  const topo = tileCount(areaBounds(b), 10, Math.min(zmax, 18), 19);
  const lbl = topo, adr = zmax >= 15 ? tileCount(areaBounds(b), 15, Math.min(zmax, 19), 20) : 0;
  return { n: orto + dem + topo + lbl + adr, mb: orto * 0.025 + dem * 0.05 + topo * 0.02 + (lbl + adr) * 0.004 };
}
const fmtMB = (mb) => (mb < 1024 ? `${Math.max(1, Math.round(mb))} MB` : `${(mb / 1024).toFixed(1)} GB`);

/* =====================================================================
   Panel boczny
   ===================================================================== */
const Side = {
  current: null, ctx: null,
  open(id, ctx = null) {
    this.current = id; this.ctx = ctx;
    $('#side').hidden = false;
    $('#side').classList.add('side');
    this.refresh();
    $$('[data-panel]').forEach((b) => b.classList.toggle('on', b.dataset.panel === id));
  },
  refresh() {
    const p = PANELS[this.current]; if (!p) return;
    $('#sideTitle').textContent = typeof p.title === 'function' ? p.title(this.ctx) : p.title;
    p.render($('#sideBody'), this.ctx);
  },
  close() {
    if (this.current === 'coords' && pickMarker) { pickMarker.remove(); pickMarker = null; }
    if (this.current === 'offline' && pendingArea) { pendingArea = null; renderAreas(); }
    this.current = null; this.ctx = null;
    $('#side').hidden = true;
    $$('[data-panel]').forEach((b) => b.classList.remove('on'));
  },
  toggle(id) { if (this.current === id) this.close(); else this.open(id); },
};
$('#sideClose').addEventListener('click', () => Side.close());
$$('[data-panel]').forEach((b) => b.addEventListener('click', () => Side.toggle(b.dataset.panel)));

/* ---------- współrzędne punktu ---------- */
function showCoords(lat, lon, autoCopy) {
  if (pickMarker) pickMarker.remove();
  const el = document.createElement('div');
  el.innerHTML = '<svg class="mk-pin" viewBox="0 0 26 26"><circle cx="13" cy="13" r="8" fill="none" stroke="#000" stroke-width="4"/><circle cx="13" cy="13" r="8" fill="none" stroke="#ff5a5a" stroke-width="2"/><path d="M13 1v7M13 18v7M1 13h7M18 13h7" stroke="#ff5a5a" stroke-width="2"/></svg>';
  pickMarker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
  if (autoCopy) copyText(formatCoord(state.fmt, lat, lon), `Skopiowano: ${FORMATS.find((f) => f.id === state.fmt).label}`);
  Side.open('coords', { lat, lon });
}

function shareText(lat, lon, title = 'Punkt') {
  return `${title}\n${formatCoord('dd', lat, lon)}\nMGRS: ${formatCoord('mgrs', lat, lon)}\n${mapLink(lat, lon)}`;
}
async function sharePoint(lat, lon, title) {
  const text = shareText(lat, lon, title);
  if (IS_ANDROID) { window.NavAndroid.share(title, text); return; }
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copyText(text, 'Skopiowano opis punktu do schowka');
}

const demCache = new Map();
async function elevationAt(lat, lon) {
  const z = 14, n = 2 ** z;
  const xf = (lon + 180) / 360 * n;
  const r = lat * Math.PI / 180;
  const yf = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
  const x = Math.floor(xf), y = Math.floor(yf);
  const key = `${x}/${y}`;
  let ctx = demCache.get(key);
  if (!ctx) {
    const res = await fetch(`/tiles/dem/${z}/${x}/${y}`);
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
    ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    demCache.set(key, ctx);
  }
  const [R, G, B] = ctx.getImageData(Math.floor((xf - x) * 256), Math.floor((yf - y) * 256), 1, 1).data;
  return R * 256 + G + B / 256 - 32768;
}

function coordListHTML(lat, lon) {
  const rows = [...FORMATS].sort((a, b) => (a.id === state.fmt ? -1 : b.id === state.fmt ? 1 : 0));
  return `<div class="coord-list">${rows.map((f) => {
    const v = formatCoord(f.id, lat, lon);
    return `<div class="coord-row${f.id === state.fmt ? ' pref' : ''}"><span class="lbl">${f.label}</span>` +
      `<span class="val">${esc(f.id === 'link' ? 'Google Maps' : v)}</span><button class="copy" data-copy="${esc(v)}">Kopiuj</button></div>`;
  }).join('')}</div>`;
}

function qrHTML(text) {
  if (!window.qrcode) return '<div class="note">Brak biblioteki QR (uruchom raz z internetem).</div>';
  const qr = window.qrcode(0, 'M'); qr.addData(text); qr.make();
  return `<div class="qr"><img alt="Kod QR" src="${qr.createDataURL(5, 2)}"></div><div class="note">Zeskanuj telefonem – otworzy punkt w mapach.</div>`;
}

/* =====================================================================
   Definicje paneli
   ===================================================================== */
const PANELS = {
  coords: {
    title: 'Współrzędne punktu',
    render(body, { lat, lon }) {
      const pref = formatCoord(state.fmt, lat, lon);
      body.innerHTML = `
        <div class="coord-big"><span>${esc(state.fmt === 'link' ? formatCoord('dd', lat, lon) : pref)}</span><button class="copy" data-copy="${esc(pref)}">Kopiuj</button></div>
        <div class="note" id="elev">Wysokość terenu: …</div>
        <div class="btns">
          <button class="btn primary" id="cShare">Udostępnij</button>
          <button class="btn" id="cAll">Kopiuj wszystkie</button>
          <button class="btn" id="cQR">QR</button>
          <button class="btn" id="cIcon">Postaw ikonę</button>
        </div>
        <div class="btns">
          <button class="btn sm" id="cDrone">Tu jest dron</button>
          <button class="btn sm" id="cRings">Pierścienie stąd</button>
          <button class="btn sm" id="cShot">Namiar stąd</button>
          <button class="btn sm" id="cLos">Widoczność stąd</button>
        </div>
        ${state.drone?.pos ? `<div class="stats">Od drona: ${relText([lon, lat])}</div>` : ''}
        <div id="qrBox"></div>
        ${coordListHTML(lat, lon)}`;
      $('#cShare', body).onclick = () => sharePoint(lat, lon, 'Punkt');
      $('#cAll', body).onclick = () => copyText(FORMATS.map((f) => `${f.label}: ${formatCoord(f.id, lat, lon)}`).join('\n'), 'Skopiowano wszystkie formaty');
      $('#cQR', body).onclick = () => { const b = $('#qrBox', body); b.innerHTML = b.innerHTML ? '' : qrHTML(mapLink(lat, lon)); };
      $('#cIcon', body).onclick = () => { addIcon({ lng: lon, lat }); if (pickMarker) { pickMarker.remove(); pickMarker = null; } };
      $('#cDrone', body).onclick = () => { setDrone([lon, lat], 'wskazana ręcznie'); Side.refresh(); };
      $('#cRings', body).onclick = () => setRings([lon, lat], '');
      $('#cShot', body).onclick = () => { setTool('bearing'); setShotOrigin([lon, lat]); };
      $('#cLos', body).onclick = () => startLos([lon, lat], '');
      elevationAt(lat, lon).then((h) => {
        const el = $('#elev', body); if (!el) return;
        el.textContent = h == null ? 'Wysokość terenu: brak danych (offline?)' : `Wysokość terenu: ok. ${Math.round(h)} m n.p.m.`;
      }).catch(() => { const el = $('#elev', body); if (el) el.textContent = 'Wysokość terenu: brak danych'; });
    },
  },

  feature: {
    title: (id) => {
      const f = featById(id);
      return { icon: 'Ikona', line: 'Linia', polygon: 'Obszar', freehand: 'Rysunek', route: 'Trasa', shot: 'Namiar' }[f?.kind] || 'Obiekt';
    },
    render(body, id) {
      const f = featById(id);
      if (!f) { Side.close(); return; }
      let html = `<h3>Nazwa</h3><div class="row"><input type="text" id="fLabel" value="${esc(f.label)}" placeholder="Opis (opcjonalnie)" style="flex:1"></div>
        <h3>Kolor</h3><div class="btns">${COLORS.map((c) => `<div class="swatch${f.color === c ? ' on' : ''}" data-fcolor="${c}" style="background:${c}"></div>`).join('')}</div>`;

      if (f.kind === 'icon') {
        const [lon, lat] = f.coords;
        html += `<h3>Ikona</h3><div class="btns">${['S', 'M', 'L'].map((s) => `<button class="btn sm${(f.size || 'M') === s ? ' primary' : ''}" data-size="${s}">${s}</button>`).join('')}</div>
          <div class="icon-grid">${allIcons().map((ic) => `<button class="ic${ic.id === f.icon ? ' on' : ''}" data-ficon="${esc(ic.id)}" title="${esc(ic.name)}" style="color:${f.color};background:${ic.id === f.icon ? 'rgba(255,176,32,.15)' : 'transparent'}">${iconHTML(ic)}</button>`).join('')}</div>
          <h3>Pozycja</h3>
          <div class="coord-big"><span>${esc(formatCoord(state.fmt === 'link' ? 'dd' : state.fmt, lat, lon))}</span><button class="copy" data-copy="${esc(formatCoord(state.fmt, lat, lon))}">Kopiuj</button></div>
          <div class="btns"><button class="btn primary" id="fShare">Udostępnij</button><button class="btn" id="fAllFmt">Wszystkie formaty</button></div>
          ${state.drone?.pos ? `<div class="stats">Od drona: ${relText(f.coords)}</div>` : ''}
          <div class="btns"><button class="btn sm" id="fDrone">Tu jest dron</button><button class="btn sm" id="fRings">Pierścienie stąd</button><button class="btn sm" id="fShot">Namiar stąd</button><button class="btn sm" id="fLos">Widoczność stąd</button></div>`;
      }
      if (f.kind === 'shot') {
        const t = f.coords[1], o = f.coords[0];
        const info = legInfo(o, t);
        html += `<h3>Namiar</h3><div class="stats">Azymut: ${(+f.az).toFixed(1)}° ${f.mag ? 'magnetyczny' : 'geograficzny'} (geo ${info.az.toFixed(1)}°, mag ${info.mag.toFixed(1)}°)<br>Odległość: ${fmtDist(f.dist)}<br>Od: ${esc(formatCoord('mgrs', o[1], o[0]))}</div>
          <h3>Wyznaczony punkt</h3>
          <div class="coord-big"><span>${esc(formatCoord(state.fmt === 'link' ? 'dd' : state.fmt, t[1], t[0]))}</span><button class="copy" data-copy="${esc(formatCoord(state.fmt, t[1], t[0]))}">Kopiuj</button></div>
          <div class="btns"><button class="btn primary" id="sShare">Udostępnij</button><button class="btn" id="sAll">Wszystkie formaty</button><button class="btn" id="sNext">Namiar od tego punktu</button></div>`;
      }
      if (f.kind === 'line' || f.kind === 'freehand') {
        html += `<h3>Pomiar</h3><div class="stats">Długość: ${fmtDist(GEO.lengthOf(f.coords))}</div>`;
      }
      if (f.kind === 'polygon') {
        const per = GEO.lengthOf([...f.coords, f.coords[0]]);
        html += `<h3>Pomiar</h3><div class="stats">Pole: ${fmtArea(GEO.areaOf(f.coords))}<br>Obwód: ${fmtDist(per)}</div>`;
      }
      if (f.kind === 'route') {
        let total = 0, ttotal = 0;
        const rows = [];
        const w = windOn();
        for (let i = 1; i < f.coords.length; i++) {
          const L = legFull(f.coords[i - 1], f.coords[i]);
          total += L.dist; ttotal += L.time;
          const az = settings.azMode === 'mag' ? L.mag : L.az;
          const second = settings.azMode === 'both' ? `<br><span class="muted" style="font-size:11px">mag. ${L.mag.toFixed(1)}°</span>` : '';
          const wcell = w ? `<td class="az hdg">${L.ok ? `${hdgShown(L).toFixed(0)}°` : '⚠'}${settings.azMode === 'both' ? `<br><span class="muted" style="font-size:11px">mag. ${L.hdgMag.toFixed(0)}°</span>` : ''}</td>` : '';
          rows.push(`<tr><td>${i}→${i + 1}</td><td class="az">${az.toFixed(1)}°${second}</td>${wcell}<td>${fmtDist(L.dist)}<br><span class="muted" style="font-size:11px">${fmtTime(L.time)}</span></td></tr>`);
        }
        const azHead = settings.azMode === 'mag' ? 'Azymut mag.' : 'Azymut';
        html += `<h3>Odcinki – kurs do następnego punktu</h3>
          <table class="legs"><tr><th>Odc.</th><th>${azHead}</th>${w ? '<th>Ustaw (wiatr)</th>' : ''}<th>Dystans / czas</th></tr>${rows.join('')}
          <tr class="total"><td>Razem</td><td></td>${w ? '<td></td>' : ''}<td>${fmtDist(total)}<br>${fmtTime(ttotal)}</td></tr></table>
          <div class="note">Azymut geograficzny (od północy geograficznej, zgodnie z ruchem wskazówek zegara). Magnetyczny = geograficzny − deklinacja (${settings.decl >= 0 ? '+' : ''}${settings.decl}°). Czas przy ${state.mission.speed} m/s${w ? `, wiatr z ${state.mission.windDir}° ${state.mission.windSpeed} m/s` : ' bez wiatru'} – zmienisz w panelu Misja.</div>
          <div class="btns">
            <button class="btn primary" id="rCopy">Kopiuj trasę</button>
            <button class="btn" id="rReverse">Odwróć kierunek</button>
            <button class="btn" id="rPilot">Prowadź pilota tą trasą</button>
          </div>
          <h3>Profil terenu</h3>
          <div id="profBox"></div>
          <h3>Punkty trasy</h3>
          <div class="coord-list">${f.coords.map((c, i) => {
            const v = formatCoord(state.fmt, c[1], c[0]);
            return `<div class="coord-row"><span class="lbl">WP${i + 1}</span><span class="val">${esc(state.fmt === 'link' ? formatCoord('dd', c[1], c[0]) : v)}</span><button class="copy" data-copy="${esc(v)}">Kopiuj</button></div>`;
          }).join('')}</div>`;
      }
      html += `<div class="btns" style="margin-top:16px"><button class="btn danger" id="fDelete">Usuń obiekt</button></div>`;
      body.innerHTML = html;

      const lab = $('#fLabel', body);
      lab.addEventListener('focus', pushHistory, { once: true });
      lab.addEventListener('input', () => { f.label = lab.value; store.set('features', state.features); renderFeatures(); });
      $$('[data-fcolor]', body).forEach((s) => s.onclick = () => { pushHistory(); f.color = s.dataset.fcolor; commit(); });
      $$('[data-size]', body).forEach((b) => b.onclick = () => { pushHistory(); f.size = b.dataset.size; commit(); });
      $$('[data-ficon]', body).forEach((b) => b.onclick = () => { pushHistory(); f.icon = b.dataset.ficon; commit(); });
      $('#fDelete', body).onclick = () => deleteFeature(f.id);
      if (f.kind === 'icon') {
        $('#fShare', body).onclick = () => sharePoint(f.coords[1], f.coords[0], f.label || iconById(f.icon).name);
        $('#fAllFmt', body).onclick = () => showCoords(f.coords[1], f.coords[0], false);
        $('#fDrone', body).onclick = () => setDrone([...f.coords], `ikona ${f.label || iconById(f.icon).name}`);
        $('#fRings', body).onclick = () => setRings([...f.coords], f.label || iconById(f.icon).name);
        $('#fShot', body).onclick = () => { setTool('bearing'); setShotOrigin([...f.coords]); };
        $('#fLos', body).onclick = () => startLos([...f.coords], f.label || iconById(f.icon).name);
      }
      if (f.kind === 'shot') {
        const t = f.coords[1];
        $('#sShare', body).onclick = () => sharePoint(t[1], t[0], f.label);
        $('#sAll', body).onclick = () => showCoords(t[1], t[0], false);
        $('#sNext', body).onclick = () => { setTool('bearing'); setShotOrigin([...t]); };
      }
      if (f.kind === 'route') {
        $('#rCopy', body).onclick = () => copyText(routeText(f), 'Skopiowano trasę');
        $('#rReverse', body).onclick = () => { pushHistory(); f.coords.reverse(); commit(); };
        $('#rPilot', body).onclick = () => { state.pilot.routeId = f.id; state.pilot.leg = 1; setPilotOn(true); pilotChanged(); Side.open('pilot'); };
        fillProfile(f);
      }
    },
  },

  offline: {
    title: 'Mapy offline',
    render(body, ctx) {
      const na = ctx?.newArea;
      const z = Math.floor(map.getZoom());
      const opts = (sel) => Array.from({ length: 20 }, (_, i) => i + 1).map((v) => `<option value="${v}"${v === sel ? ' selected' : ''}>${v}</option>`).join('');
      let html = '';
      if (na) {
        html += `<div class="area-form">
          <h3>Nowy obszar lotów</h3>
          <div class="row"><input type="text" id="aName" value="Obszar ${areas.length + 1}" style="flex:1"></div>
          <div class="row"><label>Szczegółowość</label><select id="aZmax">${AREA_ZOOMS.map(([v, l]) => `<option value="${v}"${v === 18 ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="stats" id="aEst"></div>
          <div class="btns"><button class="btn primary" id="aSave">Zapisz i pobieraj</button><button class="btn" id="aCancel">Anuluj</button></div>
        </div>`;
      }
      html += `
        <h3>Pobieranie w tle</h3>
        <div class="row"><label><input type="checkbox" id="jAuto"> Automatycznie pobieraj mapy</label></div>
        <div id="jBox" class="stats">…</div>
        <h3>Obszary lotów – pełna szczegółowość</h3>
        <div class="note">Przy każdym uruchomieniu aplikacja sprawdza te obszary i dociąga brakujące kafelki.</div>
        <div class="btns"><button class="btn${na ? '' : ' primary'}" id="aNew">+ Zaznacz obszar na mapie (O)</button></div>
        <div id="aList"></div>
        <h3>Bieżący widok – jednorazowo</h3>
        <div class="row"><label>Zoom od</label><select id="pzMin">${opts(clamp(z, 1, 20))}</select></div>
        <div class="row"><label>Zoom do</label><select id="pzMax">${opts(clamp(Math.max(z + 4, 17), 1, 19))}</select></div>
        <div class="row"><label><input type="checkbox" id="pOrto" checked> Ortofotomapa (GUGiK)</label></div>
        <div class="row"><label><input type="checkbox" id="pTopo" checked> Mapa topograficzna (GUGiK)</label></div>
        <div class="row"><label><input type="checkbox" id="pDem" checked> Teren 3D i wysokości</label></div>
        <div class="row"><label><input type="checkbox" id="pLbl" checked> Napisy: nazwy, ulice, numery domów</label></div>
        <div class="stats" id="pEst"></div>
        <div class="btns"><button class="btn" id="pStart">Pobierz widok</button></div>
        <h3>Zapisane na dysku</h3>
        <div class="stats" id="pStats">…</div>
        <div class="note" style="margin-top:12px">Automatycznie pobiera się: podkład całej Polski (ortofoto ~12 m/px, mapa topograficzna, nazwy miejscowości, teren 3D), Twoje obszary lotów (z ulicami i numerami domów) oraz ok. 5 km wokół miejsca, które ostatnio oglądałeś. Zdjęcia satelitarne (Esri) zapisują się tylko podczas oglądania – licencja zabrania masowego pobierania.</div>`;
      body.innerHTML = html;

      if (na) {
        const est = () => { const e = areaEstimate(na, +$('#aZmax', body).value); $('#aEst', body).innerHTML = `Kafelków: <b>${e.n.toLocaleString('pl-PL')}</b> · ok. ${fmtMB(e.mb)}` + (e.n > 400000 ? '<br><span style="color:var(--danger)">Za duży – zmniejsz obszar lub szczegółowość.</span>' : ''); };
        $('#aZmax', body).onchange = est; est();
        $('#aSave', body).onclick = saveArea;
        $('#aCancel', body).onclick = () => { pendingArea = null; renderAreas(); Side.open('offline'); };
        $('#aName', body).select();
      }
      $('#jAuto', body).onchange = (e) => fetch('/api/auto', { method: 'POST', body: JSON.stringify({ enabled: e.target.checked }) }).then(pollJobs);
      $('#aNew', body).onclick = () => { setTool('area'); toast('Przeciągnij prostokąt na mapie'); };
      ['pzMin', 'pzMax', 'pOrto', 'pTopo', 'pDem', 'pLbl'].forEach((id) => $('#' + id, body).addEventListener('change', updatePrefetchEstimate));
      $('#pStart', body).onclick = startPrefetch;
      renderAreaList();
      updatePrefetchEstimate();
      loadCacheStats();
      pollJobs();
    },
  },

  data: {
    title: 'Dane i ikony',
    render(body) {
      body.innerHTML = `
        <h3>Obiekty na mapie (${state.features.length})</h3>
        <div class="btns">
          <button class="btn" id="dExport">Eksportuj GeoJSON</button>
          <button class="btn" id="dImport">Importuj GeoJSON</button>
          <button class="btn" id="dCopy">Kopiuj GeoJSON</button>
        </div>
        <div class="btns"><button class="btn danger" id="dClear">Usuń wszystkie obiekty</button></div>
        <h3>Własne ikony SVG</h3>
        <div class="note">Dodaj własne pliki .svg – pojawią się na pasku ikon. Najlepiej proste, kwadratowe grafiki (do 100 KB).</div>
        <div class="btns"><button class="btn primary" id="dSvg">Dodaj pliki SVG</button></div>
        <div class="icon-grid">${customIcons.map((ic) => `<div class="ic" title="${esc(ic.name)}">${iconHTML(ic)}<button data-delicon="${esc(ic.id)}" title="Usuń">✕</button></div>`).join('') || '<span class="note">Brak własnych ikon.</span>'}</div>`;
      $('#dExport', body).onclick = () => downloadFile(`navstudi0-${new Date().toISOString().slice(0, 10)}.geojson`, JSON.stringify(toGeoJSON(), null, 2), 'application/geo+json');
      $('#dImport', body).onclick = () => $('#fileGeojson').click();
      $('#dCopy', body).onclick = () => copyText(JSON.stringify(toGeoJSON()), 'Skopiowano GeoJSON');
      $('#dSvg', body).onclick = () => $('#fileSvg').click();
      const clr = $('#dClear', body);
      clr.onclick = () => {
        if (clr.dataset.armed) { pushHistory(); state.features = []; state.selectedId = null; commit(); Side.refresh(); toast('Usunięto (Ctrl+Z przywróci)'); return; }
        clr.dataset.armed = '1'; clr.textContent = 'Kliknij ponownie, aby potwierdzić';
        setTimeout(() => { if (clr.isConnected) { delete clr.dataset.armed; clr.textContent = 'Usuń wszystkie obiekty'; } }, 3000);
      };
      $$('[data-delicon]', body).forEach((b) => b.onclick = () => {
        customIcons = customIcons.filter((i) => i.id !== b.dataset.delicon);
        store.set('customIcons', customIcons); buildIconBar(); renderFeatures(); Side.refresh();
      });
    },
  },

  settings: {
    title: 'Ustawienia',
    render(body) {
      body.innerHTML = `
        <h3>Azymuty</h3>
        <div class="row"><label>Pokazuj</label><select id="sAz">
          <option value="both">geograficzny + magnetyczny</option><option value="geo">tylko geograficzny</option><option value="mag">tylko magnetyczny</option></select></div>
        <div class="row"><label>Deklinacja (° , + = wschodnia)</label><input type="number" id="sDecl" step="0.1" style="width:80px"></div>
        <div class="note">Polska 2026: ok. +6° (zachód) do +8° (wschód kraju). Dokładną wartość dla miejsca lotu sprawdzisz w kalkulatorze NOAA (WMM). Kompas w DJI Fly może pokazywać kurs geograficzny – porównaj na znanym kierunku.</div>
        <h3>Współrzędne</h3>
        <div class="row"><label>Dokładność MGRS</label><select id="sMgrs"><option value="5">1 m (10 cyfr)</option><option value="4">10 m (8 cyfr)</option><option value="3">100 m (6 cyfr)</option></select></div>
        <div class="row"><label>Miejsca po przecinku (DD)</label><select id="sDd"><option value="5">5 (~1 m)</option><option value="6">6 (~10 cm)</option></select></div>
        <h3>Podgląd z drona</h3>
        <div class="row"><label>Obraz w trybie pół na pół</label><select id="sSide"><option value="left">po lewej</option><option value="right">po prawej</option></select></div>
        <div class="row"><label>Jakość z karty</label><select id="sPreset"><option value="1080p60">1080p / 60 kl.</option><option value="1080p30">1080p / 30 kl.</option><option value="720p60">720p / 60 kl.</option></select></div>
        <h3>Nawigacja</h3>
        <div class="row"><label>Kursy z DJI Fly są</label><select id="sDjiMag"><option value="0">geograficzne</option><option value="1">magnetyczne</option></select></div>
        <div class="row"><label><input type="checkbox" id="sRelTip"> Kierunek od drona przy kursorze (godzina, w lewo/w prawo)</label></div>
        <h3>Napisy na mapie (H)</h3>
        <div class="row"><label><input type="checkbox" id="sLblNames"> Nazwy miejscowości, części wsi, lasów, rzek (GUGiK)</label></div>
        <div class="row"><label><input type="checkbox" id="sLblAddr"> Ulice i numery domów – od przybliżenia 15 (GUGiK)</label></div>
        <div class="row"><label><input type="checkbox" id="sLblRoads"> Drogi z numerami (Esri – tylko obejrzane miejsca, bez pobierania w tle)</label></div>
        <div class="row"><label><input type="checkbox" id="sLblTopo"> Także na mapie topograficznej</label></div>
        <h3>Wyświetlanie</h3>
        <div class="row"><label>Tryb</label><select id="sTheme"><option value="normal">normalny</option><option value="night">nocny (czerwony)</option><option value="sun">słoneczny (wysoki kontrast)</option></select></div>
        <h3>Kompas</h3>
        <div class="row"><label>Rozmiar dużego kompasu</label><input type="range" id="sCompass" min="180" max="640" step="10" style="flex:1"><span id="sCompassV" class="stats"></span></div>
        <h3>Widok 3D</h3>
        <div class="row"><label>Przewyższenie terenu</label><input type="range" id="sExag" min="1" max="2.5" step="0.1" style="flex:1"><span id="sExagV" class="stats"></span></div>
        <h3>Skróty klawiszowe</h3>
        <div class="stats" style="line-height:1.7">
          V zaznacz · C współrzędne · I ikona · R trasa · N namiar · B wcięcie wstecz · L linia · P obszar · F odręcznie · O obszar offline · X usuń<br>
          A kamera · Q przeszukiwanie · J wpis do dziennika · D radar · [ ] odcinek pilota · G siatka MGRS · 
          1/2/3 podkład · H napisy · T 3D · K kompas (duży / mały / ukryty) · W okno wideo · S pół na pół<br>
          Enter koniec rysowania · Backspace cofnij punkt · Esc anuluj · Ctrl+Z cofnij<br>
          Prawy przycisk myszy = współrzędne · prawy + przeciągnięcie = obrót
        </div>`;
      const bind = (id, key, conv, after) => {
        const el = $('#' + id, body);
        el.value = settings[key];
        el.addEventListener(el.type === 'range' ? 'input' : 'change', () => { settings[key] = conv(el.value); saveSettings(); after?.(); });
      };
      bind('sAz', 'azMode', String, renderFeatures);
      bind('sDecl', 'decl', (v) => parseFloat(v) || 0, () => { renderFeatures(); Compass.update(); });
      bind('sMgrs', 'mgrsPrec', Number);
      bind('sDd', 'ddDec', Number);
      bind('sSide', 'videoSide', String, applyVideoSide);
      bind('sPreset', 'videoPreset', String, () => { if (Video.stream) { Video.stop(); Video.start(); } });
      bind('sExag', 'exag', Number, () => { $('#sExagV', body).textContent = settings.exag.toFixed(1) + '×'; if (state.is3d) map.setTerrain({ source: 'dem', exaggeration: settings.exag }); });
      $('#sExagV', body).textContent = settings.exag.toFixed(1) + '×';
      $('#sDjiMag', body).value = settings.djiMag ? '1' : '0';
      $('#sDjiMag', body).onchange = (e) => { settings.djiMag = e.target.value === '1'; saveSettings(); updateHud(); updateDroneArrow(); renderResect(); Compass.updateMarks(); };
      [['sLblNames', 'lblNames'], ['sLblAddr', 'lblAddr'], ['sLblRoads', 'lblRoads'], ['sLblTopo', 'lblOnTopo']].forEach(([id, key]) => {
        $('#' + id, body).checked = !!settings[key];
        $('#' + id, body).onchange = (e) => { settings[key] = e.target.checked; saveSettings(); applyLabels(); };
      });
      $('#sRelTip', body).checked = !!settings.relTip;
      $('#sRelTip', body).onchange = (e) => { settings.relTip = e.target.checked; saveSettings(); };
      bind('sTheme', 'theme', String, applyTheme);
      bind('sCompass', 'compassSize', Number, () => { $('#sCompassV', body).textContent = settings.compassSize + ' px'; Compass.applySize(); });
      $('#sCompassV', body).textContent = settings.compassSize + ' px';
    },
  },
};

// kopiowanie z dowolnego panelu
$('#sideBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) copyText(b.dataset.copy);
});

function routeText(f) {
  const lines = [`${f.label || 'Trasa'} – kursy do kolejnych punktów`];
  if (settings.azMode !== 'geo') lines.push(`(deklinacja ${settings.decl >= 0 ? '+' : ''}${settings.decl}°)`);
  if (windOn()) lines.push(`(wiatr z ${state.mission.windDir}° ${state.mission.windSpeed} m/s, prędkość ${state.mission.speed} m/s)`);
  let total = 0, tt = 0;
  for (let i = 1; i < f.coords.length; i++) {
    const L = legFull(f.coords[i - 1], f.coords[i]);
    total += L.dist; tt += L.time;
    lines.push(`WP${i} → WP${i + 1}: ${azPlain(L)}${windOn() ? `, ustaw ${hdgShown(L).toFixed(0)}°` : ''}, ${fmtDist(L.dist)}, ${fmtTime(L.time)}`);
  }
  lines.push(`Razem: ${fmtDist(total)}, ${fmtTime(tt)}`, '');
  const fmt = state.fmt === 'link' ? 'dd' : state.fmt;
  f.coords.forEach((c, i) => lines.push(`WP${i + 1}: ${formatCoord(fmt, c[1], c[0])}`));
  return lines.join('\n');
}

/* ---------- GeoJSON ---------- */
function toGeoJSON() {
  return {
    type: 'FeatureCollection',
    features: state.features.map((f) => {
      const props = { djs_kind: f.kind, name: f.label || '', color: f.color };
      if (f.kind === 'icon') return { type: 'Feature', properties: { ...props, icon: f.icon, size: f.size || 'M' }, geometry: { type: 'Point', coordinates: f.coords } };
      if (f.kind === 'polygon') return { type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [[...f.coords, f.coords[0]]] } };
      if (f.kind === 'shot') return { type: 'Feature', properties: { ...props, az: f.az, mag: f.mag, dist: f.dist }, geometry: { type: 'LineString', coordinates: f.coords } };
      return { type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: f.coords } };
    }),
  };
}
function fromGeoJSON(gj) {
  const out = [];
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [];
  for (const g of feats) {
    const p = g.properties || {}, geom = g.geometry; if (!geom) continue;
    const base = { id: uid(), color: p.color || state.color, label: p.name || p.label || '' };
    if (geom.type === 'Point') out.push({ ...base, kind: 'icon', coords: geom.coordinates.slice(0, 2), icon: p.icon && allIcons().some((i) => i.id === p.icon) ? p.icon : 'pin', size: p.size || 'M' });
    else if (geom.type === 'LineString' && p.djs_kind === 'shot') out.push({ ...base, kind: 'shot', coords: geom.coordinates.map((c) => c.slice(0, 2)), az: p.az, mag: !!p.mag, dist: p.dist });
    else if (geom.type === 'LineString') out.push({ ...base, kind: ['route', 'freehand', 'line'].includes(p.djs_kind) ? p.djs_kind : 'line', coords: geom.coordinates.map((c) => c.slice(0, 2)) });
    else if (geom.type === 'Polygon') out.push({ ...base, kind: 'polygon', coords: geom.coordinates[0].slice(0, -1).map((c) => c.slice(0, 2)) });
  }
  return out;
}
$('#fileGeojson').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const add = fromGeoJSON(JSON.parse(await file.text()));
    pushHistory(); state.features.push(...add); commit();
    toast(`Zaimportowano obiekty: ${add.length}`);
    if (Side.current === 'data') Side.refresh();
  } catch { toast('Nie udało się odczytać pliku'); }
});
$('#fileSvg').addEventListener('change', async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  let added = 0;
  for (const file of files) {
    if (file.size > 100 * 1024) { toast(`${file.name}: za duży (max 100 KB)`); continue; }
    const text = await file.text();
    if (!/<svg[\s>]/i.test(text)) continue;
    const dataUrl = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(text)));
    customIcons.push({ id: 'c_' + uid(), name: file.name.replace(/\.svg$/i, ''), dataUrl });
    added++;
  }
  store.set('customIcons', customIcons);
  buildIconBar();
  if (Side.current === 'data') Side.refresh();
  if (added) toast(`Dodano ikony: ${added}`);
});

/* ---------- offline: szacowanie i pobieranie ---------- */
function tileCount(bounds, zmin, zmax, maxz) {
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = (lat, z) => { const r = clamp(lat, -85.0511, 85.0511) * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
  let n = 0;
  for (let z = zmin; z <= Math.min(zmax, maxz); z++) {
    n += (lon2x(bounds.getEast(), z) - lon2x(bounds.getWest(), z) + 1) * (lat2y(bounds.getSouth(), z) - lat2y(bounds.getNorth(), z) + 1);
  }
  return n;
}
function prefetchParams() {
  const zmin = +$('#pzMin').value, zmax = Math.max(+$('#pzMax').value, zmin);
  const sources = [];
  if ($('#pOrto').checked) sources.push('orto');
  if ($('#pTopo').checked) sources.push('topo');
  if ($('#pDem').checked) sources.push('dem');
  if ($('#pLbl')?.checked) sources.push('lbl', 'adr');
  return { zmin, zmax, sources };
}
function updatePrefetchEstimate() {
  const el = $('#pEst'); if (!el) return;
  const { zmin, zmax, sources } = prefetchParams();
  const b = map.getBounds();
  let n = 0, mb = 0;
  if (sources.includes('orto')) { const c = tileCount(b, zmin, zmax, 20); n += c; mb += c * 0.025; }
  if (sources.includes('topo')) { const c = tileCount(b, zmin, zmax, 19); n += c; mb += c * 0.02; }
  if (sources.includes('dem')) { const c = tileCount(b, zmin, zmax, 15); n += c; mb += c * 0.05; }
  if (sources.includes('lbl')) { const c = tileCount(b, zmin, zmax, 19); n += c; mb += c * 0.004; }
  if (sources.includes('adr') && zmax >= 15) { const c = tileCount(b, Math.max(zmin, 15), zmax, 20); n += c; mb += c * 0.004; }
  el.innerHTML = `Kafelków: <b>${n.toLocaleString('pl-PL')}</b> · ok. ${mb < 1024 ? Math.round(mb) + ' MB' : (mb / 1024).toFixed(1) + ' GB'}` +
    (n > 60000 ? '<br><span style="color:var(--danger)">Za dużo – przybliż widok lub zmniejsz maks. zoom.</span>' : '');
}
async function startPrefetch() {
  const { zmin, zmax, sources } = prefetchParams();
  if (!sources.length) { toast('Wybierz co pobrać'); return; }
  const b = map.getBounds();
  try {
    const r = await fetch('/api/prefetch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], zmin, zmax, sources }) });
    const j = await r.json();
    if (!r.ok) { toast(j.error || 'Błąd'); return; }
    toast(`Dodano do kolejki: ${j.total} kafelków`);
    pollJobs();
  } catch { toast('Serwer nie odpowiada'); }
}
let lastJobs = null;
const JOB_ICON = { manual: '⬇', view: '⌖', area: '▣', base: '🗺' };
function jobKeyStatus(key) {
  if (!lastJobs) return null;
  if (lastJobs.current?.key === key) return lastJobs.current;
  return lastJobs.pending.find((p) => p.key === key) || null;
}
async function pollJobs() {
  try {
    const j = await (await fetch('/api/jobs')).json();
    lastJobs = j;
    const c = j.current;
    const st = $('#stJob');
    if (j.offline) st.textContent = '⚠ brak internetu – pobieranie wstrzymane';
    else if (c && j.slow) st.textContent = `🐢 ${c.name}: ${Math.floor(c.pct)}% (wolne łącze)`;
    else if (c) st.textContent = `${JOB_ICON[c.kind] || '⬇'} ${c.name}: ${Math.floor(c.pct)}%`;
    else st.textContent = j.pending.length && !j.auto ? '⏸ pobieranie wstrzymane' : '';
    const box = $('#jBox');
    if (box) {
      const auto = $('#jAuto'); if (auto && document.activeElement !== auto) auto.checked = j.auto;
      const rows = [];
      if (c) rows.push(`<div style="color:var(--text)">${esc(c.name)} – ${esc(c.status)}</div>
        <div class="progress" style="margin:4px 0"><div style="width:${c.pct}%"></div></div>
        <div>${c.done.toLocaleString('pl-PL')} / ${c.total.toLocaleString('pl-PL')} kaf. (${c.pct}%) · już było: ${c.cached.toLocaleString('pl-PL')} · błędy: ${c.failed}</div>`);
      else rows.push(j.pending.length ? (j.auto ? 'Za chwilę start…' : 'Wstrzymane – włącz automatyczne pobieranie.') : 'Wszystko pobrane ✓');
      if (j.pending.length) rows.push(`<div style="margin-top:6px">W kolejce: ${j.pending.map((p) => `${esc(p.name)} (${p.total.toLocaleString('pl-PL')})`).join(', ')}</div>`);
      if (j.offline) rows.push('<div style="color:var(--danger)">Brak internetu – wznowię automatycznie.</div>');
      else if (j.slow) rows.push('<div style="color:var(--warn, #ffb020)">Wolne łącze (np. hotspot) – pobieram mniejszymi partiami. Mapa działa, tylko pobieranie trwa dłużej.</div>');
      box.innerHTML = rows.join('');
      renderAreaList();
    }
    const f = j.finished.at(-1);
    const fid = f ? `${f.key}:${f.total}:${f.done}:${j.finished.length}` : '';
    if (fid !== (pollJobs.lastFinished ?? fid)) {
      if (f.kind !== 'view') toast(`Pobrano: ${f.name}`);
      if (f.kind === 'area') loadAreas();
      if (Side.current === 'offline') loadCacheStats();
    }
    pollJobs.lastFinished = fid;
  } catch { /* serwer niedostępny */ }
}
setInterval(pollJobs, 2000);

function renderAreaList() {
  const el = $('#aList'); if (!el) return;
  if (!areas.length) { el.innerHTML = '<div class="note">Brak obszarów. Zaznacz miejsca, w których latasz.</div>'; return; }
  el.innerHTML = areas.map((a) => {
    const js = jobKeyStatus(`area:${a.id}`);
    const zl = (AREA_ZOOMS.find(([v]) => v === a.zmax) || [0, `z${a.zmax}`])[1];
    const est = areaEstimate(a.bbox, a.zmax);
    const status = js ? (js.status === 'pobieranie' ? `pobieranie ${Math.floor(js.pct)}%` : js.status)
      : a.complete ? `✓ pobrany${a.checked ? ` (${a.checked})` : ''}` : a.failed ? `niepełny – błędy: ${a.failed}` : 'czeka';
    return `<div class="area-item">
      <div class="area-top"><b>${esc(a.name)}</b><span class="stats">${esc(status)}</span></div>
      <div class="stats">${esc(zl)} · ${fmtMB(est.mb)}</div>
      <div class="btns"><button class="btn sm" data-afly="${a.id}">Pokaż</button><button class="btn sm" data-arefresh="${a.id}">Sprawdź teraz</button><button class="btn sm danger" data-adel="${a.id}">Usuń</button></div>
    </div>`;
  }).join('');
  $$('[data-afly]', el).forEach((b) => b.onclick = () => { const a = areas.find((x) => x.id === b.dataset.afly); map.fitBounds([[a.bbox[0], a.bbox[1]], [a.bbox[2], a.bbox[3]]], { padding: 40 }); });
  $$('[data-arefresh]', el).forEach((b) => b.onclick = () => fetch('/api/areas/refresh', { method: 'POST', body: JSON.stringify({ id: b.dataset.arefresh }) }).then(() => { toast('Dodano do kolejki'); pollJobs(); }));
  $$('[data-adel]', el).forEach((b) => b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Na pewno?'; setTimeout(() => { delete b.dataset.armed; b.textContent = 'Usuń'; }, 3000); return; }
    await fetch('/api/areas/delete', { method: 'POST', body: JSON.stringify({ id: b.dataset.adel }) });
    toast('Usunięto obszar (pobrane mapy zostają na dysku)');
    loadAreas();
  });
}

async function saveArea() {
  const bbox = pendingArea; if (!bbox) return;
  try {
    const r = await fetch('/api/areas', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('#aName').value.trim() || 'Obszar', bbox, zmax: +$('#aZmax').value }) });
    const j = await r.json();
    if (!r.ok) { toast(j.error || 'Błąd'); return; }
    pendingArea = null;
    toast('Obszar zapisany – pobieranie w tle');
    await loadAreas();
    Side.open('offline');
    pollJobs();
  } catch { toast('Serwer nie odpowiada'); }
}

async function loadCacheStats() {
  try {
    const s = await (await fetch('/api/stats')).json();
    const names = { orto: 'Ortofoto', sat: 'Satelita', topo: 'Mapa topo', lbl: 'Napisy – nazwy', adr: 'Napisy – ulice i numery', roads: 'Drogi (Esri)', dem: 'Teren' };
    const el = $('#pStats');
    if (el) el.innerHTML = Object.entries(s).map(([k, v]) => `${names[k] || k}: ${v.tiles.toLocaleString('pl-PL')} kaf. · ${v.mb} MB`).join('<br>');
  } catch { /* ignore */ }
}

/* =====================================================================
   Podgląd z drona (karta przechwytująca HDMI → USB)
   ===================================================================== */
const stage = $('#videoStage');
const video = $('#video');
const workspace = $('#workspace');
const floatEl = $('#videoFloat');

const Video = {
  stream: null, zoom: 1, panX: 0, panY: 0,
  mode: store.get('vmode', 'hidden'),
  msg(text) { $('#videoMsg').textContent = text || ''; $('#videoMsg').hidden = !text; stage.classList.toggle('nosig', !!text); },
  async start() {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) { this.msg('Brak dostępu do kamer – otwórz aplikację przez http://localhost:8765'); return; }
    const [w, h, fps] = { '1080p60': [1920, 1080, 60], '1080p30': [1920, 1080, 30], '720p60': [1280, 720, 60] }[settings.videoPreset];
    const dev = store.get('vdev', '');
    this.msg('Łączenie z kartą przechwytującą…');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { deviceId: dev ? { exact: dev } : undefined, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: fps } } });
    } catch (e) {
      if (dev && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) { store.set('vdev', ''); return this.start(); }
      this.msg(e.name === 'NotAllowedError' ? 'Brak zgody na dostęp do obrazu – zezwól w pasku adresu przeglądarki.'
        : e.name === 'NotFoundError' ? 'Nie wykryto karty przechwytującej. Podłącz ją i wybierz źródło poniżej.'
          : `Nie udało się uruchomić obrazu: ${e.message}`);
      this.listDevices();
      return;
    }
    video.srcObject = this.stream;
    video.play().catch(() => {});
    this.msg('');
    const track = this.stream.getVideoTracks()[0];
    track.addEventListener('ended', () => { this.stream = null; this.msg('Utracono sygnał z karty.'); });
    this.listDevices();
  },
  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    video.srcObject = null;
  },
  async listDevices() {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const cur = this.stream?.getVideoTracks()[0]?.getSettings().deviceId || store.get('vdev', '');
      $('#videoDevice').innerHTML = devs.length
        ? devs.map((d, i) => `<option value="${esc(d.deviceId)}"${d.deviceId === cur ? ' selected' : ''}>${esc(d.label || `Źródło ${i + 1}`)}</option>`).join('')
        : '<option value="">Brak źródeł</option>';
    } catch { /* ignore */ }
  },
  applyTransform() {
    video.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    $('#videoZoom').textContent = `${this.zoom.toFixed(1)}×`;
  },
  setZoom(z, cx, cy) {
    const r = stage.getBoundingClientRect();
    cx ??= r.width / 2; cy ??= r.height / 2;
    const nz = clamp(z, 1, 5);
    this.panX = cx - (cx - this.panX) * (nz / this.zoom);
    this.panY = cy - (cy - this.panY) * (nz / this.zoom);
    this.zoom = nz;
    this.clampPan();
    this.applyTransform();
  },
  clampPan() {
    const r = stage.getBoundingClientRect();
    this.panX = clamp(this.panX, r.width * (1 - this.zoom), 0);
    this.panY = clamp(this.panY, r.height * (1 - this.zoom), 0);
  },
  reset() { this.zoom = 1; this.panX = 0; this.panY = 0; this.applyTransform(); },
};

function setVideoMode(mode) {
  if (IS_ANDROID) mode = 'hidden';   // na tablecie bez podglądu z drona
  Video.mode = mode;
  store.set('vmode', mode);
  workspace.classList.toggle('split', mode === 'split');
  floatEl.hidden = mode !== 'float';
  if (mode === 'split') $('#paneHost').appendChild(stage);
  else if (mode === 'float') $('#floatHost').appendChild(stage);
  else document.body.appendChild(stage);
  if (mode === 'hidden') Video.stop(); else { Video.start(); video.play().catch(() => {}); }
  $$('#videoSeg button').forEach((b) => b.classList.toggle('on', b.dataset.vmode === mode));
  Video.reset();
  requestAnimationFrame(() => map.resize());
}
function applyVideoSide() { workspace.classList.toggle('video-right', settings.videoSide === 'right'); }

$('#videoSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-vmode]'); if (b) setVideoMode(b.dataset.vmode); });
$('#videoDevice').addEventListener('change', (e) => { store.set('vdev', e.target.value); Video.stop(); Video.start(); });
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  Video.listDevices();
  if (Video.mode !== 'hidden' && !Video.stream) Video.start();
});
stage.querySelector('.vs-controls').addEventListener('click', (e) => {
  const a = e.target.closest('[data-v]')?.dataset.v; if (!a) return;
  if (a === 'zoomin') Video.setZoom(Video.zoom + 0.5);
  if (a === 'zoomout') Video.setZoom(Video.zoom - 0.5);
  if (a === 'reset') Video.reset();
  if (a === 'fit') stage.classList.toggle('cover');
  if (a === 'full') { if (document.fullscreenElement) document.exitFullscreen(); else stage.requestFullscreen?.().catch(() => {}); }
});
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = stage.getBoundingClientRect();
  Video.setZoom(Video.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
stage.addEventListener('dblclick', (e) => { if (!e.target.closest('.vs-controls')) Video.reset(); });
stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.vs-controls') || Video.zoom <= 1) return;
  const sx = e.clientX, sy = e.clientY, px = Video.panX, py = Video.panY;
  stage.setPointerCapture(e.pointerId);
  const move = (ev) => { Video.panX = px + ev.clientX - sx; Video.panY = py + ev.clientY - sy; Video.clampPan(); Video.applyTransform(); };
  const up = () => { stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); };
  stage.addEventListener('pointermove', move);
  stage.addEventListener('pointerup', up);
});

// okno pływające: przesuwanie i zmiana rozmiaru (proporcje 16:9)
(function floatWindow() {
  const saved = store.get('vfloat', null);
  if (saved) Object.assign(floatEl.style, { left: saved.left, top: saved.top, width: saved.width, height: saved.height, right: 'auto', bottom: 'auto' });
  const save = () => store.set('vfloat', { left: floatEl.style.left, top: floatEl.style.top, width: floatEl.style.width, height: floatEl.style.height });
  const pane = $('#mapPane');
  const fixPosition = () => {
    if (floatEl.hidden || floatEl.style.left === '') return;
    const pr = pane.getBoundingClientRect();
    const w = Math.min(floatEl.offsetWidth, pr.width - 10);
    floatEl.style.width = `${w}px`; floatEl.style.height = `${w * 9 / 16 + 28}px`;
    floatEl.style.left = `${clamp(floatEl.offsetLeft, 0, pr.width - w)}px`;
    floatEl.style.top = `${clamp(floatEl.offsetTop, 0, pr.height - floatEl.offsetHeight)}px`;
  };
  new ResizeObserver(fixPosition).observe(pane);

  floatEl.querySelector('.vf-head').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const pr = pane.getBoundingClientRect(), fr = floatEl.getBoundingClientRect();
    const ox = e.clientX - fr.left, oy = e.clientY - fr.top;
    const move = (ev) => {
      floatEl.style.left = `${clamp(ev.clientX - pr.left - ox, 0, pr.width - fr.width)}px`;
      floatEl.style.top = `${clamp(ev.clientY - pr.top - oy, 0, pr.height - fr.height)}px`;
      floatEl.style.right = 'auto'; floatEl.style.bottom = 'auto';
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  floatEl.querySelector('.vf-head').addEventListener('dblclick', () => setVideoMode('split'));
  floatEl.querySelector('.vf-resize').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const pr = pane.getBoundingClientRect(), fr = floatEl.getBoundingClientRect();
    floatEl.style.left = `${fr.left - pr.left}px`; floatEl.style.top = `${fr.top - pr.top}px`;
    floatEl.style.right = 'auto'; floatEl.style.bottom = 'auto';
    const sx = e.clientX, sw = fr.width;
    const move = (ev) => {
      const w = clamp(sw + ev.clientX - sx, 220, Math.min(pr.width - (fr.left - pr.left), (pr.height - (fr.top - pr.top) - 28) * 16 / 9));
      floatEl.style.width = `${w}px`; floatEl.style.height = `${w * 9 / 16 + 28}px`;
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save(); Video.clampPan(); Video.applyTransform(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  floatEl.querySelector('.vf-actions').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'split') setVideoMode('split');
    if (a === 'close') setVideoMode('hidden');
  });
})();

// podział pół na pół: przeciąganie separatora
(function splitter() {
  const pane = $('#videoPane'), div = $('#divider');
  pane.style.flexBasis = `${store.get('vsplit', 50)}%`;
  div.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    div.classList.add('drag');
    const r = workspace.getBoundingClientRect();
    const move = (ev) => {
      let pct = (ev.clientX - r.left) / r.width * 100;
      if (settings.videoSide === 'right') pct = 100 - pct;
      pct = clamp(pct, 15, 85);
      pane.style.flexBasis = `${pct}%`;
      store.set('vsplit', Math.round(pct));
    };
    const up = () => { div.classList.remove('drag'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); Video.clampPan(); Video.applyTransform(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  div.addEventListener('dblclick', () => { pane.style.flexBasis = '50%'; store.set('vsplit', 50); });
})();

/* =====================================================================
   Nawigacja: misja, wiatr, dron, namiar, wcięcie wstecz, siatka MGRS,
   pierścienie, kreski odległości, motywy, opisy narzędzi
   ===================================================================== */
const MISSION_DEFAULT = { name: '', notes: '', speed: 10, alt: 100, windDir: 0, windSpeed: 0 };
state.mission = Object.assign({}, MISSION_DEFAULT, store.get('mission', {}));
state.drone = store.get('drone', null);          // { pos:[lng,lat]|null, hdg:°|null, src, time }
state.rings = store.get('rings', null);          // { center:[lng,lat], label, step, count }
state.resect = store.get('resect', { obs: [] }); // { obs:[{ id, pos, label, brg }] }
state.shotOrigin = null;
state.grid = store.get('grid', false);
const saveMission = () => store.set('mission', state.mission);
const saveDrone = () => store.set('drone', state.drone);
const D2R = Math.PI / 180;

/* ---------- wiatr i czasy przelotu ---------- */
const windOn = () => (+state.mission.windSpeed || 0) > 0;
function windCorr(course) {
  const m = state.mission;
  const tas = Math.max(0.1, +m.speed || 0), ws = +m.windSpeed || 0;
  if (!ws) return { hdg: course, gs: tas, wca: 0, ok: true };
  const rel = (m.windDir - course) * D2R;           // kierunek wiatru = skąd wieje
  const s = ws / tas * Math.sin(rel);
  if (Math.abs(s) >= 1) return { hdg: course, gs: 0, wca: 0, ok: false };
  const wca = Math.asin(s);
  const gs = tas * Math.cos(wca) - ws * Math.cos(rel);
  return { hdg: norm360(course + wca / D2R), gs, wca: wca / D2R, ok: gs > 0.3 };
}
const fmtTime = (s) => {
  if (!Number.isFinite(s)) return '—';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
function legFull(a, b) {
  const info = legInfo(a, b);
  const w = windCorr(info.az);
  return { ...info, hdg: w.hdg, hdgMag: norm360(w.hdg - settings.decl), gs: w.gs, wca: w.wca, ok: w.ok,
    time: w.ok ? info.dist / w.gs : Infinity };
}
const hdgShown = (L) => (settings.azMode === 'mag' ? L.hdgMag : L.hdg);

/* ---------- dron: pozycja, kurs, kierunki względne ---------- */
const djiToTrue = (v) => norm360(settings.djiMag ? v + settings.decl : v);
const droneHdgTrue = () => (state.drone?.hdg == null ? null : djiToTrue(state.drone.hdg));

function relInfo(target) {
  const d = state.drone;
  if (!d?.pos) return null;
  const r = legInfo(d.pos, target);
  const out = { az: r.az, mag: r.mag, dist: r.dist };
  const h = droneHdgTrue();
  if (h != null) {
    const rel = norm360(r.az - h);
    out.rel = rel;
    out.clock = Math.round(rel / 30) % 12 || 12;
    out.turn = rel < 5 || rel > 355 ? 'na wprost' : rel <= 180 ? `w prawo ${Math.round(rel)}°` : `w lewo ${Math.round(360 - rel)}°`;
  }
  return out;
}
function relText(target, html = true) {
  const r = relInfo(target);
  if (!r) return '';
  const parts = [];
  if (r.rel != null) parts.push(html ? `<b>godz. ${r.clock}</b>` : `godz. ${r.clock}`, r.turn);
  parts.push(settings.azMode === 'mag' ? `${r.mag.toFixed(0)}° mag.` : `${r.az.toFixed(0)}°`, fmtDist(r.dist));
  return parts.join(' · ');
}

let droneMarker = null;
function renderDrone() {
  droneMarker?.remove();
  droneMarker = null;
  updateHud();
  const d = state.drone;
  if (!d?.pos) return;
  const el = document.createElement('div');
  el.className = 'mk mk-drone';
  el.title = 'Pozycja drona – przeciągnij, aby poprawić';
  el.innerHTML = '<svg viewBox="-22 -22 44 44"><g class="dr-arrow"><path d="M0,-21 L7,-9 L-7,-9Z"/></g><circle r="9"/><path class="dr-x" d="M-4.5,-4.5 L4.5,4.5 M4.5,-4.5 L-4.5,4.5"/></svg>';
  droneMarker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(d.pos).addTo(map);
  droneMarker.on('dragend', () => { const ll = droneMarker.getLngLat(); setDrone([ll.lng, ll.lat], 'poprawiona ręcznie'); });
  el.addEventListener('click', (ev) => ev.stopPropagation());
  updateDroneArrow();
}
function updateDroneArrow() {
  const a = droneMarker?.getElement().querySelector('.dr-arrow');
  if (!a) return;
  const h = droneHdgTrue();
  a.style.display = h == null ? 'none' : '';
  if (h != null) a.setAttribute('transform', `rotate(${h - map.getBearing()})`);
}
function setDrone(pos, src) {
  state.drone = { hdg: state.drone?.hdg ?? null, pos, src, time: Date.now() };
  saveDrone();
  renderDrone();
  window.Compass?.updateMarks();
  toast('Ustawiono pozycję drona');
}
function setDroneHdg(v) {
  if (!state.drone) state.drone = { pos: null, hdg: null };
  state.drone.hdg = v;
  saveDrone();
  updateDroneArrow();
  updateHud(false);
  window.Compass?.updateMarks();
}
map.on('rotate', updateDroneArrow);

/* panel drona w rogu mapy */
const hud = document.createElement('div');
hud.id = 'droneHud';
hud.innerHTML = `
  <div class="hud-row"><span class="hud-lbl">DRON</span><span id="hudPos" class="hud-val">—</span>
    <button class="hud-x" data-h="clear" data-tip-title="Usuń pozycję drona" data-tip="Kasuje pozycję drona z mapy (kurs zostaje).">✕</button></div>
  <div class="hud-row"><span class="hud-lbl">KURS</span>
    <input id="hudHdg" type="number" min="0" max="359" step="1" placeholder="—"><span class="muted">°</span>
    <span class="seg sm" id="hudMag"><button data-m="0">geo</button><button data-m="1">mag</button></span></div>
  <div class="hud-hint" id="hudHint">Pozycja drona: wcięcie wstecz (B) albo ${IS_ANDROID ? 'przytrzymaj mapę' : 'prawy przycisk'} → „Tu jest dron”.</div>`;
$('#mapPane').appendChild(hud);
function updateHud(full = true) {
  const d = state.drone;
  const pref = state.fmt === 'link' ? 'dd' : state.fmt;
  $('#hudPos').textContent = d?.pos
    ? `${formatCoord(pref, d.pos[1], d.pos[0])}  ·  ${d.src || ''} ${d.time ? new Date(d.time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : ''}`
    : 'brak pozycji';
  $('#hudHint').hidden = !!d?.pos;
  if (full && document.activeElement !== $('#hudHdg')) $('#hudHdg').value = d?.hdg ?? '';
  $$('#hudMag button').forEach((b) => b.classList.toggle('on', (b.dataset.m === '1') === !!settings.djiMag));
}
$('#hudHdg').addEventListener('change', (e) => {
  const v = e.target.value === '' ? null : norm360(parseFloat(e.target.value));
  setDroneHdg(Number.isFinite(v) ? v : null);
});
$('#hudHdg').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
$('#hudMag').addEventListener('click', (e) => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  settings.djiMag = b.dataset.m === '1'; saveSettings();
  updateHud(); updateDroneArrow(); renderResect(); window.Compass?.updateMarks();
  if (Side.current === 'resect') Side.refresh();
});
hud.querySelector('[data-h="clear"]').addEventListener('click', () => {
  if (state.drone) { state.drone.pos = null; saveDrone(); renderDrone(); window.Compass?.updateMarks(); }
});

/* ---------- namiar: punkt z azymutu i odległości ---------- */
function parseDist(s) {
  const m = String(s).trim().toLowerCase().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*(km|m)?$/);
  return m ? +m[1] * (m[2] === 'km' ? 1000 : 1) : NaN;
}
let shotOriginMarker = null;
function setShotOrigin(c) {
  state.shotOrigin = c;
  shotOriginMarker?.remove();
  shotOriginMarker = null;
  if (c) {
    const el = document.createElement('div');
    el.className = 'mk-origin';
    el.title = 'Punkt startowy namiaru';
    shotOriginMarker = new maplibregl.Marker({ element: el }).setLngLat(c).addTo(map);
  }
  Side.open('bearing');
  setTimeout(() => $('#bAz')?.focus(), 30);
}
function nextShotNo() {
  return state.features.filter((f) => f.kind === 'shot').reduce((m, f) => Math.max(m, parseInt(String(f.label).replace(/\D/g, ''), 10) || 0), 0) + 1;
}
function computeShot() {
  const o = state.shotOrigin;
  if (!o) { toast('Najpierw kliknij punkt startowy na mapie'); return; }
  const azIn = parseFloat(String($('#bAz').value).replace(',', '.'));
  const dist = parseDist($('#bDist').value);
  if (!Number.isFinite(azIn) || azIn < 0 || azIn >= 360) { toast('Podaj azymut 0–359,9°'); $('#bAz').focus(); return; }
  if (!Number.isFinite(dist) || dist <= 0) { toast('Podaj odległość, np. 850 albo 1,2 km'); $('#bDist').focus(); return; }
  const mag = store.get('shotMag', false);
  const azTrue = norm360(mag ? azIn + settings.decl : azIn);
  const t = GEO.direct(o[1], o[0], azTrue, dist);
  pushHistory();
  const f = { id: uid(), kind: 'shot', coords: [o, [t.lon, t.lat]], color: '#ffb020', label: `P${nextShotNo()}`, az: azIn, mag, dist };
  state.features.push(f);
  commit();
  if (store.get('shotChain', false)) {
    setShotOrigin([t.lon, t.lat]);
    $('#bAz').value = ''; $('#bDist').value = '';
    $('#bAz').focus();
  } else {
    shotOriginMarker?.remove(); shotOriginMarker = null;
    state.shotOrigin = null;
    Side.refresh();
  }
  copyText(formatCoord(state.fmt, t.lat, t.lon), `${f.label} wyznaczony – współrzędne skopiowane`);
}
function makeShotMarkers(f) {
  const t = f.coords[1];
  const el = document.createElement('div');
  el.className = 'mk mk-shot' + (f.id === state.selectedId ? ' sel' : '');
  el.innerHTML = `<span class="dot"></span><span class="lbl">${esc(f.label)}</span>`;
  el.addEventListener('click', (ev) => { ev.stopPropagation(); onFeatureClick(f.id); });
  const m1 = new maplibregl.Marker({ element: el }).setLngLat(t).addTo(map);
  const info = legInfo(f.coords[0], t);
  const lab = document.createElement('div');
  lab.className = 'mk-leg shot';
  lab.innerHTML = `<span>${f.mag ? `${(+f.az).toFixed(1)}° mag.` : `${info.az.toFixed(1)}°`}</span><small>· ${fmtDist(f.dist)}</small>`;
  const m2 = new maplibregl.Marker({ element: lab }).setLngLat([(f.coords[0][0] + t[0]) / 2, (f.coords[0][1] + t[1]) / 2]).addTo(map);
  return [m1, m2];
}

/* ---------- wcięcie wstecz: pozycja drona z namiarów na obiekty ---------- */
const auxParts = { los: [], rings: [], search: [], camera: [], resect: [] };
function updateAux() {
  map.getSource('aux')?.setData({ type: 'FeatureCollection', features: Object.values(auxParts).flat() });
}
function circleCoords(c, r, n = 90) {
  const pts = [];
  for (let i = 0; i <= n; i++) { const p = GEO.direct(c[1], c[0], i * 360 / n, r); pts.push([p.lon, p.lat]); }
  return pts;
}
function addObs(c, label) {
  const n = state.resect.obs.length + 1;
  state.resect.obs.push({ id: uid(), pos: c, label: label || `Obiekt ${n}`, brg: null });
  store.set('resect', state.resect);
  renderResect();
  Side.open('resect');
  setTimeout(() => { const ins = $$('#sideBody [data-obs-brg]'); ins.at(-1)?.focus(); }, 30);
}
function solveResect() {
  const obs = state.resect.obs.filter((o) => Number.isFinite(o.brg));
  if (obs.length < 2) return { n: obs.length };
  let lat0 = obs.reduce((s, o) => s + o.pos[1], 0) / obs.length;
  let lon0 = obs.reduce((s, o) => s + o.pos[0], 0) / obs.length;
  const T = obs.map((o) => norm360(djiToTrue(o.brg) + 180) * D2R);   // od obiektu do drona
  let x = 0, y = 0, kx = 1, ky = 1, P = [];
  for (let iter = 0; iter < 3; iter++) {      // rzut lokalny wokół bieżącego przybliżenia
    const phi = lat0 * D2R;
    ky = 111132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
    kx = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
    P = obs.map((o) => [(o.pos[0] - lon0) * kx, (o.pos[1] - lat0) * ky]);
    let a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
    P.forEach((p, i) => {
      const dx = Math.sin(T[i]), dy = Math.cos(T[i]);
      const m11 = 1 - dx * dx, m12 = -dx * dy, m22 = 1 - dy * dy;
      a11 += m11; a12 += m12; a22 += m22;
      b1 += m11 * p[0] + m12 * p[1]; b2 += m12 * p[0] + m22 * p[1];
    });
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-6) return { n: obs.length, err: 'Namiary są prawie równoległe – wybierz obiekty w wyraźnie różnych kierunkach.' };
    x = (a22 * b1 - a12 * b2) / det; y = (a11 * b2 - a12 * b1) / det;
    if (iter < 2) { lon0 += x / kx; lat0 += y / ky; }
  }
  const res = [], dists = [], behind = [];
  P.forEach((p, i) => {
    const dx = Math.sin(T[i]), dy = Math.cos(T[i]);
    const vx = x - p[0], vy = y - p[1];
    if (vx * dx + vy * dy < 0) behind.push(i + 1);
    res.push(Math.abs(vx * dy - vy * dx));
    dists.push(Math.hypot(vx, vy));
  });
  let bestCut = 0;
  for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
    const d = Math.abs((T[i] - T[j]) / D2R) % 180;
    bestCut = Math.max(bestCut, d > 90 ? 180 - d : d);
  }
  const e2 = dists.map((d) => (d * Math.tan(2 * D2R)) ** 2);   // błąd kursu ~2°
  let acc = Math.sqrt(e2.reduce((s, v) => s + v, 0) / e2.length) / Math.max(Math.sin(bestCut * D2R), 0.17);
  let rms = null;
  if (obs.length >= 3) {
    rms = Math.sqrt(res.reduce((s, v) => s + v * v, 0) / res.length);
    acc = Math.max(rms * 1.5, acc / Math.sqrt(obs.length - 1));
  }
  return { n: obs.length, pos: [lon0 + x / kx, lat0 + y / ky], acc, cut: bestCut, behind, rms, dists, obs };
}
let resectMarkers = [];
function renderResect() {
  resectMarkers.forEach((m) => m.remove());
  resectMarkers = [];
  const sol = solveResect();
  const feats = [];
  state.resect.obs.forEach((o, i) => {
    const el = document.createElement('div');
    el.className = 'mk mk-obs';
    el.textContent = i + 1;
    el.title = `${o.label} – przeciągnij, aby poprawić`;
    const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(o.pos).addTo(map);
    m.on('dragend', () => { const ll = m.getLngLat(); o.pos = [ll.lng, ll.lat]; store.set('resect', state.resect); renderResect(); if (Side.current === 'resect') updateResectResult(); });
    el.addEventListener('click', (ev) => ev.stopPropagation());
    resectMarkers.push(m);
    if (Number.isFinite(o.brg)) {
      const k = sol.obs ? sol.obs.indexOf(o) : -1;
      const len = k >= 0 && sol.pos ? Math.max(sol.dists[k] * 1.3, 300) : 3000;
      const end = GEO.direct(o.pos[1], o.pos[0], norm360(djiToTrue(o.brg) + 180), len);
      feats.push({ type: 'Feature', properties: { color: '#ff8a3d', dash: true }, geometry: { type: 'LineString', coordinates: [o.pos, [end.lon, end.lat]] } });
    }
  });
  if (sol.pos) {
    if (sol.acc < 20000) feats.push({ type: 'Feature', properties: { color: '#ff8a3d', dash: false }, geometry: { type: 'Polygon', coordinates: [circleCoords(sol.pos, Math.max(sol.acc, 5), 60)] } });
    const el = document.createElement('div');
    el.className = 'mk-fixprev';
    el.title = 'Wynik wcięcia wstecz';
    resectMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(sol.pos).addTo(map));
  }
  auxParts.resect = feats;
  updateAux();
  return sol;
}
function updateResectResult() {
  const box = $('#rsResult');
  if (!box) return;
  const sol = solveResect();
  if (sol.err) { box.innerHTML = `<div class="warn">${esc(sol.err)}</div>`; return; }
  if (!sol.pos) { box.innerHTML = `<div class="note">Potrzebne są co najmniej 2 obiekty z wpisanym kursem (masz: ${sol.n}).</div>`; return; }
  const pref = formatCoord(state.fmt, sol.pos[1], sol.pos[0]);
  const warns = [];
  if (sol.cut < 30) warns.push(`Kąt przecięcia tylko ${Math.round(sol.cut)}° – wynik mało pewny. Najlepiej 60–120°.`);
  if (sol.behind.length) warns.push(`Namiar ${sol.behind.join(', ')} „wskazuje” w złą stronę – sprawdź kurs lub obiekt.`);
  box.innerHTML = `
    <div class="coord-big"><span>${esc(state.fmt === 'link' ? formatCoord('dd', sol.pos[1], sol.pos[0]) : pref)}</span><button class="copy" data-copy="${esc(pref)}">Kopiuj</button></div>
    <div class="stats" style="margin-top:6px">Dokładność: ok. ±${fmtDist(sol.acc)} · kąt przecięcia ${Math.round(sol.cut)}°${sol.rms != null ? ` · rozrzut ${fmtDist(sol.rms)}` : ''}</div>
    ${warns.map((w) => `<div class="warn">${esc(w)}</div>`).join('')}
    <div class="btns"><button class="btn primary" id="rsSet">Ustaw jako pozycję drona</button><button class="btn" id="rsIcon">Zapisz jako ikonę</button></div>`;
  $('#rsSet').onclick = () => setDrone(sol.pos, 'wcięcie wstecz');
  $('#rsIcon').onclick = () => {
    pushHistory();
    const time = new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
    state.features.push({ id: uid(), kind: 'icon', coords: sol.pos, icon: 'drone', color: '#ff8a3d', size: 'M', label: `Dron ${time}` });
    commit(); toast('Zapisano pozycję jako ikonę');
  };
}

/* ---------- pierścienie odległości ---------- */
let ringMarkers = [];
function setRings(center, label) {
  state.rings = { step: state.rings?.step || 250, count: state.rings?.count || 5, center, label: label || '' };
  store.set('rings', state.rings);
  renderRings();
  toast('Pierścienie odległości – krok i liczbę zmienisz w panelu Misja');
}
function renderRings() {
  ringMarkers.forEach((m) => m.remove());
  ringMarkers = [];
  const r = state.rings;
  auxParts.rings = [];
  if (r?.center) {
    for (let i = 1; i <= r.count; i++) {
      const d = r.step * i;
      auxParts.rings.push({ type: 'Feature', properties: { color: '#ffffff', dash: i % 2 === 1 }, geometry: { type: 'LineString', coordinates: circleCoords(r.center, d) } });
      const p = GEO.direct(r.center[1], r.center[0], 0, d);
      const el = document.createElement('div');
      el.className = 'mk-ring';
      el.textContent = fmtDist(d);
      ringMarkers.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map));
    }
  }
  updateAux();
}

/* ---------- kreski co 100 m wzdłuż tras ---------- */
function updateTicks() {
  const pts = [];
  for (const f of state.features) {
    if (f.kind !== 'route') continue;
    let carried = 0;     // dystans od początku trasy
    for (let i = 1; i < f.coords.length; i++) {
      const a = f.coords[i - 1], b = f.coords[i];
      const L = legInfo(a, b);
      const first = Math.ceil(carried / 100) * 100 - carried;
      for (let d = first || 100; d < L.dist; d += 100) {
        const p = GEO.direct(a[1], a[0], L.az, d);
        pts.push({ type: 'Feature', properties: { major: Math.round((carried + d) / 100) % 5 === 0 }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
      }
      carried += L.dist;
    }
  }
  map.getSource('ticks')?.setData({ type: 'FeatureCollection', features: pts });
}

/* ---------- siatka MGRS ---------- */
let gridMarkers = [];
function setGrid(on) {
  state.grid = on;
  store.set('grid', on);
  $('#btnGrid')?.classList.toggle('on', on);
  updateGrid();
}
function updateGrid() {
  gridMarkers.forEach((m) => m.remove());
  gridMarkers = [];
  const src = map.getSource('grid');
  if (!state.grid) { src?.setData(EMPTY_FC); return; }
  const z = map.getZoom();
  let step = z >= 14.5 ? 100 : z >= 11.5 ? 1000 : z >= 8.5 ? 10000 : 100000;
  const b = map.getBounds();
  const W = Math.max(b.getWest(), -180), E = Math.min(b.getEast(), 180);
  const S = Math.max(b.getSouth(), -80), N = Math.min(b.getNorth(), 84);
  const feats = [];
  const labels = [];
  const z0 = Math.floor((W + 180) / 6) + 1, z1 = Math.floor((E + 180) / 6) + 1;
  for (let zone = z0; zone <= z1; zone++) {
    const zw = (zone - 1) * 6 - 180, ze = zw + 6;
    const w = Math.max(W, zw), e = Math.min(E, ze);
    if (e <= w) continue;
    const south = (S + N) / 2 < 0;
    const corners = [[w, S], [w, N], [e, S], [e, N], [(w + e) / 2, S], [(w + e) / 2, N], [w, (S + N) / 2], [e, (S + N) / 2]]
      .map(([lo, la]) => GEO.utm(la, lo, zone));
    const Emin = Math.min(...corners.map((c) => c.E)), Emax = Math.max(...corners.map((c) => c.E));
    const Nmin = Math.min(...corners.map((c) => c.N)), Nmax = Math.max(...corners.map((c) => c.N));
    while ((Emax - Emin) / step + (Nmax - Nmin) / step > 160) step *= 10;
    const inZone = (lo) => lo >= zw - 1e-9 && lo <= ze + 1e-9;
    const line = (pts) => {     // dzieli linię na fragmenty mieszczące się w strefie
      let seg = [];
      for (const p of pts) {
        if (inZone(p[0])) seg.push(p); else { if (seg.length > 1) feats.push(seg); seg = []; }
      }
      if (seg.length > 1) feats.push(seg);
    };
    const nS = 24;
    const digits = step >= 100000 ? 0 : 5 - Math.log10(step);
    const lbl = (v) => (digits ? String(Math.floor((((v % 100000) + 100000) % 100000) / step)).padStart(digits, '0') : '');
    for (let x = Math.ceil(Emin / step) * step; x <= Emax; x += step) {
      const pts = [];
      for (let k = 0; k <= nS; k++) { const ll = GEO.utmInv(zone, south, x, Nmin + (Nmax - Nmin) * k / nS); pts.push([ll.lon, ll.lat]); }
      line(pts);
      const top = GEO.utmInv(zone, south, x, Nmax - (Nmax - Nmin) * 0.04);
      if (inZone(top.lon) && top.lon > w && top.lon < e) labels.push({ ll: [top.lon, top.lat], text: lbl(x), cls: 'e' });
    }
    for (let y = Math.ceil(Nmin / step) * step; y <= Nmax; y += step) {
      const pts = [];
      for (let k = 0; k <= nS; k++) { const ll = GEO.utmInv(zone, south, Emin + (Emax - Emin) * k / nS, y); pts.push([ll.lon, ll.lat]); }
      line(pts);
      const left = GEO.utmInv(zone, south, Emin + (Emax - Emin) * 0.03, y);
      if (inZone(left.lon) && left.lat > S && left.lat < N) labels.push({ ll: [left.lon, left.lat], text: lbl(y), cls: 'n' });
    }
  }
  src?.setData({ type: 'FeatureCollection', features: feats.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } })) });
  const c = map.getCenter();
  const sq = GEO.mgrs(c.lat, c.lng, 1).split(' ').slice(0, 2).join(' ');
  labels.filter((l) => l.text).slice(0, 80).forEach((l) => {
    const el = document.createElement('div');
    el.className = `mk-grid ${l.cls}`;
    el.textContent = l.text;
    gridMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(l.ll).addTo(map));
  });
  $('#gridInfo').textContent = `MGRS ${sq} · siatka ${fmtDist(step)}`;
}
map.on('moveend', updateGrid);

/* ---------- motywy: nocny / słoneczny ---------- */
const THEMES = { normal: 'Normalny', night: 'Nocny', sun: 'Słoneczny' };
function applyTheme() {
  const t = settings.theme || 'normal';
  document.body.classList.toggle('theme-night', t === 'night');
  document.body.classList.toggle('theme-sun', t === 'sun');
  for (const k of Object.keys(LABELS)) {
    try { map.setPaintProperty(`lbl-${k}`, 'raster-brightness-max', t === 'night' ? 0.75 : 1); } catch { /* styl się ładuje */ }
  }
  for (const k of Object.keys(BASES)) {
    try {
      map.setPaintProperty(`base-${k}`, 'raster-contrast', t === 'sun' ? 0.25 : 0);
      map.setPaintProperty(`base-${k}`, 'raster-brightness-max', t === 'night' ? 0.75 : 1);
    } catch { /* styl jeszcze się ładuje */ }
  }
  $('#btnTheme')?.classList.toggle('on', t !== 'normal');
}
function cycleTheme() {
  const order = ['normal', 'night', 'sun'];
  settings.theme = order[(order.indexOf(settings.theme || 'normal') + 1) % 3];
  saveSettings(); applyTheme();
  toast(`Tryb: ${THEMES[settings.theme]}`);
}

/* ---------- opisy narzędzi (dymki) ---------- */
const Tip = (() => {
  const el = document.createElement('div');
  el.id = 'tip';
  el.hidden = true;
  document.body.appendChild(el);
  let timer = null, cur = null;
  function show(target) {
    const title = target.dataset.tipTitle || '', key = target.dataset.tipKey || '', text = target.dataset.tip || '';
    el.innerHTML = `<div class="tip-h"><b>${esc(title)}</b>${key ? `<kbd>${esc(key)}</kbd>` : ''}</div>${text ? `<div>${esc(text)}</div>` : ''}`;
    el.hidden = false;
    const r = target.getBoundingClientRect(), tr = el.getBoundingClientRect();
    let x, y;
    if (target.closest('#toolbar')) { x = r.right + 10; y = r.top + r.height / 2 - tr.height / 2; }
    else { x = r.left + r.width / 2 - tr.width / 2; y = r.bottom + 8; if (y + tr.height > innerHeight - 8) y = r.top - tr.height - 8; }
    el.style.left = `${clamp(x, 6, innerWidth - tr.width - 6)}px`;
    el.style.top = `${clamp(y, 6, innerHeight - tr.height - 6)}px`;
  }
  const canHover = () => !window.matchMedia || window.matchMedia('(hover: hover)').matches;
  document.addEventListener('mouseover', (e) => {
    if (!canHover() || e.sourceCapabilities?.firesTouchEvents) return;
    const t = e.target.closest?.('[data-tip-title]');
    if (t === cur) return;
    cur = t;
    clearTimeout(timer);
    el.hidden = true;
    if (t) timer = setTimeout(() => show(t), 180);
  });
  document.addEventListener('mousedown', () => { clearTimeout(timer); el.hidden = true; });
  return {
    set(sel, title, key, text) {
      $$(sel).forEach((n) => { n.dataset.tipTitle = title; n.dataset.tipKey = key || ''; n.dataset.tip = text || ''; n.removeAttribute('title'); });
    },
  };
})();
function applyTips() {
  for (const t of TOOLS) Tip.set(`.tool[data-tool="${t.id}"]`, t.name, t.key, t.desc);
  Tip.set('#btnUndo', 'Cofnij', 'Ctrl+Z', 'Cofa ostatnią zmianę na mapie.');
  Tip.set('#btnLog', 'Dziennik misji', 'J', 'Wpisy z godziną i pozycją. Klawisz J dodaje wpis od razu.');
  Tip.set('[data-panel="pilot"]', 'Ekran pilota', '[ ]', 'Duży kurs i komunikaty na telefonie pilota przez Wi-Fi – bez internetu.');
  Tip.set('.swatch', 'Kolor', '', 'Kolor nowych obiektów. Gdy obiekt jest zaznaczony – zmienia jego kolor.');
  Tip.set('[data-base="orto"]', 'Ortofotomapa', '1', 'Zdjęcia lotnicze GUGiK – najdokładniejszy podkład dla Polski, działa offline.');
  Tip.set('[data-base="sat"]', 'Satelita', '2', 'Zdjęcia satelitarne Esri – zapisują się tylko podczas oglądania.');
  Tip.set('[data-base="topo"]', 'Mapa topograficzna', '3', 'BDOT10k: budynki, drogi, lasy, linie energetyczne. Działa offline.');
  Tip.set('#btn3d', 'Widok 3D', 'T', 'Teren w 3D. Prawy przycisk + przeciąganie obraca i pochyla mapę.');
  Tip.set('#btnCompass', 'Kompas', 'K', 'Duży kompas 360° obracający się z mapą → mały → ukryty.');
  Tip.set('#btnGrid', 'Siatka MGRS', 'G', 'Linie siatki MGRS z opisami (10 km / 1 km / 100 m wg przybliżenia).');
  Tip.set('#btnLabels', 'Napisy', 'H', 'Nazwy miejscowości, ulice i numery domów (od przybliżenia 15) na Orto i Satelicie. Działa offline. Co pokazywać – w Ustawieniach.');
  Tip.set('[data-vmode="hidden"]', 'Bez obrazu', '', 'Ukrywa podgląd z drona i zwalnia kartę przechwytującą.');
  Tip.set('[data-vmode="float"]', 'Okno z obrazem', 'W', 'Pływające okno z obrazem z drona – przesuwasz i rozciągasz.');
  Tip.set('[data-vmode="split"]', 'Pół na pół', 'S', 'Obraz z drona obok mapy, podział regulujesz separatorem.');
  Tip.set('#gotoInput', 'Idź do współrzędnych', 'Enter', 'Wpisz DD, DMS, MGRS, UTM albo PUWG – mapa przejdzie w to miejsce.');
  Tip.set('.fmt', 'Format współrzędnych', '', 'W tym formacie współrzędne są kopiowane i pokazywane.');
  Tip.set('[data-panel="mission"]', 'Misja', '', 'Nazwa, notatki, prędkość i wiatr, pierścienie, plik misji i karta odpraw.');
  Tip.set('#btnRadar', 'Radar Remote ID', 'D', 'Drony z odbiornika USB: swój i obce na mapie, alarm zbliżenia, pozycja Twojego drona.');
  Tip.set('[data-panel="offline"]', 'Mapy offline', '', 'Pobieranie w tle, obszary lotów, zajętość dysku.');
  Tip.set('[data-panel="data"]', 'Dane i ikony', '', 'Eksport/import GeoJSON i własne ikony SVG.');
  Tip.set('[data-panel="settings"]', 'Ustawienia', '', 'Azymuty i deklinacja, formaty, wideo, kompas, tryby wyświetlania.');
  Tip.set('#btnTheme', 'Tryb wyświetlania', '', 'Normalny → nocny (czerwony, przyciemniony) → słoneczny (wysoki kontrast).');
}

/* ---------- panele: namiar, wcięcie wstecz, misja ---------- */
const geoMagSeg = (id, mag) => `<span class="seg sm" id="${id}"><button data-m="0" class="${mag ? '' : 'on'}">geograficzny</button><button data-m="1" class="${mag ? 'on' : ''}">magnetyczny</button></span>`;

Object.assign(PANELS, {
  bearing: {
    title: 'Namiar – punkt z azymutu i odległości',
    render(body) {
      const o = state.shotOrigin;
      const mag = store.get('shotMag', false), chain = store.get('shotChain', false);
      const pref = state.fmt === 'link' ? 'dd' : state.fmt;
      const shots = state.features.filter((f) => f.kind === 'shot').slice(-10).reverse();
      body.innerHTML = `
        <h3>Od punktu</h3>
        ${o ? `<div class="coord-big"><span>${esc(formatCoord(pref, o[1], o[0]))}</span></div><div class="note">Kliknij mapę, aby zmienić punkt startowy.</div>`
    : '<div class="warn">Kliknij na mapie punkt startowy (swoją pozycję) – albo ikonę.</div>'}
        <h3>Azymut</h3>
        <div class="row"><input type="text" id="bAz" inputmode="decimal" placeholder="np. 47" class="big-in"><span class="muted">°</span></div>
        <div class="row">${geoMagSeg('bMag', mag)}</div>
        <h3>Odległość</h3>
        <div class="row"><input type="text" id="bDist" inputmode="decimal" placeholder="np. 850 albo 1,2 km" class="big-in"></div>
        <div class="row"><label><input type="checkbox" id="bChain" ${chain ? 'checked' : ''}> Więcej punktów – kolejny namiar od wyznaczonego punktu</label></div>
        <div class="btns"><button class="btn primary" id="bGo">Wyznacz punkt (Enter)</button></div>
        ${shots.length ? `<h3>Wyznaczone punkty</h3><div class="coord-list">${shots.map((f) => {
    const t = f.coords[1]; const v = formatCoord(state.fmt, t[1], t[0]);
    return `<div class="coord-row"><span class="lbl">${esc(f.label)}</span><span class="val">${esc(state.fmt === 'link' ? formatCoord('dd', t[1], t[0]) : v)}</span><button class="copy" data-copy="${esc(v)}">Kopiuj</button></div>`;
  }).join('')}</div><div class="note">Kliknij punkt na mapie (narzędzie Zaznacz), żeby zobaczyć wszystkie formaty.</div>` : ''}`;
      $('#bMag', body).onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; store.set('shotMag', b.dataset.m === '1'); $$('#bMag button', body).forEach((x) => x.classList.toggle('on', x === b)); };
      $('#bChain', body).onchange = (e) => store.set('shotChain', e.target.checked);
      $('#bGo', body).onclick = computeShot;
      ['bAz', 'bDist'].forEach((id) => $('#' + id, body).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); if (id === 'bAz' && !$('#bDist', body).value) $('#bDist', body).focus(); else computeShot(); }
      }));
    },
  },

  resect: {
    title: 'Wcięcie wstecz – pozycja drona',
    render(body) {
      const obs = state.resect.obs;
      body.innerHTML = `
        <div class="note">1. Pilot obraca drona tak, żeby obiekt był na środku kadru, i podaje kurs z DJI Fly.<br>
        2. Kliknij ten obiekt na mapie (albo jego ikonę) i wpisz kurs.<br>3. Powtórz dla 2–3 obiektów w różnych kierunkach.</div>
        <div class="row"><label>Kursy z DJI Fly są</label>${geoMagSeg('rsMag', settings.djiMag)}</div>
        <h3>Obiekty (${obs.length})</h3>
        ${obs.length ? obs.map((o, i) => `<div class="obs-row">
            <span class="obs-n">${i + 1}</span>
            <input type="text" class="obs-name" data-obs-name="${o.id}" value="${esc(o.label)}">
            <input type="text" inputmode="decimal" class="obs-brg" data-obs-brg="${o.id}" value="${o.brg ?? ''}" placeholder="kurs °">
            <button class="copy" data-obs-del="${o.id}" title="Usuń">✕</button></div>`).join('')
    : '<div class="warn">Kliknij na mapie pierwszy obiekt charakterystyczny.</div>'}
        <h3>Wynik</h3>
        <div id="rsResult"></div>
        <div class="btns" style="margin-top:12px"><button class="btn danger" id="rsClear">Wyczyść obiekty</button></div>
        <div class="note">Dokładność zakłada błąd kursu ok. 2°. Najlepsze wyniki daje kąt przecięcia namiarów 60–120° i obiekty niezbyt daleko od drona.</div>`;
      $('#rsMag', body).onclick = (e) => {
        const b = e.target.closest('[data-m]'); if (!b) return;
        settings.djiMag = b.dataset.m === '1'; saveSettings();
        $$('#rsMag button', body).forEach((x) => x.classList.toggle('on', x === b));
        renderResect(); updateResectResult(); updateHud(); updateDroneArrow();
      };
      $$('[data-obs-brg]', body).forEach((inp) => inp.addEventListener('input', () => {
        const o = obs.find((x) => x.id === inp.dataset.obsBrg);
        const v = parseFloat(inp.value.replace(',', '.'));
        o.brg = Number.isFinite(v) ? norm360(v) : null;
        store.set('resect', state.resect); renderResect(); updateResectResult();
      }));
      $$('[data-obs-brg]', body).forEach((inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); }));
      $$('[data-obs-name]', body).forEach((inp) => inp.addEventListener('input', () => {
        obs.find((x) => x.id === inp.dataset.obsName).label = inp.value; store.set('resect', state.resect);
      }));
      $$('[data-obs-del]', body).forEach((b) => b.onclick = () => {
        state.resect.obs = obs.filter((x) => x.id !== b.dataset.obsDel); store.set('resect', state.resect); renderResect(); Side.refresh();
      });
      $('#rsClear', body).onclick = () => { state.resect.obs = []; store.set('resect', state.resect); renderResect(); Side.refresh(); };
      updateResectResult();
    },
  },

  mission: {
    title: 'Misja',
    render(body, ctx) {
      const m = state.mission, r = state.rings;
      const pending = ctx?.pendingImport;
      body.innerHTML = `
        ${pending ? `<div class="area-form"><h3>Wczytywanie: ${esc(pending.mission?.name || 'misja')}</h3>
          <div class="note">Na mapie są już obiekty (${state.features.length}). Co zrobić?</div>
          <div class="btns"><button class="btn primary" id="mReplace">Zastąp obecne</button><button class="btn" id="mMerge">Dołącz do obecnych</button><button class="btn" id="mCancelImp">Anuluj</button></div></div>` : ''}
        <h3>Opis</h3>
        <div class="row"><input type="text" id="mName" value="${esc(m.name)}" placeholder="Nazwa misji" style="flex:1"></div>
        <textarea id="mNotes" rows="4" placeholder="Notatki: cel, ograniczenia, kontakty, kanały…">${esc(m.notes)}</textarea>
        <h3>Parametry lotu</h3>
        <div class="row"><label>Prędkość przelotowa</label><input type="number" id="mSpeed" min="1" max="30" step="0.5" value="${m.speed}" style="width:76px"><span class="muted">m/s</span></div>
        <div class="row"><label>Planowana wysokość</label><input type="number" id="mAlt" min="0" max="500" step="5" value="${m.alt}" style="width:76px"><span class="muted">m</span></div>
        <h3>Wiatr</h3>
        <div class="row"><label>Wieje z kierunku</label><input type="number" id="mWDir" min="0" max="359" step="5" value="${m.windDir}" style="width:76px"><span class="muted">°</span></div>
        <div class="row"><label>Prędkość wiatru</label><input type="number" id="mWSpd" min="0" max="25" step="0.5" value="${m.windSpeed}" style="width:76px"><span class="muted">m/s</span></div>
        <div class="note">Przy wietrze &gt; 0 trasy pokazują kurs do ustawienia z poprawką na znoszenie i czas przelotu. Kierunek wiatru jak w prognozie (skąd wieje, geograficznie).</div>
        <div class="row"><label>Deklinacja magnetyczna</label><input type="number" id="mDecl" step="0.1" value="${settings.decl}" style="width:76px"><span class="muted">°</span></div>
        <h3>Pierścienie odległości</h3>
        ${r?.center ? `<div class="stats">Środek: ${esc(r.label || formatCoord('mgrs', r.center[1], r.center[0]))}</div>
          <div class="row"><label>Co</label><select id="mRStep">${[100, 250, 500, 1000].map((v) => `<option value="${v}"${v === r.step ? ' selected' : ''}>${fmtDist(v)}</option>`).join('')}</select>
          <label style="flex:0">×</label><select id="mRCount">${[3, 4, 5, 6, 8, 10].map((v) => `<option${v === r.count ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
          <div class="btns"><button class="btn sm danger" id="mRClear">Usuń pierścienie</button></div>`
    : '<div class="note">Zaznacz ikonę (np. Start) albo kliknij prawym przyciskiem punkt na mapie i wybierz „Pierścienie stąd”.</div>'}
        <h3>Plik misji</h3>
        <div class="note">Zapisuje wszystko: trasy, punkty, namiary, ikony, rysunki, obszary offline, wiatr, deklinację i notatki.</div>
        <div class="btns"><button class="btn primary" id="mSave">Zapisz misję (.navmis)</button><button class="btn" id="mLoad">Wczytaj misję</button></div>
        <h3>Karta odpraw</h3>
        <div class="note">Mapa z bieżącego widoku (ustaw go przed otwarciem), tabele kursów, punkty i współrzędne MGRS. Drukujesz albo zapisujesz jako PDF.</div>
        <div class="btns"><button class="btn primary" id="mBrief">Otwórz kartę odpraw</button></div>`;

      const num = (id, key, after) => $('#' + id, body).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value); if (!Number.isFinite(v)) return;
        m[key] = v; saveMission(); after?.();
      });
      $('#mName', body).oninput = (e) => { m.name = e.target.value; saveMission(); updateMissionTitle(); };
      $('#mNotes', body).oninput = (e) => { m.notes = e.target.value; saveMission(); };
      const relegs = () => { renderFeatures(); };
      num('mSpeed', 'speed', relegs); num('mAlt', 'alt'); num('mWDir', 'windDir', relegs); num('mWSpd', 'windSpeed', relegs);
      $('#mDecl', body).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value); if (!Number.isFinite(v)) return;
        settings.decl = v; saveSettings(); renderFeatures(); Compass.update(); renderResect();
      });
      if (r?.center) {
        $('#mRStep', body).onchange = (e) => { r.step = +e.target.value; store.set('rings', r); renderRings(); };
        $('#mRCount', body).onchange = (e) => { r.count = +e.target.value; store.set('rings', r); renderRings(); };
        $('#mRClear', body).onclick = () => { state.rings = null; store.set('rings', null); renderRings(); Side.refresh(); };
      }
      $('#mSave', body).onclick = saveMissionFile;
      $('#mLoad', body).onclick = () => $('#fileMission').click();
      $('#mBrief', body).onclick = openBriefing;
      if (pending) {
        $('#mReplace', body).onclick = () => { applyMission(pending, true); Side.open('mission'); };
        $('#mMerge', body).onclick = () => { applyMission(pending, false); Side.open('mission'); };
        $('#mCancelImp', body).onclick = () => Side.open('mission');
      }
    },
  },
});

function updateMissionTitle() {
  $('#missionName').textContent = state.mission.name || '';
  document.title = state.mission.name ? `${state.mission.name} · NavStudi0` : 'NavStudi0';
}

/* ---------- plik misji ---------- */
function missionData() {
  const usedIcons = new Set(state.features.filter((f) => f.kind === 'icon').map((f) => f.icon));
  const c = map.getCenter();
  return {
    format: 'navstudi0-mission', version: 1, app: 'NavStudi0 0.9', saved: new Date().toISOString(),
    mission: state.mission,
    settings: { decl: settings.decl, azMode: settings.azMode, djiMag: !!settings.djiMag },
    drone: state.drone, rings: state.rings, resect: state.resect, log: state.log, search: state.search, cam: state.cam,
    droneProfile: (({ id, name, cams }) => ({ id, name, cams }))(droneById(state.cam.drone)),
    features: state.features,
    customIcons: customIcons.filter((i) => usedIcons.has(i.id)),
    areas: areas.map((a) => ({ name: a.name, bbox: a.bbox, zmax: a.zmax })),
    view: { center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing() },
  };
}
function saveMissionFile() {
  const name = (state.mission.name || 'misja').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'misja';
  downloadFile(`${name}_${new Date().toISOString().slice(0, 10)}.navmis`, JSON.stringify(missionData(), null, 1));
  toast('Zapisano plik misji');
}
$('#fileMission').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('To nie jest plik misji'); return; }
  if (data.format !== 'navstudi0-mission') {
    if (data.type === 'FeatureCollection') { toast('To GeoJSON – wczytaj go w zakładce Dane'); return; }
    toast('Nieznany format pliku'); return;
  }
  if (state.features.length) Side.open('mission', { pendingImport: data });
  else { applyMission(data, true); Side.open('mission'); }
});
async function applyMission(data, replace) {
  pushHistory();
  for (const ic of data.customIcons || []) if (!customIcons.some((c) => c.id === ic.id)) customIcons.push(ic);
  store.set('customIcons', customIcons);
  buildIconBar();
  const feats = (data.features || []).map((f) => ({ ...f, id: replace ? f.id : uid() }));
  state.features = replace ? feats : [...state.features, ...feats];
  state.selectedId = null;
  if (replace || !state.mission.name) state.mission = Object.assign({}, MISSION_DEFAULT, data.mission || {});
  if (data.settings) {
    if (Number.isFinite(data.settings.decl)) settings.decl = data.settings.decl;
    if (data.settings.djiMag != null) settings.djiMag = data.settings.djiMag;
    saveSettings();
  }
  if (replace) {
    state.drone = data.drone || null;
    state.rings = data.rings || null;
    state.resect = data.resect || { obs: [] };
    state.log = data.log || [];
    if (data.search) state.search = Object.assign(state.search, data.search, { datum: null });
    const dp = data.droneProfile;
    if (dp && dp.id && Array.isArray(dp.cams) && dp.cams.length && !allDrones().some((d) => d.id === dp.id)) {
      customDrones.push({ id: String(dp.id), name: String(dp.name || 'Dron z misji').slice(0, 60),
        cams: dp.cams.filter((c) => Number.isFinite(+c.dfov)).map((c) => ({ name: String(c.name || 'Obiektyw').slice(0, 40), dfov: +c.dfov })) });
      saveDrones();
    }
    if (data.cam) state.cam = Object.assign(state.cam, data.cam);
    if (state.cam.cam === 'wide') state.cam.cam = 0;
    if (state.cam.cam === 'tele') state.cam.cam = 1;
  } else if (data.log) state.log = [...state.log, ...data.log];
  saveLog(); store.set('search', state.search); saveCam(); renderLog();
  saveMission(); saveDrone(); store.set('rings', state.rings); store.set('resect', state.resect);
  commit(); renderDrone(); renderRings(); renderResect(); updateMissionTitle();
  if (replace && data.view?.center) map.jumpTo({ center: data.view.center, zoom: data.view.zoom, bearing: data.view.bearing || 0 });
  let added = 0;
  for (const a of data.areas || []) {
    if (areas.some((x) => x.bbox.every((v, i) => Math.abs(v - a.bbox[i]) < 1e-6))) continue;
    try { const r = await fetch('/api/areas', { method: 'POST', body: JSON.stringify(a) }); if (r.ok) added++; } catch { /* serwer */ }
  }
  if (added) loadAreas();
  toast(`Wczytano misję${data.mission?.name ? `: ${data.mission.name}` : ''}${added ? ` (+${added} obszarów offline)` : ''}`);
}

/* ---------- karta odpraw ---------- */
function captureMap() {
  return new Promise((resolve) => {
    map.once('render', () => {
      try { resolve(map.getCanvas().toDataURL('image/jpeg', 0.88)); } catch { resolve(null); }
    });
    map.triggerRepaint();
  });
}
function briefingOverlaySVG(w, h) {
  const out = [];
  const P = (c) => map.project(c);
  const inView = (p) => p.x > -30 && p.y > -30 && p.x < w + 30 && p.y < h + 30;
  const txt = (x, y, t, cls = '') => `<text x="${x}" y="${y}" class="${cls}">${esc(t)}</text>`;
  for (const f of state.features) {
    if (f.kind === 'route') {
      for (let i = 1; i < f.coords.length; i++) {
        const a = P(f.coords[i - 1]), b = P(f.coords[i]), L = legFull(f.coords[i - 1], f.coords[i]);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const t = `${(settings.azMode === 'mag' ? L.mag : L.az).toFixed(0)}°${windOn() ? ` (ust. ${hdgShown(L).toFixed(0)}°)` : ''} · ${fmtDist(L.dist)}`;
        const bw = t.length * 6.4 + 12;
        if (inView({ x: mx, y: my })) out.push(`<g class="leg"><rect x="${mx - bw / 2}" y="${my - 9}" width="${bw}" height="18" rx="4"/>${txt(mx, my + 4, t)}</g>`);
      }
      f.coords.forEach((c, i) => { const p = P(c); if (inView(p)) out.push(`<g class="wp${i === 0 ? ' start' : ''}"><circle cx="${p.x}" cy="${p.y}" r="10"/>${txt(p.x, p.y + 4, i + 1)}</g>`); });
    }
    if (f.kind === 'icon') {
      const p = P(f.coords); if (!inView(p)) continue;
      const ic = iconById(f.icon);
      const inner = ic.dataUrl ? `<image href="${esc(ic.dataUrl)}" x="-8" y="-8" width="16" height="16"/>`
        : `<g transform="translate(-8,-8) scale(.6667)" fill="none" stroke="${esc(f.color)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${ic.svg}</g>`;
      out.push(`<g class="ic" transform="translate(${p.x},${p.y})"><circle r="13" stroke="${esc(f.color)}"/>${inner}</g>`);
      if (f.label) out.push(`<g class="lab">${txt(p.x, p.y + 27, f.label)}</g>`);
    }
    if (f.kind === 'shot') {
      const p = P(f.coords[1]); if (!inView(p)) continue;
      out.push(`<g class="shot"><circle cx="${p.x}" cy="${p.y}" r="5"/>${txt(p.x + 9, p.y - 7, f.label)}</g>`);
    }
  }
  if (state.drone?.pos) { const p = P(state.drone.pos); if (inView(p)) out.push(`<g class="drone"><circle cx="${p.x}" cy="${p.y}" r="9"/>${txt(p.x + 13, p.y - 10, 'DRON')}</g>`); }
  const b = map.getBearing();
  out.push(`<g class="north" transform="translate(${w - 34},40) rotate(${-b})"><circle r="22"/><path d="M0,-17 L7,4 L0,0 L-7,4Z"/><text y="-24">N</text></g>`);
  return `<svg class="ov" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">${out.join('')}</svg>`;
}
async function openBriefing() {
  let win = null;
  if (!IS_ANDROID) {
    win = window.open('', '_blank');
    if (!win) { toast('Przeglądarka zablokowała nowe okno – zezwól na wyskakujące okna dla localhost'); return; }
    win.document.write('<p style="font:16px sans-serif;padding:20px">Przygotowuję kartę odpraw…</p>');
  } else toast('Przygotowuję kartę odpraw…');
  const img = await captureMap();
  const cv = map.getCanvas(), w = cv.clientWidth, h = cv.clientHeight;
  const m = state.mission, now = new Date();
  const mg = (c) => formatCoord('mgrs', c[1], c[0]), dd = (c) => formatCoord('dd', c[1], c[0]);
  const azCol = settings.azMode === 'mag' ? 'mag' : 'geo';
  const routes = state.features.filter((f) => f.kind === 'route');
  const icons = state.features.filter((f) => f.kind === 'icon');
  const shots = state.features.filter((f) => f.kind === 'shot');
  const startIcon = icons.find((f) => f.icon === 'helipad');
  const ref = startIcon ? { c: startIcon.coords, name: startIcon.label || 'Start' } : routes[0] ? { c: routes[0].coords[0], name: `${routes[0].label || 'Trasa'} WP1` } : null;

  const routeHTML = routes.map((f) => {
    let sum = 0, tsum = 0;
    const rows = [];
    for (let i = 1; i < f.coords.length; i++) {
      const L = legFull(f.coords[i - 1], f.coords[i]);
      sum += L.dist; tsum += L.time;
      rows.push(`<tr><td>WP${i}→${i + 1}</td><td class="b">${L.az.toFixed(1)}°</td><td>${L.mag.toFixed(1)}°</td>
        ${windOn() ? `<td class="b">${hdgShown(L).toFixed(0)}° <small>${azCol}</small></td><td>${L.ok ? L.gs.toFixed(1) : '—'}</td>` : ''}
        <td>${fmtDist(L.dist)}</td><td>${fmtTime(L.time)}</td><td>${fmtDist(sum)}</td><td>${fmtTime(tsum)}</td></tr>`);
    }
    return `<h2>${esc(f.label || 'Trasa')}</h2>
      <table><tr><th>Odcinek</th><th>Kurs geo</th><th>Kurs mag</th>${windOn() ? '<th>Ustaw (wiatr)</th><th>GS m/s</th>' : ''}<th>Dystans</th><th>Czas</th><th>Σ dystans</th><th>Σ czas</th></tr>${rows.join('')}</table>
      <table class="pts"><tr><th>Punkt</th><th>MGRS</th><th>DD</th></tr>${f.coords.map((c, i) => `<tr><td>WP${i + 1}</td><td class="b">${mg(c)}</td><td>${dd(c)}</td></tr>`).join('')}</table>`;
  }).join('');
  const iconRows = icons.map((f) => {
    const r = ref && f !== startIcon ? legInfo(ref.c, f.coords) : null;
    return `<tr><td>${esc(f.label || iconById(f.icon).name)}</td><td>${esc(iconById(f.icon).name)}</td><td class="b">${mg(f.coords)}</td><td>${dd(f.coords)}</td>
      <td>${r ? `${r.az.toFixed(0)}° / ${r.mag.toFixed(0)}° mag · ${fmtDist(r.dist)}` : ''}</td></tr>`;
  }).join('');
  const shotRows = shots.map((f) => `<tr><td>${esc(f.label)}</td><td>${mg(f.coords[0])}</td><td>${(+f.az).toFixed(1)}° ${f.mag ? 'mag' : 'geo'} · ${fmtDist(f.dist)}</td><td class="b">${mg(f.coords[1])}</td><td>${dd(f.coords[1])}</td></tr>`).join('');

  const html = `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Karta odpraw – ${esc(m.name || 'misja')}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font: 11px/1.35 system-ui, "Segoe UI", sans-serif; color: #111; margin: 0; padding: 16px; }
  .bar { position: sticky; top: 0; background: #fff; padding: 8px 0 12px; display: flex; gap: 8px; }
  .bar button { font: 600 13px system-ui; padding: 8px 14px; border-radius: 6px; border: 1px solid #333; background: #ffb020; cursor: pointer; }
  h1 { font-size: 20px; margin: 0 0 2px; } h2 { font-size: 14px; margin: 16px 0 6px; border-bottom: 2px solid #111; padding-bottom: 2px; }
  .meta { color: #444; margin-bottom: 8px; } .params { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 8px 0; }
  .params b { font-family: ui-monospace, Consolas, monospace; }
  .mapbox { position: relative; border: 1px solid #111; }
  .mapbox img { display: block; width: 100%; }
  .ov { position: absolute; inset: 0; width: 100%; height: 100%; }
  .ov text { font: 700 11px ui-monospace, Consolas, monospace; text-anchor: middle; }
  .ov .wp circle { fill: #3ad0ff; stroke: #001018; stroke-width: 2; } .ov .wp.start circle { fill: #4cd98a; }
  .ov .leg rect { fill: rgba(255,255,255,.92); stroke: #0a6c8f; } .ov .leg text { fill: #0a5f7e; font-size: 10px; }
  .ov .ic circle { fill: rgba(255,255,255,.92); stroke-width: 2.5; } .ov .lab text { fill: #000; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
  .ov .shot circle { fill: #ffb020; stroke: #000; stroke-width: 2; } .ov .shot text { text-anchor: start; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
  .ov .drone circle { fill: #ff8a3d; stroke: #000; stroke-width: 2; } .ov .drone text { text-anchor: start; paint-order: stroke; stroke: #fff; stroke-width: 3px; }
  .ov .north circle { fill: rgba(255,255,255,.9); stroke: #000; } .ov .north path { fill: #d22; } .ov .north text { font-size: 12px; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0 8px; page-break-inside: avoid; }
  th, td { border: 1px solid #999; padding: 3px 5px; text-align: left; vertical-align: top; }
  th { background: #eee; font-size: 10px; } td { font-family: ui-monospace, Consolas, monospace; } td.b { font-weight: 700; }
  .notes { white-space: pre-wrap; border: 1px solid #999; padding: 6px; min-height: 30px; }
  .foot { margin-top: 14px; color: #666; font-size: 9px; }
  @media print { .bar { display: none; } body { padding: 0; } }
</style></head><body>
<div class="bar"><button onclick="print()">Drukuj / Zapisz jako PDF</button></div>
<h1>${esc(m.name || 'Karta odpraw')}</h1>
<div class="meta">NavStudi0 · karta odpraw · ${now.toLocaleString('pl-PL')}</div>
<div class="params">
  <span>Prędkość: <b>${m.speed} m/s</b></span><span>Wysokość: <b>${m.alt} m</b></span>
  <span>Wiatr: <b>${windOn() ? `z ${m.windDir}° · ${m.windSpeed} m/s` : 'nie uwzględniono'}</b></span>
  <span>Deklinacja: <b>${settings.decl >= 0 ? '+' : ''}${settings.decl}°</b> (mag = geo − dekl.)</span>
  <span>Środek mapy: <b>${esc(formatCoord('mgrs', map.getCenter().lat, map.getCenter().lng))}</b></span>
</div>
${img ? `<div class="mapbox"><img src="${img}" alt="Mapa">${briefingOverlaySVG(w, h)}</div>` : '<p>Nie udało się zapisać obrazu mapy.</p>'}
${m.notes ? `<h2>Notatki</h2><div class="notes">${esc(m.notes)}</div>` : ''}
${routeHTML}
${icons.length ? `<h2>Punkty charakterystyczne${ref ? ` <small style="font-weight:400">(kierunek od: ${esc(ref.name)})</small>` : ''}</h2>
  <table><tr><th>Nazwa</th><th>Typ</th><th>MGRS</th><th>DD</th><th>Od startu</th></tr>${iconRows}</table>` : ''}
${shots.length ? `<h2>Namiary</h2><table><tr><th>Punkt</th><th>Od (MGRS)</th><th>Azymut · odległość</th><th>MGRS</th><th>DD</th></tr>${shotRows}</table>` : ''}
${state.log.length ? `<h2>Dziennik misji</h2><table><tr><th>#</th><th>Czas</th><th>MGRS</th><th>Notatka</th></tr>${state.log.map((e, i) => `<tr><td>${i + 1}</td><td>${logTime(e.t)}</td><td class="b">${e.pos ? mg(e.pos) : '—'}</td><td>${esc(e.note || '')}</td></tr>`).join('')}</table>` : ''}
${state.drone?.pos ? `<h2>Ostatnia pozycja drona</h2><table><tr><th>MGRS</th><th>DD</th><th>Źródło</th></tr><tr><td class="b">${mg(state.drone.pos)}</td><td>${dd(state.drone.pos)}</td><td>${esc(state.drone.src || '')}</td></tr></table>` : ''}
<div class="foot">Kursy geograficzne liczone na elipsoidzie WGS84. Mapa: ${esc(BASES[state.base].attribution)}.</div>
</body></html>`;
  if (IS_ANDROID) { window.NavAndroid.printHtml(`Karta odpraw – ${m.name || 'misja'}`, html); return; }
  win.document.open();
  win.document.write(html);
  win.document.close();
}

/* =====================================================================
   Partia 2: teren (NMT), namiar i ślad kamery, profil terenu, widoczność,
   wzorce przeszukiwania, dziennik misji, ekran pilota
   ===================================================================== */

/* ---------- próbnik modelu terenu (kafelki terrarium, interpolacja) ---------- */
const DEM = (() => {
  const tiles = new Map();     // "z/x/y" -> Uint8ClampedArray | null | Promise
  const txy = (lat, lon, z) => {
    const n = 2 ** z, r = clamp(lat, -85, 85) * D2R;
    return { xf: (lon + 180) / 360 * n, yf: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n };
  };
  function load(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (tiles.has(key)) return tiles.get(key);
    const p = (async () => {
      try {
        const res = await fetch(`/tiles/dem/${z}/${x}/${y}`);
        if (!res.ok) { tiles.set(key, null); return null; }
        const bmp = await createImageBitmap(await res.blob());
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        const data = ctx.getImageData(0, 0, 256, 256).data;
        tiles.set(key, data);
        return data;
      } catch { tiles.set(key, null); return null; }
    })();
    tiles.set(key, p);
    return p;
  }
  async function preload(points, z = 14) {     // points: [[lon,lat], …]
    const keys = new Map();
    for (const [lon, lat] of points) {
      const { xf, yf } = txy(lat, lon, z);
      const x = Math.floor(xf), y = Math.floor(yf);
      keys.set(`${x}/${y}`, [x, y]);
    }
    await Promise.all([...keys.values()].map(([x, y]) => load(z, x, y)));
  }
  function px(data, i, j) {
    i = clamp(i, 0, 255); j = clamp(j, 0, 255);
    const k = (j * 256 + i) * 4;
    return data[k] * 256 + data[k + 1] + data[k + 2] / 256 - 32768;
  }
  function get(lat, lon, z = 14) {           // synchronicznie – po preload
    const { xf, yf } = txy(lat, lon, z);
    const x = Math.floor(xf), y = Math.floor(yf);
    const data = tiles.get(`${z}/${x}/${y}`);
    if (!data || data instanceof Promise) return null;
    const fx = (xf - x) * 256 - 0.5, fy = (yf - y) * 256 - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
    return px(data, i, j) * (1 - u) * (1 - v) + px(data, i + 1, j) * u * (1 - v) + px(data, i, j + 1) * (1 - u) * v + px(data, i + 1, j + 1) * u * v;
  }
  async function at(lat, lon, z = 14) { await preload([[lon, lat]], z); return get(lat, lon, z); }
  return { preload, get, at };
})();
elevationAt = (lat, lon) => DEM.at(lat, lon, 14);

/* punkt odniesienia wysokości H (DJI liczy wysokość od miejsca startu) */
function takeoffPoint() {
  const start = state.features.find((f) => f.kind === 'icon' && f.icon === 'helipad');
  if (start) return { c: start.coords, name: start.label || 'Start' };
  const route = state.features.find((f) => f.kind === 'route');
  if (route) return { c: route.coords[0], name: `${route.label || 'Trasa'} WP1` };
  return null;
}

/* ---------- kamera drona: namiar na środek kadru i ślad kadru ---------- */
/* ---------- profile dronów (kamery) – sprzęt się zmienia, dane trzymamy w jednym miejscu ----------
   dfov = kąt widzenia po przekątnej (tak podaje DJI w specyfikacji jako „FOV”/„DFOV”). */
const BUILTIN_DRONES = [
  { id: 'air3', name: 'DJI Air 3', builtin: true, cams: [{ name: 'Szeroka 24 mm', dfov: 82 }, { name: 'Tele 70 mm', dfov: 35 }] },
  { id: 'air3s', name: 'DJI Air 3S', builtin: true, cams: [{ name: 'Szeroka 24 mm', dfov: 84 }, { name: 'Tele 70 mm', dfov: 35 }] },
  { id: 'm3t', name: 'DJI Mavic 3T', builtin: true, cams: [{ name: 'Szeroka 24 mm', dfov: 84 }, { name: 'Tele 162 mm', dfov: 15 }, { name: 'Termowizja 40 mm', dfov: 61 }] },
  { id: 'm4t', name: 'DJI Matrice 4T', builtin: true, cams: [{ name: 'Szeroka 24 mm', dfov: 82 }, { name: 'Średni tele 70 mm', dfov: 35 }, { name: 'Tele 168 mm', dfov: 15 }, { name: 'Termowizja 53 mm', dfov: 45 }] },
];
let customDrones = store.get('drones', []);
let droneEdit = null;     // id profilu edytowanego w panelu
const saveDrones = () => store.set('drones', customDrones);
const allDrones = () => [...BUILTIN_DRONES, ...customDrones];
const droneById = (id) => allDrones().find((d) => d.id === id) || BUILTIN_DRONES[0];
/* ogniskowa ekwiwalentna (pełna klatka 36×24, przekątna 43,27 mm) → kąt po przekątnej */
const mmToDfov = (mm) => 2 * Math.atan(43.267 / (2 * mm)) / D2R;
/* „82°”, „82”, „24 mm”, „24mm”, „82,1 st.” → stopnie po przekątnej albo null */
function parseFov(txt) {
  const m = String(txt || '').trim().toLowerCase().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*(°|deg|st\.?|stopni|stopnie|mm)?$/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  const dfov = m[2] === 'mm' ? (v >= 4 && v <= 2000 ? mmToDfov(v) : null) : (v > 0.5 && v < 179 ? v : null);
  return dfov != null ? Math.round(dfov * 10) / 10 : null;
}
/* profil jako tekst: 1. linia nazwa, dalej „obiektyw: 82°” albo „obiektyw: 24 mm” */
function droneToText(d) {
  return [d.name, ...d.cams.map((c) => `${c.name}: ${c.src || `${+c.dfov.toFixed(1)}°`}`)].join('\n');
}
function droneFromText(txt) {
  const lines = String(txt || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { err: 'Wpisz nazwę drona w pierwszej linii.' };
  const name = lines[0].replace(/^nazwa\s*[:=]\s*/i, '').slice(0, 60);
  const cams = [], bad = [];
  for (const l of lines.slice(1)) {
    const m = l.match(/^(.+?)\s*[:=]\s*(.+)$/);
    const dfov = m && parseFov(m[2]);
    if (m && dfov != null) cams.push({ name: m[1].slice(0, 40), dfov, src: m[2].trim() });
    else bad.push(l);
  }
  if (bad.length) return { err: `Nie rozumiem: „${bad[0]}”. Linia obiektywu ma postać „Szeroka: 82°” albo „Szeroka: 24 mm”.` };
  if (!cams.length) return { err: 'Dodaj co najmniej jeden obiektyw, np. „Szeroka: 82°”.' };
  return { name, cams };
}

state.cam = Object.assign({ drone: 'air3', cam: 0, zoom: 1, aspect: '16:9', h: 100, pitch: 30, hdg: null, mode: 'fwd', target: null, ref: 'start', custom: '' }, store.get('cam', {}));
if (state.cam.cam === 'wide') state.cam.cam = 0;      // zapis sprzed profili dronów
if (state.cam.cam === 'tele') state.cam.cam = 1;
const saveCam = () => store.set('cam', state.cam);
/* aktualny obiektyw: { name, dfov } – z profilu albo wpisany ręcznie */
function camLens() {
  if (state.cam.cam === 'custom') {
    const d = parseFov(state.cam.custom);
    return d != null ? { name: 'Własny obiektyw', dfov: d } : null;
  }
  const cams = droneById(state.cam.drone).cams;
  return cams[+state.cam.cam] || cams[0];
}
function camFov() {
  const c = camLens() || BUILTIN_DRONES[0].cams[0];
  const [aw, ah] = state.cam.aspect.split(':').map(Number);
  const a = aw / ah;
  const d = 2 * Math.tan(c.dfov / 2 * D2R) / Math.max(1, state.cam.zoom || 1);
  const w = d * a / Math.sqrt(a * a + 1), h = d / Math.sqrt(a * a + 1);
  return { tx: w / 2, ty: h / 2, hfov: 2 * Math.atan(w / 2) / D2R, vfov: 2 * Math.atan(h / 2) / D2R };
}
const MAX_RAY = 6000;
function rayDir(hdgDeg, pitchDownDeg, tx = 0, ty = 0) {
  const h = hdgDeg * D2R, p = pitchDownDeg * D2R;
  const f = [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), -Math.sin(p)];
  const r = [Math.cos(h), -Math.sin(h), 0];
  const u = [Math.sin(h) * Math.sin(p), Math.cos(h) * Math.sin(p), Math.cos(p)];
  const d = [f[0] + r[0] * tx + u[0] * ty, f[1] + r[1] * tx + u[1] * ty, f[2] + r[2] * tx + u[2] * ty];
  const horiz = Math.hypot(d[0], d[1]);
  return { az: norm360(Math.atan2(d[0], d[1]) / D2R), slope: horiz > 1e-9 ? d[2] / horiz : -1e9, horiz };
}
function rayPath(pos, az, maxD = MAX_RAY, step = 15) {
  const pts = [];
  for (let d = 0; d <= maxD; d += step) { const p = GEO.direct(pos[1], pos[0], az, d); pts.push([p.lon, p.lat, d]); }
  return pts;
}
function intersectRay(pos, altAbs, dir, maxD = MAX_RAY) {
  if (dir.horiz < 1e-9) return { hit: true, c: pos, d: 0 };            // pionowo w dół
  if (dir.slope >= 0) return { hit: false, c: rayPath(pos, dir.az, maxD, maxD)[1].slice(0, 2), d: maxD };
  let prev = null;
  for (const [lon, lat, d] of rayPath(pos, dir.az, maxD)) {
    const g = DEM.get(lat, lon);
    const rayAlt = altAbs + dir.slope * d - d * d / (2 * 6371000 / 0.87) ;   // krzywizna + refrakcja
    if (g != null && rayAlt <= g) {
      if (!prev) return { hit: true, c: [lon, lat], d };
      const t = (prev.ra - prev.g) / ((prev.ra - prev.g) - (rayAlt - g));   // interpolacja między próbkami
      const dd = prev.d + (d - prev.d) * clamp(t, 0, 1);
      const p = GEO.direct(pos[1], pos[0], dir.az, dd);
      return { hit: true, c: [p.lon, p.lat], d: dd };
    }
    if (g != null) prev = { d, g, ra: rayAlt };
  }
  return { hit: false, c: rayPath(pos, dir.az, maxD, maxD)[1].slice(0, 2), d: maxD };
}
async function refAltitude(dronePos) {
  if (state.cam.ref === 'start') {
    const t = takeoffPoint();
    if (t) return { elev: await DEM.at(t.c[1], t.c[0]), name: t.name };
  }
  return { elev: await DEM.at(dronePos[1], dronePos[0]), name: 'teren pod dronem' };
}
async function computeCamera() {
  const c = state.cam;
  const hdgIn = c.hdg ?? state.drone?.hdg;
  if (hdgIn == null) return { err: 'Podaj kurs drona (w panelu albo w panelu DRON).' };
  const hdg = djiToTrue(hdgIn);
  const pitch = clamp(+c.pitch, 0, 90);
  if (c.mode === 'fwd') {
    const pos = state.drone?.pos;
    if (!pos) return { err: 'Brak pozycji drona – ustaw ją (wcięcie wstecz, prawy przycisk „Tu jest dron”) albo kliknij mapę tym narzędziem.' };
    const pts = [pos, ...[0, 1, 2, 3, 4, 5, 6].map((k) => { const p = GEO.direct(pos[1], pos[0], norm360(hdg - 60 + k * 20), MAX_RAY); return [p.lon, p.lat]; })];
    for (let k = 1; k <= 6; k++) { const p = GEO.direct(pos[1], pos[0], hdg, MAX_RAY * k / 6); pts.push([p.lon, p.lat]); }
    await DEM.preload(pts);
    for (const a of [-40, -20, 20, 40]) for (let k = 1; k <= 6; k++) { const p = GEO.direct(pos[1], pos[0], norm360(hdg + a), MAX_RAY * k / 6); pts.push([p.lon, p.lat]); }
    await DEM.preload(pts);
    const ref = await refAltitude(pos);
    if (ref.elev == null) return { err: 'Brak danych terenu (NMT) dla tego miejsca – pobierz obszar w zakładce Offline.' };
    const alt = ref.elev + +c.h;
    const center = intersectRay(pos, alt, rayDir(hdg, pitch));
    const fov = camFov();
    const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => intersectRay(pos, alt, rayDir(hdg, pitch, sx * fov.tx, sy * fov.ty), MAX_RAY));
    const tgtElev = center.hit ? DEM.get(center.c[1], center.c[0]) : null;
    return { mode: 'fwd', pos, target: center.c, hit: center.hit, dist: center.d, corners, ref, alt, tgtElev, fov, hdg, pitch };
  }
  // tryb odwrotny: znany cel → pozycja drona
  const tgt = c.target;
  if (!tgt) return { err: 'Kliknij na mapie cel widoczny na środku kadru (narzędzie Kamera, tryb odwrotny).' };
  if (pitch < 1) return { err: 'Przy kącie gimbala bliskim 0° nie da się policzyć odległości – pochyl kamerę w dół.' };
  const tE = await DEM.at(tgt[1], tgt[0]);
  if (tE == null) return { err: 'Brak danych terenu (NMT) dla celu.' };
  let elevRef;
  const t = takeoffPoint();
  if (c.ref === 'start' && t) elevRef = { elev: await DEM.at(t.c[1], t.c[0]), name: t.name };
  else elevRef = { elev: tE, name: 'teren celu (brak punktu startu)' };
  const alt = elevRef.elev + +c.h;
  const d = (alt - tE) / Math.tan(pitch * D2R);
  if (d <= 0) return { err: 'Dron byłby poniżej celu – sprawdź wysokość H i punkt startu.' };
  const p = GEO.direct(tgt[1], tgt[0], norm360(hdg + 180), d);
  return { mode: 'inv', pos: [p.lon, p.lat], target: tgt, hit: true, dist: d, ref: elevRef, alt, tgtElev: tE, hdg, pitch };
}
let camMarkers = [];
let lastCam = null;
async function renderCamera(show = true) {
  camMarkers.forEach((m) => m.remove());
  camMarkers = [];
  auxParts.camera = [];
  lastCam = null;
  if (!show) { updateAux(); return null; }
  if (!camLens()) { updateAux(); return { err: 'Nieprawidłowy kąt widzenia – wpisz np. 82° albo 24 mm.' }; }
  const r = await computeCamera();
  lastCam = r;
  if (!r.err) {
    auxParts.camera.push({ type: 'Feature', properties: { color: '#c77dff', dash: !r.hit }, geometry: { type: 'LineString', coordinates: [r.pos, r.target] } });
    if (r.corners) {
      auxParts.camera.push({ type: 'Feature', properties: { color: '#c77dff', dash: false, op: 0.13 }, geometry: { type: 'Polygon', coordinates: [[...r.corners.map((k) => k.c), r.corners[0].c]] } });
      r.corners.forEach((k) => auxParts.camera.push({ type: 'Feature', properties: { color: '#c77dff', dash: true }, geometry: { type: 'LineString', coordinates: [r.pos, k.c] } }));
    }
    const el = document.createElement('div');
    el.className = 'mk-camtgt';
    el.title = r.mode === 'fwd' ? 'Środek kadru' : 'Cel';
    camMarkers.push(new maplibregl.Marker({ element: el }).setLngLat(r.target).addTo(map));
    if (r.mode === 'inv') {
      const d = document.createElement('div');
      d.className = 'mk-fixprev';
      camMarkers.push(new maplibregl.Marker({ element: d }).setLngLat(r.pos).addTo(map));
    }
  }
  updateAux();
  return r;
}

/* ---------- profil terenu wzdłuż trasy ---------- */
async function routeProfile(f, n = 220) {
  const total = GEO.lengthOf(f.coords);
  if (!total) return null;
  const samples = [], wpAt = [0];
  let acc = 0;
  for (let i = 1; i < f.coords.length; i++) {
    const a = f.coords[i - 1], b = f.coords[i], L = legInfo(a, b);
    const k = Math.max(2, Math.round(n * L.dist / total));
    for (let j = 0; j < k; j++) { const p = GEO.direct(a[1], a[0], L.az, L.dist * j / k); samples.push({ c: [p.lon, p.lat], d: acc + L.dist * j / k }); }
    acc += L.dist;
    wpAt.push(acc);
  }
  samples.push({ c: f.coords.at(-1), d: acc });
  const t = takeoffPoint();
  await DEM.preload([...samples.map((s) => s.c), ...(t ? [t.c] : [])]);
  const base = t ? DEM.get(t.c[1], t.c[0]) : DEM.get(f.coords[0][1], f.coords[0][0]);
  if (base == null) return { err: 'Brak danych terenu – pobierz obszar w zakładce Offline.' };
  samples.forEach((s) => { const g = DEM.get(s.c[1], s.c[0]); s.rel = g == null ? null : g - base; });
  const valid = samples.filter((s) => s.rel != null);
  const alt = +state.mission.alt || 0;
  let minClr = Infinity, minAt = null;
  valid.forEach((s) => { const c = alt - s.rel; if (c < minClr) { minClr = c; minAt = s; } });
  const maxRel = Math.max(...valid.map((s) => s.rel)), minRel = Math.min(...valid.map((s) => s.rel));
  return { samples, wpAt, total: acc, base, baseName: t ? t.name : 'WP1', alt, minClr, minAt, maxRel, minRel };
}
function profileSVG(p, warn) {
  const W = 340, H = 150, padL = 34, padB = 18, padT = 8, padR = 6;
  const vals = p.samples.filter((s) => s.rel != null).map((s) => s.rel);
  const lo = Math.min(...vals, 0) - 10, hi = Math.max(...vals, p.alt) + 15;
  const X = (d) => padL + (W - padL - padR) * d / p.total;
  const Y = (v) => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
  const terr = p.samples.filter((s) => s.rel != null).map((s) => `${X(s.d).toFixed(1)},${Y(s.rel).toFixed(1)}`);
  const danger = p.samples.filter((s) => s.rel != null && p.alt - s.rel < warn);
  const ticks = [];
  const stepV = (hi - lo) > 300 ? 100 : (hi - lo) > 120 ? 50 : 20;
  for (let v = Math.ceil(lo / stepV) * stepV; v <= hi; v += stepV) ticks.push(`<line x1="${padL}" x2="${W - padR}" y1="${Y(v)}" y2="${Y(v)}" class="pg"/><text x="${padL - 3}" y="${Y(v) + 3}" class="pt">${v}</text>`);
  return `<svg class="profile" viewBox="0 0 ${W} ${H}">
    ${ticks.join('')}
    <polygon points="${X(0)},${Y(lo)} ${terr.join(' ')} ${X(p.total)},${Y(lo)}" class="pterr"/>
    ${danger.map((s) => `<circle cx="${X(s.d)}" cy="${Y(s.rel)}" r="1.8" class="pdanger"/>`).join('')}
    <line x1="${padL}" x2="${W - padR}" y1="${Y(p.alt)}" y2="${Y(p.alt)}" class="palt"/>
    <text x="${W - padR - 2}" y="${Y(p.alt) - 3}" class="palt-t">H ${p.alt} m</text>
    <line x1="${padL}" x2="${W - padR}" y1="${Y(0)}" y2="${Y(0)}" class="pzero"/>
    ${p.wpAt.map((d, i) => `<line x1="${X(d)}" x2="${X(d)}" y1="${padT}" y2="${H - padB}" class="pwp"/><text x="${X(d)}" y="${H - 5}" class="pwpt">${i + 1}</text>`).join('')}
  </svg>`;
}
async function fillProfile(f) {
  const box = $('#profBox');
  if (!box) return;
  box.innerHTML = '<div class="note">Liczę profil terenu…</div>';
  const p = await routeProfile(f);
  if (!$('#profBox')) return;
  if (!p || p.err) { box.innerHTML = `<div class="warn">${esc(p?.err || 'Brak trasy')}</div>`; return; }
  const warn = 30;
  const rec = Math.ceil((p.maxRel + warn) / 5) * 5;
  box.innerHTML = profileSVG(p, warn) + `<div class="stats">
    Wysokości względem: ${esc(p.baseName)} (${Math.round(p.base)} m n.p.m.)<br>
    Teren na trasie: od ${Math.round(p.minRel)} do +${Math.round(p.maxRel)} m · planowane H = ${p.alt} m<br>
    Najmniejszy prześwit: <b style="color:${p.minClr < warn ? 'var(--danger)' : 'var(--ok)'}">${Math.round(p.minClr)} m</b> (${fmtDist(p.minAt.d)} od WP1)<br>
    Zalecane H (prześwit ≥ ${warn} m nad terenem): ≥ ${rec} m</div>
    ${p.minClr < warn ? `<div class="warn">Za mały prześwit nad terenem (czerwone punkty). Model terenu nie zawiera drzew ani budynków – dolicz ich wysokość.</div>` : '<div class="note">Model terenu nie zawiera drzew ani budynków.</div>'}`;
}

/* ---------- widoczność drona od pilota (NMT) ---------- */
state.los = Object.assign({ h: null, radius: 2000, eye: 1.5, center: null, label: '' }, store.get('los', {}));
async function computeViewshed() {
  const L = state.los;
  if (!L.center) return { err: 'Wybierz punkt pilota.' };
  const H = L.h ?? (+state.mission.alt || 100);
  const R = L.radius, rays = 180, step = R <= 2000 ? 20 : 35;
  const z = 13;
  const pts = [L.center];
  for (let a = 0; a < 360; a += 10) for (let k = 1; k <= 4; k++) { const p = GEO.direct(L.center[1], L.center[0], a, R * k / 4); pts.push([p.lon, p.lat]); }
  await DEM.preload(pts, z);
  const g0 = DEM.get(L.center[1], L.center[0], z);
  if (g0 == null) return { err: 'Brak danych terenu dla tego miejsca – pobierz obszar w zakładce Offline.' };
  const eye = g0 + L.eye, droneAlt = g0 + H;
  const kc = 1 / (2 * 6371000 / 0.87);
  const feats = [];
  let hiddenCount = 0, total = 0;
  for (let i = 0; i < rays; i++) {
    const az = i * 360 / rays, az2 = (i + 1) * 360 / rays;
    let maxSlope = -Infinity, runStart = null;
    const segs = [];
    for (let d = step; d <= R; d += step) {
      const p = GEO.direct(L.center[1], L.center[0], az + 180 / rays, d);
      const g = DEM.get(p.lat, p.lon, z);
      if (g == null) continue;
      const drop = d * d * kc;
      const slopeTerrain = (g - drop - eye) / d;
      const slopeDrone = (droneAlt - drop - eye) / d;
      const visible = slopeDrone >= maxSlope;
      maxSlope = Math.max(maxSlope, slopeTerrain);
      total++;
      if (!visible) { hiddenCount++; if (runStart == null) runStart = d - step / 2; }
      else if (runStart != null) { segs.push([runStart, d - step / 2]); runStart = null; }
    }
    if (runStart != null) segs.push([runStart, R]);
    for (const [d1, d2] of segs) {
      const q = [[az, d1], [az2, d1], [az2, d2], [az, d2]].map(([a, d]) => { const p = GEO.direct(L.center[1], L.center[0], a, d); return [p.lon, p.lat]; });
      feats.push({ type: 'Feature', properties: { color: '#ff3b3b', op: 0.32, dash: false, noline: true }, geometry: { type: 'Polygon', coordinates: [[...q, q[0]]] } });
    }
  }
  feats.push({ type: 'Feature', properties: { color: '#ff3b3b', dash: true }, geometry: { type: 'LineString', coordinates: circleCoords(L.center, R) } });
  return { feats, pct: total ? hiddenCount / total * 100 : 0, H, g0 };
}
async function renderViewshed() {
  auxParts.los = [];
  updateAux();
  if (!state.los.center) return null;
  const r = await computeViewshed();
  if (!r.err) auxParts.los = r.feats;
  updateAux();
  return r;
}
function startLos(center, label) {
  state.los.center = center; state.los.label = label || '';
  store.set('los', state.los);
  Side.open('los');
}

/* ---------- wzorce przeszukiwania ---------- */
state.search = Object.assign({ type: 'square', az: 0, spacing: 100, legs: 12, length: 1000, tracks: 6, radius: 500, tri: 3, right: true, datum: null }, store.get('search', {}));
const SEARCH_TYPES = { square: 'Rozszerzający się kwadrat', parallel: 'Pasy równoległe', sector: 'Sektorowy (trójkąty)' };
function searchPoints() {
  const s = state.search, d0 = s.datum;
  if (!d0) return [];
  const turn = s.right ? 1 : -1;
  const go = (c, az, dist) => { const p = GEO.direct(c[1], c[0], norm360(az), dist); return [p.lon, p.lat]; };
  const pts = [d0];
  if (s.type === 'square') {
    let c = d0, az = +s.az;
    for (let i = 0; i < Math.max(2, +s.legs); i++) {
      const len = +s.spacing * (Math.floor(i / 2) + 1);
      c = go(c, az, len); pts.push(c);
      az += 90 * turn;
    }
  } else if (s.type === 'parallel') {
    let c = d0, az = +s.az;
    for (let i = 0; i < Math.max(1, +s.tracks); i++) {
      c = go(c, az, +s.length); pts.push(c);
      if (i < +s.tracks - 1) { c = go(c, +s.az + 90 * turn, +s.spacing); pts.push(c); }
      az += 180;
    }
  } else {
    const R = +s.radius, a = +s.az;
    const tri = [[0, 60], [240, 300], [120, 180]].slice(0, clamp(+s.tri, 1, 3));
    for (const [b1, b2] of tri) { pts.push(go(d0, a + b1 * turn, R), go(d0, a + b2 * turn, R), d0); }
  }
  return pts;
}
function renderSearchPreview() {
  const pts = searchPoints();
  auxParts.search = pts.length > 1 ? [{ type: 'Feature', properties: { color: '#4cd98a', dash: true }, geometry: { type: 'LineString', coordinates: pts } }] : [];
  updateAux();
  return pts;
}
function setSearchDatum(c) {
  state.search.datum = c;
  store.set('search', state.search);
  renderSearchPreview();
  Side.open('search');
}
function createSearchRoute() {
  const pts = searchPoints();
  if (pts.length < 2) { toast('Najpierw kliknij punkt startowy (datum) na mapie'); return; }
  pushHistory();
  const n = state.features.filter((f) => f.kind === 'route' && f.search).length + 1;
  const f = { id: uid(), kind: 'route', coords: pts, color: '#4cd98a', label: `${SEARCH_TYPES[state.search.type]} ${n}`, search: state.search.type };
  state.features.push(f);
  state.selectedId = f.id;
  auxParts.search = []; updateAux();
  commit();
  Side.open('feature', f.id);
  toast('Utworzono trasę przeszukiwania');
}

/* ---------- dziennik misji ---------- */
state.log = store.get('log', []);
const saveLog = () => store.set('log', state.log);
let lastCursor = null, lastCursorT = 0;
map.on('mousemove', (e) => { lastCursor = [e.lngLat.lng, e.lngLat.lat]; lastCursorT = Date.now(); });
function addLogEntry() {
  let pos = null, src = '';
  if (lastCursor && Date.now() - lastCursorT < 4000) { pos = lastCursor; src = 'kursor'; }
  else if (state.drone?.pos) { pos = state.drone.pos; src = 'dron'; }
  else { const c = map.getCenter(); pos = [c.lng, c.lat]; src = 'środek mapy'; }
  const e = { id: uid(), t: Date.now(), pos, src, note: '' };
  state.log.push(e);
  saveLog();
  renderLog();
  Side.open('log');
  setTimeout(() => $(`[data-log-note="${e.id}"]`)?.focus(), 30);
}
let logMarkers = [];
function renderLog() {
  logMarkers.forEach((m) => m.remove());
  logMarkers = [];
  if (!store.get('logShow', true)) return;
  state.log.forEach((e, i) => {
    if (!e.pos) return;
    const el = document.createElement('div');
    el.className = 'mk mk-log';
    el.textContent = i + 1;
    el.title = `${new Date(e.t).toLocaleTimeString('pl-PL')} ${e.note || ''}`;
    el.addEventListener('click', (ev) => { ev.stopPropagation(); Side.open('log'); });
    logMarkers.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(e.pos).addTo(map));
  });
}
const logTime = (t) => new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function logText() {
  return state.log.map((e, i) => `${i + 1}. ${logTime(e.t)}  ${e.pos ? formatCoord('mgrs', e.pos[1], e.pos[0]) : '—'}  ${e.note || ''}`).join('\n');
}
function logCSV() {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['nr;czas;data;mgrs;lat;lon;zrodlo;notatka',
    ...state.log.map((e, i) => [i + 1, logTime(e.t), new Date(e.t).toISOString().slice(0, 10), e.pos ? formatCoord('mgrs', e.pos[1], e.pos[0]) : '',
      e.pos?.[1]?.toFixed(6) ?? '', e.pos?.[0]?.toFixed(6) ?? '', e.src, e.note].map(q).join(';'))].join('\r\n');
}

/* ---------- ekran pilota (telefon w sieci lokalnej) ---------- */
state.pilot = Object.assign({ routeId: null, leg: 1, msg: null, on: false }, store.get('pilot', {}));
const savePilot = () => store.set('pilot', state.pilot);
function pilotRoute() {
  return featById(state.pilot.routeId) || null;
}
function pilotPayload() {
  const f = pilotRoute();
  const out = { ts: Date.now(), mission: state.mission.name || '', azMode: settings.azMode, wind: windOn(), msg: state.pilot.msg };
  if (f && f.coords.length >= 2) {
    const n = f.coords.length - 1;
    const i = clamp(state.pilot.leg, 1, n);
    const legAt = (k) => {
      const L = legFull(f.coords[k - 1], f.coords[k]);
      return { i: k, from: k, to: k + 1, az: L.az, mag: L.mag, hdg: L.hdg, hdgMag: L.hdgMag, dist: L.dist, time: L.time, gs: L.gs, ok: L.ok };
    };
    out.route = { name: f.label || 'Trasa', n };
    out.leg = legAt(i);
    if (i < n) out.next = legAt(i + 1);
    let rem = 0, remT = 0;
    for (let k = i; k <= n; k++) { const L = legFull(f.coords[k - 1], f.coords[k]); rem += L.dist; remT += L.time; }
    out.remaining = { dist: rem, time: remT };
    const r = relInfo(f.coords[i]);
    if (r?.rel != null) out.rel = { clock: r.clock, turn: r.turn, dist: r.dist };
  }
  return out;
}
let pilotTimer = null;
async function pushPilot() {
  if (!state.pilot.on) return;
  try { await fetch('/api/pilot', { method: 'POST', body: JSON.stringify(pilotPayload()) }); } catch { /* serwer */ }
}
function pilotChanged() {
  savePilot();
  pushPilot();
  renderFeatures();
  if (Side.current === 'pilot') Side.refresh();
}
function setPilotOn(on) {
  state.pilot.on = on;
  savePilot();
  clearInterval(pilotTimer);
  if (on) { pushPilot(); pilotTimer = setInterval(pushPilot, 3000); }
  else fetch('/api/pilot', { method: 'POST', body: JSON.stringify({ ts: Date.now(), off: true }) }).catch(() => {});
  $('#btnPilot')?.classList.toggle('on', on);
}
function pilotLeg(delta) {
  const f = pilotRoute();
  if (!f) { toast('Wybierz trasę w panelu Pilot'); return; }
  state.pilot.leg = clamp(state.pilot.leg + delta, 1, f.coords.length - 1);
  pilotChanged();
  toast(`Pilot: odcinek WP${state.pilot.leg}→WP${state.pilot.leg + 1}`);
}
function pilotMessage(text, level = 'info') {
  state.pilot.msg = text ? { text, level, ts: Date.now() } : null;
  pilotChanged();
  if (text) toast(`Do pilota: ${text}`);
}

/* ---------- panele partii 2 ---------- */
const segOpts = (id, opts, cur) => `<span class="seg sm" id="${id}">${Object.entries(opts).map(([v, l]) => `<button data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</span>`;
function bindSeg(body, id, cb) {
  $('#' + id, body).onclick = (e) => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    $$(`#${id} button`, body).forEach((x) => x.classList.toggle('on', x === b));
    cb(b.dataset.v);
  };
}

Object.assign(PANELS, {
  camera: {
    title: 'Kamera drona – namiar i ślad kadru',
    render(body) {
      const c = state.cam, t = takeoffPoint();
      const hdgPh = state.drone?.hdg != null ? `z panelu DRON: ${state.drone.hdg}°` : 'np. 45';
      body.innerHTML = `
        <div class="row">${segOpts('cMode', { fwd: 'Dron → cel', inv: 'Cel → dron' }, c.mode)}</div>
        <div class="note">${c.mode === 'fwd'
    ? 'Znana pozycja drona (panel DRON). Wyznacza punkt na środku kadru i ślad tego, co widzi kamera. Kliknięcie mapy tym narzędziem ustawia pozycję drona.'
    : 'Znany cel na środku kadru. Kliknij go na mapie (lub ikonę) – aplikacja wyznaczy, gdzie jest dron.'}</div>
        <h3>Dane z aplikacji sterującej (np. DJI Fly)</h3>
        <div class="row"><label>Kurs drona (°)</label><input type="text" id="cHdg" inputmode="decimal" value="${c.hdg ?? ''}" placeholder="${hdgPh}" style="width:110px"></div>
        <div class="row"><label>Wysokość H (m)</label><input type="number" id="cH" value="${c.h}" step="5" style="width:110px"></div>
        <div class="row"><label>Kąt gimbala w dół (°)</label><input type="number" id="cPitch" value="${c.pitch}" min="0" max="90" step="1" style="width:110px"></div>
        <div class="row"><label>H liczona od</label>${segOpts('cRef', { start: 'startu', ground: 'terenu' }, c.ref)}</div>
        <div class="note">${c.ref === 'start' ? (t ? `Start: ${esc(t.name)} (ikona Start albo WP1 trasy).` : 'Brak punktu startu – postaw ikonę „Start / lądowanie” albo użyta zostanie wysokość terenu.') : 'H traktowana jako wysokość nad terenem pod dronem (tryb Dron → cel) lub pod celem.'}</div>
        <h3>Kamera</h3>
        <div class="row"><label>Dron</label><select id="cDrone" style="flex:1">${allDrones().map((d) => `<option value="${esc(d.id)}"${d.id === droneById(c.drone).id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
          <button class="btn" id="cDrones" title="Dodaj lub edytuj profile dronów">Profile…</button></div>
        <div class="row">${segOpts('cCam', { ...Object.fromEntries(droneById(c.drone).cams.map((k, i) => [i, esc(k.name)])), custom: 'Inny…' }, c.cam)}</div>
        <div class="row" id="cCustomRow"${c.cam === 'custom' ? '' : ' hidden'}><label>Kąt widzenia lub ogniskowa</label><input type="text" id="cCustom" value="${esc(c.custom || '')}" placeholder="np. 82° albo 24 mm" style="width:130px"><span class="muted" id="cCustomV"></span></div>
        <div class="note" id="cLensInfo"></div>
        <div class="row"><label>Zoom cyfrowy</label><input type="number" id="cZoom" value="${c.zoom}" min="1" max="9" step="0.5" style="width:80px"><span class="muted">×</span></div>
        <div class="row"><label>Proporcje</label>${segOpts('cAsp', { '16:9': '16:9 wideo', '4:3': '4:3 zdjęcie' }, c.aspect)}</div>
        <div class="btns"><button class="btn primary" id="cGo">Policz</button><button class="btn" id="cClear">Ukryj z mapy</button></div>
        <h3>Wynik</h3>
        <div id="camResult"><div class="note">Uzupełnij dane i kliknij „Policz”.</div></div>`;
      const upd = (k, conv) => (e) => { const v = conv(e.target.value); state.cam[k] = v; saveCam(); };
      $('#cHdg', body).oninput = upd('hdg', (v) => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? norm360(n) : null; });
      $('#cH', body).oninput = upd('h', Number);
      $('#cPitch', body).oninput = upd('pitch', Number);
      $('#cZoom', body).oninput = (e) => { state.cam.zoom = Math.max(1, Number(e.target.value) || 1); saveCam(); lensInfo(); };
      bindSeg(body, 'cMode', (v) => { state.cam.mode = v; saveCam(); Side.refresh(); });
      bindSeg(body, 'cRef', (v) => { state.cam.ref = v; saveCam(); Side.refresh(); });
      const lensInfo = () => {
        const l = camLens(), f = camFov();
        $('#cLensInfo', body).textContent = l
          ? `${l.name}: ${+l.dfov.toFixed(1)}° po przekątnej → kadr ${f.hfov.toFixed(0)}° × ${f.vfov.toFixed(0)}° (${state.cam.aspect}${state.cam.zoom > 1 ? `, zoom ${state.cam.zoom}×` : ''})`
          : 'Wpisz kąt widzenia po przekątnej (np. 82°) albo ogniskową ekwiwalentną (np. 24 mm).';
      };
      bindSeg(body, 'cCam', (v) => { state.cam.cam = v === 'custom' ? 'custom' : +v; saveCam(); $('#cCustomRow', body).hidden = v !== 'custom'; lensInfo(); });
      $('#cDrone', body).onchange = (e) => { state.cam.drone = e.target.value; if (state.cam.cam !== 'custom') state.cam.cam = 0; saveCam(); Side.refresh(); };
      $('#cDrones', body).onclick = () => Side.open('drones');
      $('#cCustom', body).oninput = (e) => { state.cam.custom = e.target.value; saveCam(); lensInfo(); };
      lensInfo();
      bindSeg(body, 'cAsp', (v) => { state.cam.aspect = v; saveCam(); lensInfo(); });
      ['cHdg', 'cH', 'cPitch', 'cZoom'].forEach((id) => $('#' + id, body).addEventListener('keydown', (e) => { if (e.key === 'Enter') runCamera(); }));
      $('#cGo', body).onclick = runCamera;
      $('#cClear', body).onclick = () => { renderCamera(false); $('#camResult', body).innerHTML = ''; };
      if (lastCam && !lastCam.err) showCamResult(lastCam);
    },
  },

  drones: {
    title: 'Profile dronów',
    render(body) {
      const cur = droneById(state.cam.drone);
      const edit = droneEdit ? customDrones.find((d) => d.id === droneEdit) : null;
      body.innerHTML = `
        <div class="note">Profil to nazwa drona i kąty widzenia jego obiektywów – używane przez narzędzie Kamera (ślad kadru, cel → dron). Wbudowane wartości pochodzą ze specyfikacji producenta.</div>
        <h3>Profile</h3>
        <div class="dr-list">${allDrones().map((d) => `<div class="dr-item${d.id === cur.id ? ' on' : ''}">
          <div><b>${esc(d.name)}</b>${d.builtin ? ' <span class="muted">wbudowany</span>' : ''}<br><span class="muted">${d.cams.map((c) => `${esc(c.name)} ${+c.dfov.toFixed(1)}°`).join(' · ')}</span></div>
          <div class="btns">${d.id === cur.id ? '<span class="muted">używany</span>' : `<button class="btn" data-use="${esc(d.id)}">Użyj</button>`}
            <button class="btn" data-copytxt="${esc(d.id)}" title="Kopiuj jako tekst – do wysłania innym w zespole">Kopiuj</button>
            ${d.builtin ? `<button class="btn" data-dup="${esc(d.id)}">Na wzór</button>` : `<button class="btn" data-edit="${esc(d.id)}">Edytuj</button><button class="btn" data-del="${esc(d.id)}">✕</button>`}</div>
        </div>`).join('')}</div>
        <h3>${edit ? `Edycja: ${esc(edit.name)}` : 'Nowy profil – wpisz albo wklej tekst'}</h3>
        <textarea id="dText" rows="6" style="width:100%;font-family:var(--mono)" placeholder="DJI Mini 4 Pro&#10;Szeroka: 82°&#10;Tele: 70 mm">${esc(edit ? droneToText(edit) : (Side.draftDrone || ''))}</textarea>
        <div class="note">Pierwsza linia – nazwa drona. Każda następna – jeden obiektyw: <b>nazwa: kąt</b> (kąt widzenia po przekątnej, np. „82°”) albo <b>nazwa: ogniskowa</b> (ekwiwalent pełnej klatki, np. „24 mm”). Tak samo wklejasz profil skopiowany od kogoś z zespołu.</div>
        <div id="dPrev" class="stats"></div>
        <div class="btns"><button class="btn primary" id="dSave">${edit ? 'Zapisz zmiany' : 'Dodaj profil'}</button>${edit ? '<button class="btn" id="dCancel">Anuluj</button>' : ''}<button class="btn" id="dBack">← Kamera</button></div>`;
      const prev = () => {
        const r = droneFromText($('#dText', body).value);
        $('#dPrev', body).innerHTML = !$('#dText', body).value.trim() ? '' : r.err ? `<span style="color:var(--danger)">${esc(r.err)}</span>`
          : `${esc(r.name)}: ${r.cams.map((c) => `${esc(c.name)} ${c.dfov}°`).join(' · ')}`;
        if (!edit) Side.draftDrone = $('#dText', body).value;
      };
      $('#dText', body).oninput = prev; prev();
      $('#dSave', body).onclick = () => {
        const r = droneFromText($('#dText', body).value);
        if (r.err) { toast(r.err); return; }
        if (edit) Object.assign(edit, r);
        else { const d = { id: 'u' + uid(), ...r }; customDrones.push(d); state.cam.drone = d.id; state.cam.cam = 0; saveCam(); }
        saveDrones(); Side.draftDrone = ''; droneEdit = null; toast('Zapisano profil'); Side.refresh();
      };
      if (edit) $('#dCancel', body).onclick = () => { droneEdit = null; Side.refresh(); };
      $('#dBack', body).onclick = () => Side.open('camera');
      body.querySelectorAll('[data-use]').forEach((b) => b.onclick = () => { state.cam.drone = b.dataset.use; state.cam.cam = 0; saveCam(); Side.refresh(); });
      body.querySelectorAll('[data-copytxt]').forEach((b) => b.onclick = () => copyText(droneToText(droneById(b.dataset.copytxt))));
      body.querySelectorAll('[data-dup]').forEach((b) => b.onclick = () => { const d = droneById(b.dataset.dup); droneEdit = null; Side.draftDrone = droneToText({ ...d, name: `${d.name} (moja wersja)` }); Side.refresh(); });
      body.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => { droneEdit = b.dataset.edit; Side.refresh(); });
      body.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => {
        const d = customDrones.find((x) => x.id === b.dataset.del);
        if (!d) return;
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Usunąć?'; return; }
        customDrones = customDrones.filter((x) => x !== d); saveDrones();
        if (state.cam.drone === d.id) { state.cam.drone = 'air3'; state.cam.cam = 0; saveCam(); }
        Side.refresh();
      });
    },
  },

  los: {
    title: 'Widoczność drona od pilota',
    render(body) {
      const L = state.los;
      body.innerHTML = `
        <div class="note">Na czerwono: miejsca, gdzie dron na wysokości H <b>nie będzie widoczny</b> z pozycji pilota (zasłoni go teren) – tam łatwo o utratę sygnału i kontaktu wzrokowego.</div>
        <h3>Pozycja pilota</h3>
        <div class="stats">${L.center ? esc(L.label || formatCoord('mgrs', L.center[1], L.center[0])) : 'Nie wybrano – użyj „Widoczność stąd” w panelu punktu lub ikony.'}</div>
        <h3>Parametry</h3>
        <div class="row"><label>Wysokość drona H (m nad pilotem)</label><input type="number" id="lH" value="${L.h ?? state.mission.alt}" step="10" style="width:80px"></div>
        <div class="row"><label>Wysokość anteny / oczu (m)</label><input type="number" id="lEye" value="${L.eye}" step="0.5" style="width:80px"></div>
        <div class="row"><label>Promień</label>${segOpts('lR', { 1000: '1 km', 2000: '2 km', 3000: '3 km', 5000: '5 km' }, L.radius)}</div>
        <div class="btns"><button class="btn primary" id="lGo">Policz widoczność</button><button class="btn" id="lClear">Usuń z mapy</button></div>
        <div id="losResult"></div>
        <div class="note">Model terenu nie zawiera lasów ani budynków – w terenie zabudowanym i leśnym zasłonięć będzie więcej. Wynik orientacyjny.</div>`;
      $('#lH', body).oninput = (e) => { L.h = Number(e.target.value); store.set('los', L); };
      $('#lEye', body).oninput = (e) => { L.eye = Number(e.target.value); store.set('los', L); };
      bindSeg(body, 'lR', (v) => { L.radius = +v; store.set('los', L); });
      $('#lGo', body).onclick = async () => {
        $('#losResult', body).innerHTML = '<div class="note">Liczę…</div>';
        const r = await renderViewshed();
        if (!$('#losResult')) return;
        $('#losResult').innerHTML = !r ? '' : r.err ? `<div class="warn">${esc(r.err)}</div>`
          : `<div class="stats">Teren w punkcie pilota: ${Math.round(r.g0)} m n.p.m. · dron na ${r.H} m nad pilotem<br>Zasłonięte: <b>${r.pct.toFixed(0)}%</b> obszaru w promieniu ${fmtDist(L.radius)}</div>`;
      };
      $('#lClear', body).onclick = () => { auxParts.los = []; updateAux(); state.los.center = null; store.set('los', state.los); Side.refresh(); };
    },
  },

  search: {
    title: 'Wzorzec przeszukiwania',
    render(body) {
      const s = state.search;
      const num = (id, label, key, unit, step = 10) => `<div class="row"><label>${label}</label><input type="number" id="${id}" value="${s[key]}" step="${step}" min="0" style="width:90px"><span class="muted">${unit}</span></div>`;
      body.innerHTML = `
        <div class="note">${s.datum ? `Punkt startowy (datum): ${esc(formatCoord('mgrs', s.datum[1], s.datum[0]))} – kliknij mapę, aby zmienić.` : 'Kliknij na mapie punkt startowy (datum) – np. ostatnie znane położenie szukanego.'}</div>
        <h3>Rodzaj</h3>
        <div class="row">${segOpts('sType', { square: 'Kwadrat', parallel: 'Pasy', sector: 'Sektor' }, s.type)}</div>
        <div class="note">${{ square: 'Rozszerzający się kwadrat od datum: odcinki S, S, 2S, 2S, 3S… z zakrętami 90°. Dobry, gdy położenie jest znane w przybliżeniu.',
    parallel: 'Pasy równoległe od narożnika obszaru: długość L, odstęp S. Do dokładnego przeczesania prostokąta.',
    sector: 'Trójkąty z zakrętami 120° przez datum (jak w IAMSAR). Szybkie, dokładne przeszukanie małego obszaru wokół punktu.' }[s.type]}</div>
        <h3>Parametry</h3>
        ${num('sAz', 'Kierunek pierwszego odcinka', 'az', '°', 5)}
        ${s.type === 'square' ? num('sS', 'Odstęp S', 'spacing', 'm') + num('sLegs', 'Liczba odcinków', 'legs', '', 1) : ''}
        ${s.type === 'parallel' ? num('sL', 'Długość pasa L', 'length', 'm', 50) + num('sS', 'Odstęp S', 'spacing', 'm') + num('sTr', 'Liczba pasów', 'tracks', '', 1) : ''}
        ${s.type === 'sector' ? num('sR', 'Promień R', 'radius', 'm', 50) + `<div class="row"><label>Liczba trójkątów</label>${segOpts('sTri', { 1: '1', 2: '2', 3: '3' }, s.tri)}</div>` : ''}
        <div class="row"><label>Zakręty</label>${segOpts('sTurn', { 1: 'w prawo', 0: 'w lewo' }, s.right ? 1 : 0)}</div>
        <div class="stats" id="sInfo"></div>
        <div class="btns"><button class="btn primary" id="sCreate">Utwórz trasę</button><button class="btn" id="sCancel">Anuluj podgląd</button></div>
        <div class="note">Odstęp S dobierz do szerokości pasa, który widzi kamera z danej wysokości (narzędzie Kamera pokazuje ślad kadru). Trasa działa jak każda inna: kursy, wiatr, czasy, ekran pilota.</div>`;
      const info = () => {
        const pts = renderSearchPreview();
        const len = pts.length > 1 ? GEO.lengthOf(pts) : 0;
        const tt = len / Math.max(0.1, +state.mission.speed);
        $('#sInfo', body).textContent = pts.length > 1 ? `Odcinków: ${pts.length - 1} · długość ${fmtDist(len)} · ok. ${fmtTime(tt)} przy ${state.mission.speed} m/s (bez wiatru)` : '';
      };
      const bindNum = (id, key) => { const el = $('#' + id, body); if (el) el.oninput = (e) => { s[key] = Number(e.target.value); store.set('search', s); info(); }; };
      bindNum('sAz', 'az'); bindNum('sS', 'spacing'); bindNum('sLegs', 'legs'); bindNum('sL', 'length'); bindNum('sTr', 'tracks'); bindNum('sR', 'radius');
      bindSeg(body, 'sType', (v) => { s.type = v; store.set('search', s); Side.refresh(); });
      if ($('#sTri', body)) bindSeg(body, 'sTri', (v) => { s.tri = +v; store.set('search', s); info(); });
      bindSeg(body, 'sTurn', (v) => { s.right = v === '1'; store.set('search', s); info(); });
      $('#sCreate', body).onclick = createSearchRoute;
      $('#sCancel', body).onclick = () => { s.datum = null; store.set('search', s); auxParts.search = []; updateAux(); Side.refresh(); };
      info();
    },
  },

  log: {
    title: 'Dziennik misji',
    render(body) {
      const pref = state.fmt === 'link' ? 'mgrs' : state.fmt;
      body.innerHTML = `
        <div class="note">Klawisz <b>J</b> dodaje wpis z godziną i pozycją kursora (gdy jest nad mapą), drona albo środka mapy.</div>
        <div class="btns"><button class="btn primary" id="gAdd">+ Dodaj wpis (J)</button>
          <label class="row" style="margin:0"><input type="checkbox" id="gShow" ${store.get('logShow', true) ? 'checked' : ''}> pokaż na mapie</label></div>
        <div class="log-list">${state.log.length ? [...state.log].map((e, i) => ({ e, i })).reverse().map(({ e, i }) => `
          <div class="log-item">
            <div class="log-top"><span class="log-n">${i + 1}</span><b>${logTime(e.t)}</b>
              <span class="stats">${e.pos ? esc(formatCoord(pref, e.pos[1], e.pos[0])) : '—'}</span>
              <button class="copy" data-log-del="${e.id}" title="Usuń">✕</button></div>
            <input type="text" data-log-note="${e.id}" value="${esc(e.note)}" placeholder="Notatka, np. „osoba w kadrze”, „utrata sygnału”…">
          </div>`).join('') : '<div class="note">Brak wpisów.</div>'}</div>
        <div class="btns"><button class="btn" id="gCopy">Kopiuj jako tekst</button><button class="btn" id="gCsv">Eksport CSV</button><button class="btn danger" id="gClear">Wyczyść</button></div>
        <div class="note">Dziennik zapisuje się w pliku misji i trafia na kartę odpraw.</div>`;
      $('#gAdd', body).onclick = addLogEntry;
      $('#gShow', body).onchange = (e) => { store.set('logShow', e.target.checked); renderLog(); };
      $$('[data-log-note]', body).forEach((inp) => inp.addEventListener('input', () => { state.log.find((x) => x.id === inp.dataset.logNote).note = inp.value; saveLog(); }));
      $$('[data-log-note]', body).forEach((inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); }));
      $$('[data-log-del]', body).forEach((b) => b.onclick = () => { state.log = state.log.filter((x) => x.id !== b.dataset.logDel); saveLog(); renderLog(); Side.refresh(); });
      $('#gCopy', body).onclick = () => copyText(logText() || '(pusty dziennik)', 'Skopiowano dziennik');
      $('#gCsv', body).onclick = () => downloadFile(`dziennik_${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + logCSV(), 'text/csv');
      const clr = $('#gClear', body);
      clr.onclick = () => {
        if (!clr.dataset.armed) { clr.dataset.armed = '1'; clr.textContent = 'Na pewno?'; setTimeout(() => { if (clr.isConnected) { delete clr.dataset.armed; clr.textContent = 'Wyczyść'; } }, 3000); return; }
        state.log = []; saveLog(); renderLog(); Side.refresh();
      };
    },
  },

  pilot: {
    title: 'Ekran pilota',
    render(body) {
      const routes = state.features.filter((f) => f.kind === 'route');
      const f = pilotRoute();
      const p = f ? pilotPayload() : null;
      const MSGS = [['STOP – ZAWIŚNIJ', 'danger'], ['WRACAJ', 'danger'], ['UWAGA PRZESZKODA', 'danger'], ['W GÓRĘ', 'info'], ['W DÓŁ', 'info'], ['ZWOLNIJ', 'info'], ['CEL W KADRZE', 'ok'], ['DOBRZE, TAK TRZYMAJ', 'ok']];
      body.innerHTML = `
        <div class="row"><label><input type="checkbox" id="pOn" ${state.pilot.on ? 'checked' : ''}> Udostępniaj ekran pilota</label></div>
        <div class="note">Telefon pilota połącz z tą samą siecią Wi-Fi co ${IS_ANDROID ? 'tablet (np. hotspot z tabletu' : 'komputer (np. hotspot z laptopa'} – internet nie jest potrzebny) i otwórz adres:</div>
        <div id="pUrls" class="stats">…</div>
        <div id="pQr"></div>
        <h3>Trasa</h3>
        <div class="row"><select id="pRoute" style="flex:1"><option value="">— wybierz trasę —</option>${routes.map((r) => `<option value="${r.id}"${r.id === state.pilot.routeId ? ' selected' : ''}>${esc(r.label || 'Trasa')}</option>`).join('')}</select></div>
        ${p?.leg ? `<div class="pilot-now">
            <div class="stats">Odcinek ${p.leg.i} z ${p.route.n}: WP${p.leg.from} → WP${p.leg.to}</div>
            <div class="pilot-big">${(p.wind ? hdgShown(p.leg) : (settings.azMode === 'mag' ? p.leg.mag : p.leg.az)).toFixed(0).padStart(3, '0')}°<small>${p.wind ? ' z wiatrem' : ''}${settings.azMode === 'mag' ? ' mag.' : ''}</small></div>
            <div class="stats">${fmtDist(p.leg.dist)} · ${fmtTime(p.leg.time)}${p.rel ? ` · od drona: godz. ${p.rel.clock}, ${p.rel.turn}` : ''}</div>
          </div>
          <div class="btns"><button class="btn" id="pPrev">◀ Poprzedni [</button><button class="btn primary" id="pNext">Następny ] ▶</button></div>` : '<div class="note">Wybierz trasę, którą prowadzisz pilota.</div>'}
        <h3>Komunikat dla pilota</h3>
        <div class="msg-grid">${MSGS.map(([t, l]) => `<button class="btn sm msg-${l}" data-msg="${esc(t)}" data-level="${l}">${esc(t)}</button>`).join('')}</div>
        <div class="row" style="margin-top:8px"><input type="text" id="pMsg" placeholder="Własny komunikat…" style="flex:1"><button class="btn" id="pSend">Wyślij</button></div>
        ${state.pilot.msg ? `<div class="warn">Na ekranie pilota: <b>${esc(state.pilot.msg.text)}</b> <button class="copy" id="pClrMsg">usuń</button></div>` : ''}
        <div class="note">Telefon ma przycisk „Włącz lektora” – czyta nowy kurs i komunikaty (głosy wbudowane w telefon, działa offline). Ustaw dłuższy czas wygaszania ekranu.</div>`;
      $('#pOn', body).onchange = (e) => setPilotOn(e.target.checked);
      $('#pRoute', body).onchange = (e) => { state.pilot.routeId = e.target.value || null; state.pilot.leg = 1; if (!state.pilot.on) setPilotOn(true); pilotChanged(); };
      if ($('#pPrev', body)) { $('#pPrev', body).onclick = () => pilotLeg(-1); $('#pNext', body).onclick = () => pilotLeg(1); }
      $$('[data-msg]', body).forEach((b) => b.onclick = () => pilotMessage(b.dataset.msg, b.dataset.level));
      const send = () => { const v = $('#pMsg', body).value.trim(); if (v) pilotMessage(v, 'info'); };
      $('#pSend', body).onclick = send;
      $('#pMsg', body).onkeydown = (e) => { if (e.key === 'Enter') send(); };
      $('#pClrMsg', body)?.addEventListener('click', () => pilotMessage(null));
      fetch('/api/netinfo').then((r) => r.json()).then((n) => {
        const urls = n.lan ? n.ips.map((ip) => `http://${ip}:${n.port}/pilot`) : [];
        const el = $('#pUrls'); if (!el) return;
        el.innerHTML = urls.length ? urls.map((u) => `<div class="pilot-url">${esc(u)}</div>`).join('')
          : n.lan ? 'Nie wykryto sieci – włącz hotspot lub Wi-Fi i otwórz panel ponownie.' : 'Serwer działa w trybie tylko lokalnym (--local-only) – uruchom bez tej opcji.';
        if (urls[0] && window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(urls[0]); q.make(); $('#pQr').innerHTML = `<div class="qr"><img alt="QR" src="${q.createDataURL(5, 2)}"></div>`; }
      }).catch(() => {});
    },
  },
});

async function runCamera() {
  const box = $('#camResult');
  if (box) box.innerHTML = '<div class="note">Liczę…</div>';
  const r = await renderCamera(true);
  showCamResult(r);
}
function showCamResult(r) {
  const box = $('#camResult');
  if (!box) return;
  if (!r || r.err) { box.innerHTML = `<div class="warn">${esc(r?.err || 'Błąd')}</div>`; return; }
  const P = r.mode === 'fwd' ? r.target : r.pos;
  const v = formatCoord(state.fmt, P[1], P[0]);
  const fov = camFov();
  box.innerHTML = `
    <div class="stats">${r.mode === 'fwd' ? 'Środek kadru' : 'Pozycja drona'}${r.hit ? '' : ' – <span style="color:var(--danger)">kamera patrzy ponad horyzont (punkt na granicy zasięgu)</span>'}</div>
    <div class="coord-big"><span>${esc(state.fmt === 'link' ? formatCoord('dd', P[1], P[0]) : v)}</span><button class="copy" data-copy="${esc(v)}">Kopiuj</button></div>
    <div class="stats" style="margin-top:6px">Odległość pozioma: ${fmtDist(r.dist)} · wysokość drona ${Math.round(r.alt)} m n.p.m. (H od: ${esc(r.ref.name)})${r.tgtElev != null ? ` · teren w celu ${Math.round(r.tgtElev)} m n.p.m.` : ''}<br>
    Pole widzenia: ${fov.hfov.toFixed(0)}° × ${fov.vfov.toFixed(0)}°</div>
    <div class="btns">
      <button class="btn primary" id="crIcon">Zapisz jako ikonę</button>
      ${r.mode === 'inv' ? '<button class="btn" id="crDrone">Ustaw jako pozycję drona</button>' : ''}
      <button class="btn" id="crAll">Wszystkie formaty</button>
    </div>`;
  $('#crIcon').onclick = () => {
    pushHistory();
    state.features.push({ id: uid(), kind: 'icon', coords: [...P], icon: r.mode === 'fwd' ? 'target' : 'drone', color: r.mode === 'fwd' ? '#c77dff' : '#ff8a3d', size: 'M',
      label: `${r.mode === 'fwd' ? 'Cel kamery' : 'Dron (kamera)'} ${new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` });
    commit(); toast('Zapisano ikonę');
  };
  $('#crDrone')?.addEventListener('click', () => setDrone([...r.pos], 'z kamery (cel → dron)'));
  $('#crAll').onclick = () => showCoords(P[1], P[0], false);
}

let pilotPushT = null;
function schedulePilotPush() { if (!state.pilot?.on) return; clearTimeout(pilotPushT); pilotPushT = setTimeout(pushPilot, 400); }

/* =====================================================================
   Kompas (pełna tarcza 360° / mały / ukryty) – obraca się razem z mapą
   ===================================================================== */
const Compass = (() => {
  const pane = $('#mapPane');
  const NS = 'http://www.w3.org/2000/svg';
  let mode = store.get('compassMode', 'full');
  const el = document.createElement('div');
  el.id = 'compass';
  const mini = document.createElement('div');
  mini.id = 'compassMini';
  mini.title = 'Klik: północ do góry · dwuklik: duży kompas';

  function dial() {
    const parts = [];
    for (let d = 0; d < 360; d++) {
      const big = d % 10 === 0, mid = d % 5 === 0;
      const len = big ? 15 : mid ? 10 : 5;
      parts.push(`<line class="${big ? 'tk10' : mid ? 'tk5' : 'tk1'}" x1="0" y1="-150" x2="0" y2="${-150 + len}" transform="rotate(${d})"/>`);
      if (big && d % 90 !== 0) parts.push(`<text class="deg${d % 30 === 0 ? ' d30' : ''}" transform="rotate(${d}) translate(0,-127)">${d}</text>`);
    }
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([t, d]) =>
      parts.push(`<text class="card${t === 'N' ? ' north' : ''}" transform="rotate(${d}) translate(0,-102)">${t}</text>`));
    [['NE', 45], ['SE', 135], ['SW', 225], ['NW', 315]].forEach(([t, d]) =>
      parts.push(`<text class="icard" transform="rotate(${d}) translate(0,-104)">${t}</text>`));
    parts.push('<path class="needle-n" d="M0,-80 L7,0 L-7,0Z"/><path class="needle-s" d="M0,80 L7,0 L-7,0Z"/><circle r="4" class="hub"/>');
    return parts.join('');
  }

  el.innerHTML = `
    <div class="cp-head">
      <span class="cp-title">Kompas</span>
      <span class="cp-actions">
        <button data-c="north" title="Północ do góry">N↑</button>
        <button data-c="center" title="Na środek mapy">⊕</button>
        <button data-c="mini" title="Mały kompas">–</button>
        <button data-c="hide" title="Ukryj (K)">✕</button>
      </span>
    </div>
    <svg class="cp-svg" viewBox="-178 -178 356 356">
      <circle r="158" class="cp-bg"/>
      <circle r="150" class="cp-ring"/>
      <g class="cp-rose">${dial()}<g class="cp-marks"></g></g>
      <path class="cp-lubber" d="M0,-150 L-9,-172 L9,-172Z"/>
      <line class="cp-cross" x1="-12" y1="0" x2="12" y2="0"/><line class="cp-cross" x1="0" y1="-12" x2="0" y2="12"/>
    </svg>
    <div class="cp-read"></div>`;
  mini.innerHTML = `<svg viewBox="-30 -30 60 60"><circle r="28" class="cm-bg"/><g class="cm-rose"><path class="needle-n" d="M0,-22 L6,0 L-6,0Z"/><path class="needle-s" d="M0,22 L6,0 L-6,0Z"/><text class="cm-n" y="-14">N</text></g></svg><span class="cm-read"></span>`;
  pane.appendChild(el);
  pane.appendChild(mini);

  const rose = $('.cp-rose', el), marks = $('.cp-marks', el), read = $('.cp-read', el);
  const miniRose = $('.cm-rose', mini), miniRead = $('.cm-read', mini);

  function applySize() {
    el.style.width = `${settings.compassSize}px`;
    clampPos();
  }
  function applyPos() {
    const p = store.get('compassPos', { left: 12, top: ($('#iconBar')?.offsetHeight || 44) + 18 });
    el.classList.toggle('centered', p === 'center');
    if (p === 'center') { el.style.left = ''; el.style.top = ''; } else { el.style.left = `${p.left}px`; el.style.top = `${p.top}px`; }
    clampPos();
  }
  function clampPos() {
    if (el.classList.contains('centered') || el.hidden) return;
    const pr = pane.getBoundingClientRect();
    el.style.left = `${clamp(el.offsetLeft, 0, Math.max(0, pr.width - el.offsetWidth))}px`;
    el.style.top = `${clamp(el.offsetTop, 0, Math.max(0, pr.height - el.offsetHeight))}px`;
  }

  function setMode(m) {
    mode = m;
    store.set('compassMode', m);
    el.hidden = m !== 'full';
    mini.hidden = m !== 'mini';
    $('#btnCompass')?.classList.toggle('on', m !== 'hidden');
    if (m === 'full') { applySize(); applyPos(); }
    update();
    updateMarks();
  }
  const cycle = () => setMode(mode === 'full' ? 'mini' : mode === 'mini' ? 'hidden' : 'full');

  function update() {
    const b = norm360(map.getBearing());
    rose.setAttribute('transform', `rotate(${-b})`);
    miniRose.setAttribute('transform', `rotate(${-b})`);
    const mag = norm360(b - settings.decl);
    read.innerHTML = `Góra mapy: <b>${b.toFixed(0).padStart(3, '0')}°</b> <small>mag. ${mag.toFixed(0).padStart(3, '0')}°</small>`;
    miniRead.textContent = `${b.toFixed(0).padStart(3, '0')}°`;
  }

  // znaczniki: północ magnetyczna, odcinki zaznaczonej trasy, rysowany odcinek
  function updateMarks() {
    if (mode !== 'full') return;
    const out = [`<g transform="rotate(${settings.decl})" class="mk-mag"><path d="M0,-151 L-6,-163 L6,-163Z"/><text transform="translate(0,-168)">M</text></g>`];
    const legLine = (az, label, cls) => out.push(`<g transform="rotate(${az})" class="${cls}"><line x1="0" y1="-14" x2="0" y2="-138"/><path d="M0,-150 L-6,-138 L6,-138Z"/>` +
      `<text transform="translate(0,-72) rotate(${az > 180 ? 90 : -90})">${label}</text></g>`);
    const f = featById(state.selectedId);
    if (f?.kind === 'route') {
      for (let i = 1; i < f.coords.length; i++) {
        const info = legInfo(f.coords[i - 1], f.coords[i]);
        legLine(info.az, `${i}→${i + 1} · ${info.az.toFixed(0)}°`, 'mk-leg-c');
      }
    }
    const dh = typeof droneHdgTrue === 'function' ? droneHdgTrue() : null;
    if (dh != null) out.push(`<g transform="rotate(${dh})" class="mk-drone-c"><path d="M0,-150 L-8,-134 L8,-134Z"/><text transform="translate(0,-122)">DRON</text></g>`);
    const d = state.draft;
    if (d && d.cursor && d.coords.length && d.kind !== 'freehand') {
      const info = legInfo(d.coords[d.coords.length - 1], d.cursor);
      legLine(info.az, `${info.az.toFixed(1)}°`, 'mk-draft-c');
    }
    marks.innerHTML = out.join('');
  }

  // przeciąganie za nagłówek
  $('.cp-head', el).addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const pr = pane.getBoundingClientRect(), r = el.getBoundingClientRect();
    el.classList.remove('centered');
    el.style.left = `${r.left - pr.left}px`; el.style.top = `${r.top - pr.top}px`;
    const ox = e.clientX - r.left, oy = e.clientY - r.top;
    const move = (ev) => {
      el.style.left = `${clamp(ev.clientX - pr.left - ox, 0, pr.width - r.width)}px`;
      el.style.top = `${clamp(ev.clientY - pr.top - oy, 0, pr.height - r.height)}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      store.set('compassPos', { left: el.offsetLeft, top: el.offsetTop });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  $('.cp-actions', el).addEventListener('click', (e) => {
    const a = e.target.closest('[data-c]')?.dataset.c;
    if (a === 'north') map.easeTo({ bearing: 0, duration: 500 });
    if (a === 'center') { store.set('compassPos', 'center'); applyPos(); }
    if (a === 'mini') setMode('mini');
    if (a === 'hide') setMode('hidden');
  });
  mini.addEventListener('click', () => map.easeTo({ bearing: 0, duration: 500 }));
  mini.addEventListener('dblclick', () => setMode('full'));
  new ResizeObserver(clampPos).observe(pane);
  map.on('rotate', update);

  return { setMode, cycle, update, updateMarks, applySize, get mode() { return mode; } };
})();

/* =====================================================================
   Pasek górny, skróty klawiszowe, start
   ===================================================================== */
$('#baseSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-base]'); if (b) setBase(b.dataset.base); });
$('#btn3d').addEventListener('click', () => set3D(!state.is3d));

const fmtSel = $('#fmtSelect');
fmtSel.innerHTML = FORMATS.map((f) => `<option value="${f.id}">${f.label}</option>`).join('');
fmtSel.value = state.fmt;
fmtSel.addEventListener('change', () => {
  state.fmt = fmtSel.value; store.set('fmt', state.fmt);
  if (HINTS[state.tool]) $('#drawHint').textContent = HINTS[state.tool]();
  if (Side.current) Side.refresh();
});

$('#gotoForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const r = parseCoordInput($('#gotoInput').value);
  if (!r || !Number.isFinite(r.lat) || !Number.isFinite(r.lon)) { toast('Nie rozpoznano współrzędnych'); return; }
  map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 16) });
  showCoords(r.lat, r.lon, false);
  $('#gotoInput').blur();
});

/* =====================================================================
   Radar Remote ID – odbiornik ESP32 podłączony przez USB (serwer: /api/radar)
   ===================================================================== */
const RADAR_DEFAULT = { own: {}, orn: '', feed: true, alarm: 500, sound: true, tracks: true, ops: true };
state.radar = Object.assign({}, RADAR_DEFAULT, store.get('radar', {}));
const saveRadar = () => store.set('radar', state.radar);
const normId = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const RID_TR = { wb: 'Wi-Fi beacon', nan: 'Wi-Fi NAN', ble: 'Bluetooth', lora: 'LoRa' };
const RID_ST = ['nieznany', 'na ziemi', 'w powietrzu', 'awaria', 'awaria systemu'];

const Radar = {
  status: null, contacts: [], markers: new Map(), opMarkers: new Map(), alerted: new Map(),
  timer: null, sel: null, lastDroneSave: 0, failures: 0,

  async poll() {
    clearTimeout(this.timer);
    try {
      const r = await fetch('/api/radar', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      this.failures = 0;
      this.status = d.status;
      this.contacts = (d.contacts || []).map((c) => this.decorate(c));
    } catch {
      this.failures++;
      this.status = null;
      this.contacts = [];
    }
    try { this.afterUpdate(); } catch (e) { console.error('radar', e); }
    const live = this.status?.connected || this.status?.sim;
    this.timer = setTimeout(() => this.poll(), live ? 1000 : (this.failures > 5 ? 8000 : 3000));
  },

  isOwn(c) {
    if (c.sn && state.radar.own[c.sn]) return true;
    const orn = normId(state.radar.orn).slice(0, 16), op = normId(c.op).slice(0, 16);
    return orn.length >= 12 && op.length >= 12 && (op.startsWith(orn) || orn.startsWith(op));
  },
  decorate(c) {
    c.own = this.isOwn(c);
    c.hasPos = Number.isFinite(c.lat) && Number.isFinite(c.lon);
    c.fresh = c.hasPos && (c.posAge ?? 99) < 10;
    c.name = c.own ? (state.radar.own[c.sn]?.name || 'Mój dron') : (c.desc || (c.sn ? `…${c.sn.slice(-6)}` : c.key));
    return c;
  },
  ownContact() {
    return this.contacts.filter((c) => c.own && c.hasPos).sort((a, b) => (a.posAge ?? 99) - (b.posAge ?? 99))[0] || null;
  },
  /** punkt odniesienia: pozycja pilota z Remote ID → ikona Start / WP1 → środek mapy */
  refPoint() {
    const o = this.ownContact();
    if (o && Number.isFinite(o.oplat) && Number.isFinite(o.oplon)) return { c: [o.oplon, o.oplat], name: 'pilot (Remote ID)' };
    const t = takeoffPoint();
    if (t) return t;
    const m = map.getCenter();
    return { c: [m.lng, m.lat], name: 'środek mapy' };
  },

  afterUpdate() {
    const o = this.ownContact();
    if (o && o.fresh && state.radar.feed) this.feedDrone(o);
    this.checkAlarms(o);
    this.renderMap();
    this.updateButton();
    if (Side.current === 'radar') this.updatePanel();
  },

  feedDrone(o) {
    const pos = [o.lon, o.lat];
    const d = state.drone || { hdg: null };
    state.drone = { ...d, pos, src: 'Remote ID', time: Date.now() };
    if (droneMarker) droneMarker.setLngLat(pos); else renderDrone();
    updateHud(false);
    window.Compass?.updateMarks();
    if (Date.now() - this.lastDroneSave > 5000) { saveDrone(); this.lastDroneSave = Date.now(); }
  },

  ownConfigured() { return Object.keys(state.radar.own).length > 0 || normId(state.radar.orn).length >= 12; },
  checkAlarms(own) {
    // dopóki nie wiadomo, który dron jest Twój, alarm odezwałby się na Twój własny dron
    const lim = this.ownConfigured() ? (+state.radar.alarm || 0) : 0;
    let active = false;
    if (lim > 0) {
      const ref = this.refPoint().c;
      for (const c of this.contacts) {
        c.alarm = false;
        if (c.own || !c.fresh) continue;
        const p = [c.lon, c.lat];
        const dPilot = legInfo(ref, p).dist;
        const dDrone = own?.fresh ? legInfo([own.lon, own.lat], p).dist : Infinity;
        const dmin = Math.min(dPilot, dDrone);
        if (dmin > lim) continue;
        c.alarm = true;
        active = true;
        const last = this.alerted.get(c.key) || 0;
        if (Date.now() - last < 60000) continue;
        this.alerted.set(c.key, Date.now());
        const fromDrone = dDrone <= dPilot;
        const r = fromDrone ? relInfo(p) : null;
        const where = fromDrone ? `${fmtDist(dDrone)} od Twojego drona${r?.rel != null ? `, godz. ${r.clock}` : ''}` : `${fmtDist(dPilot)} od pilota`;
        const msg = `Obcy dron ${c.name}: ${where}`;
        toast('⚠ ' + msg);
        if (state.radar.sound) this.beep();
        if (state.pilot?.on) pilotMessage(`OBCY DRON · ${where}`, 'danger');
        state.log.push({ id: uid(), t: Date.now(), pos: p, src: 'radar', note: msg + (c.op ? ` (operator ${c.op})` : '') });
        saveLog();
        renderLog();
      }
    }
    this.alarmActive = active;
  },
  beep() {
    try {
      const ctx = this.ac || (this.ac = new (window.AudioContext || window.webkitAudioContext)());
      ctx.resume?.();
      [0, 0.22].forEach((t0) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 1150; o.type = 'square';
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t0);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t0 + 0.16);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + t0); o.stop(ctx.currentTime + t0 + 0.18);
      });
    } catch { /* brak dźwięku */ }
  },

  updateButton() {
    const b = $('#btnRadar'); if (!b) return;
    const s = this.status;
    b.dataset.st = this.alarmActive ? 'alarm' : s?.sim ? 'sim' : s?.connected ? 'on' : 'off';
    const n = this.contacts.filter((c) => c.fresh).length;
    $('#radarCount').textContent = n ? String(n) : '';
  },

  /* ---------- mapa ---------- */
  renderMap() {
    const feats = [];
    const seen = new Set(), seenOp = new Set();
    for (const c of this.contacts) {
      if (!c.hasPos || (c.posAge ?? 0) > 300) continue;
      const color = c.own ? '#2ee6c8' : '#ff4d4d';
      if (state.radar.tracks && c.track?.length > 1) {
        feats.push({ type: 'Feature', properties: { color, kind: 'track', own: c.own },
          geometry: { type: 'LineString', coordinates: c.track.map((p) => [p[0], p[1]]) } });
      }
      if (c.fresh && Number.isFinite(c.trk) && (c.spd || 0) > 0.5) {
        const e = GEO.direct(c.lat, c.lon, c.trk, Math.min(c.spd * 30, 2000));
        feats.push({ type: 'Feature', properties: { color, kind: 'vec' },
          geometry: { type: 'LineString', coordinates: [[c.lon, c.lat], [e.lon, e.lat]] } });
      }
      const ownOnDrone = c.own && state.radar.feed && c.fresh;
      if (!ownOnDrone) {
        seen.add(c.key);
        let m = this.markers.get(c.key);
        if (!m) {
          const el = document.createElement('div');
          el.innerHTML = '<svg viewBox="-17 -17 34 34"><g class="rid-arrow"><path d="M0,-16 L5.5,-6.5 L-5.5,-6.5Z"/></g><circle r="6.5"/></svg><span class="lbl"></span>';
          el.addEventListener('click', (ev) => { ev.stopPropagation(); this.select(c.key); });
          m = new maplibregl.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map);
          this.markers.set(c.key, m);
        }
        const el = m.getElement();
        el.className = `mk mk-rid ${c.own ? 'own' : 'foreign'}${c.fresh ? '' : ' stale'}${c.alarm ? ' alarm' : ''}${this.sel === c.key ? ' sel' : ''}`;
        m.setLngLat([c.lon, c.lat]);
        el.querySelector('.lbl').textContent = `${c.name}${Number.isFinite(c.h) ? ` · ${Math.round(c.h)} m` : ''}${c.fresh ? '' : ` · ${fmtAge(c.posAge)}`}`;
        el.dataset.trk = Number.isFinite(c.trk) ? c.trk : '';
      }
      if (state.radar.ops && !c.own && Number.isFinite(c.oplat) && Number.isFinite(c.oplon)) {
        seenOp.add(c.key);
        let m = this.opMarkers.get(c.key);
        if (!m) {
          const el = document.createElement('div');
          el.className = 'mk mk-ridop';
          el.innerHTML = '<span>P</span>';
          el.title = 'Pilot obcego drona (pozycja z Remote ID)';
          el.addEventListener('click', (ev) => { ev.stopPropagation(); this.select(c.key); });
          m = new maplibregl.Marker({ element: el }).setLngLat([c.oplon, c.oplat]).addTo(map);
          this.opMarkers.set(c.key, m);
        }
        m.setLngLat([c.oplon, c.oplat]);
        feats.push({ type: 'Feature', properties: { color: '#ff4d4d', kind: 'op' },
          geometry: { type: 'LineString', coordinates: [[c.oplon, c.oplat], [c.lon, c.lat]] } });
      }
    }
    for (const [k, m] of this.markers) if (!seen.has(k)) { m.remove(); this.markers.delete(k); }
    for (const [k, m] of this.opMarkers) if (!seenOp.has(k)) { m.remove(); this.opMarkers.delete(k); }
    map.getSource('radar')?.setData({ type: 'FeatureCollection', features: feats });
    this.rotateArrows();
  },
  rotateArrows() {
    const b = map.getBearing();
    for (const m of this.markers.values()) {
      const el = m.getElement(), a = el.querySelector('.rid-arrow'), t = el.dataset.trk;
      a.style.display = t === '' ? 'none' : '';
      if (t !== '') a.setAttribute('transform', `rotate(${+t - b})`);
    }
  },
  select(key) {
    this.sel = key;
    const c = this.contacts.find((x) => x.key === key);
    if (c?.hasPos) map.easeTo({ center: [c.lon, c.lat], duration: 500 });
    Side.open('radar');
    this.renderMap();
  },

  /* ---------- panel ---------- */
  setOwn(key, own) {
    const c = this.contacts.find((x) => x.key === key);
    if (!c?.sn) { toast('Ten dron nie nadał jeszcze numeru seryjnego – spróbuj za chwilę'); return; }
    if (own) state.radar.own[c.sn] = { name: state.radar.own[c.sn]?.name || 'Mój dron', added: Date.now() };
    else delete state.radar.own[c.sn];
    saveRadar();
    if (!own && c.op && normId(state.radar.orn) && this.isOwn({ ...c, sn: null })) toast('Dron nadal pasuje do Twojego numeru operatora (ustawienia radaru)');
    this.contacts = this.contacts.map((x) => this.decorate(x));
    this.afterUpdate();
  },
  scopeSVG() {
    const ref = this.refPoint();
    const pts = this.contacts.filter((c) => c.hasPos && (c.posAge ?? 0) < 120).map((c) => ({ c, L: legInfo(ref.c, [c.lon, c.lat]) }));
    const far = Math.max(200, ...pts.map((p) => p.L.dist));
    const R = [250, 500, 1000, 2000, 5000, 10000, 20000].find((r) => r >= far * 1.1) || 50000;
    const S = 120, k = S / R;
    let g = '';
    for (const f of [0.25, 0.5, 0.75, 1]) g += `<circle class="ring" r="${S * f}"/>`;
    g += `<path class="ring" d="M${-S},0H${S}M0,${-S}V${S}"/>`;
    g += `<text class="rtx" x="3" y="${-S + 11}">${fmtDist(R)}</text><text class="rtx" x="3" y="${-S / 2 + 11}">${fmtDist(R / 2)}</text>`;
    g += `<text class="rn" y="${-S - 4}">N</text>`;
    for (const { c, L } of pts) {
      const x = Math.sin(L.az * D2R) * L.dist * k, y = -Math.cos(L.az * D2R) * L.dist * k;
      const cls = `${c.own ? 'own' : 'foreign'}${c.fresh ? '' : ' stale'}${c.alarm ? ' alarm' : ''}`;
      const arrow = Number.isFinite(c.trk) ? `<path class="${cls}" transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${c.trk})" d="M0,-11 L3.5,-4 L-3.5,-4Z"/>` : '';
      g += `${arrow}<circle class="dot ${cls}" data-rkey="${esc(c.key)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${this.sel === c.key ? 6 : 4.5}"/>`;
    }
    g += '<circle class="me" r="3.5"/>';
    return `<svg class="rscope" viewBox="-136 -136 272 272">${g}</svg><div class="note" style="text-align:center">Środek: ${esc(ref.name)} · północ u góry</div>`;
  },
  statusHTML() {
    const s = this.status;
    if (!s) return '<div class="rstat off">Brak połączenia z serwerem aplikacji</div>';
    const hint = !this.ownConfigured() && this.contacts.length
      ? '<div class="rstat sim"><b>Oznacz swojego drona</b> przyciskiem „To mój dron” albo wpisz numer operatora w ustawieniach poniżej. Do tego czasu alarm zbliżenia jest wyłączony.</div>' : '';

    if (s.sim) return '<div class="rstat sim"><b>Tryb demonstracyjny</b> – drony są symulowane wokół miejsca z mapy.</div>' + hint;
    if (s.connected) {
      const h = s.hb || {};
      return `<div class="rstat on"><b>Odbiornik działa</b> · ${esc(s.port || 'USB')} · firmware ${esc(s.fw || '?')}<br>
        <small>Wi-Fi kanał ${h.ch ?? '—'}${h.lock ? ' (zatrzymany na dronie)' : ''} · ramki: Wi-Fi ${h.wb ?? 0}, NAN ${h.nan ?? 0}, BLE ${h.bt ?? 0}${h.drop ? ` · zgubione ${h.drop}` : ''}</small></div>` + hint;
    }
    const how = IS_ANDROID ? 'Podłącz odbiornik kablem USB-C i zezwól aplikacji na dostęp.' : 'Podłącz odbiornik kablem USB – aplikacja wykryje go sama.';
    return `<div class="rstat off"><b>Brak odbiornika</b>${s.port ? ` · ${esc(s.port)}` : ''}${s.lastHb != null ? ` · ostatni sygnał ${fmtAge(s.lastHb)}` : ''}<br><small>${esc(s.error || how)}</small></div>` + hint;
  },
  listHTML() {
    const ref = this.refPoint().c;
    const list = [...this.contacts].sort((a, b) => (b.own - a.own) || (b.alarm - a.alarm) || ((a.age ?? 0) - (b.age ?? 0)));
    if (!list.length) return '<div class="note">Brak dronów w zasięgu. Remote ID nadają drony z oznaczeniem klasy (C0–C6) i z modułem Remote ID; drony FPV i starsze modele zwykle nie nadają.</div>';
    return list.map((c) => {
      const L = c.hasPos ? legInfo(ref, [c.lon, c.lat]) : null;
      const r = !c.own && c.hasPos ? relInfo([c.lon, c.lat]) : null;
      const vals = [];
      if (L) vals.push(`${fmtDist(L.dist)} · ${settings.azMode === 'mag' ? `${L.mag.toFixed(0)}° mag.` : `${L.az.toFixed(0)}°`} od punktu`);
      if (r?.rel != null) vals.push(`<b>godz. ${r.clock}</b> od drona, ${fmtDist(r.dist)}`);
      if (Number.isFinite(c.h)) vals.push(`wys. ${Math.round(c.h)} m${c.ht === 1 ? ' nad terenem' : ' od startu'}`);
      if (Number.isFinite(c.spd)) vals.push(`${c.spd.toFixed(1)} m/s`);
      if (Number.isFinite(c.trk)) vals.push(`kierunek ${Math.round(c.trk)}°`);
      const meta = [RID_TR[c.tr] || c.tr, Number.isFinite(c.rssi) ? `${c.rssi} dBm` : '', `${fmtAge(c.age)}`,
        c.st != null && c.st !== 2 ? RID_ST[c.st] || '' : '', c.hasPos ? '' : 'bez pozycji (brak GPS?)'].filter(Boolean).join(' · ');
      const id = [c.sn ? `SN ${esc(c.sn)}` : '', c.op ? `operator ${esc(c.op)}` : ''].filter(Boolean).join(' · ');
      return `<div class="rcard ${c.own ? 'own' : 'foreign'}${c.fresh ? '' : ' stale'}${c.alarm ? ' alarm' : ''}${this.sel === c.key ? ' sel' : ''}" data-rcard="${esc(c.key)}">
        <div class="rhead"><span class="rdotc"></span><b>${esc(c.name)}</b><span class="rtag">${c.own ? 'swój' : 'obcy'}</span>${c.alarm ? '<span class="rtag al">blisko</span>' : ''}</div>
        <div class="rvals">${vals.join(' · ') || '—'}</div>
        <div class="rmeta">${meta}${id ? `<br>${id}` : ''}</div>
        <div class="btns">
          ${c.own ? `<button class="btn sm" data-rown="0">Nie mój</button><button class="btn sm" data-rname>Nazwa</button>` : `<button class="btn sm primary" data-rown="1">To mój dron</button>`}
          ${c.hasPos ? `<button class="btn sm" data-rshow>Pokaż</button><button class="btn sm" data-copy="${esc(formatCoord(state.fmt, c.lat, c.lon))}">Kopiuj poz.</button>` : ''}
        </div></div>`;
    }).join('');
  },
  updatePanel() {
    const st = $('#rdStatus'), sc = $('#rdScope'), li = $('#rdList');
    if (!st) return;
    st.innerHTML = this.statusHTML();
    sc.innerHTML = this.scopeSVG();
    li.innerHTML = this.listHTML();
    $('#rdCount').textContent = this.contacts.length ? `(${this.contacts.length})` : '';
    $('#rdSim').textContent = this.status?.sim ? 'Wyłącz tryb demonstracyjny' : 'Tryb demonstracyjny';
  },
  async sim(on) {
    const c = map.getCenter();
    try {
      await fetch('/api/radar/sim', { method: 'POST', body: JSON.stringify({ on, lat: c.lat, lon: c.lng }) });
      toast(on ? 'Tryb demonstracyjny: drony krążą wokół środka mapy' : 'Tryb demonstracyjny wyłączony');
    } catch { toast('Serwer aplikacji nie odpowiada'); }
    this.poll();
  },
};
const fmtAge = (s) => (s == null ? '—' : s < 1.5 ? 'teraz' : s < 60 ? `${Math.round(s)} s temu` : s < 3600 ? `${Math.round(s / 60)} min temu` : `${Math.round(s / 3600)} h temu`);
map.on('rotate', () => Radar.rotateArrows());

Object.assign(PANELS, {
  radar: {
    title: 'Radar Remote ID',
    render(body) {
      const R = state.radar;
      body.innerHTML = `
        <div id="rdStatus"></div>
        <div id="rdScope"></div>
        <h3>Drony <span id="rdCount" class="muted"></span></h3>
        <div id="rdList"></div>
        <h3>Ustawienia radaru</h3>
        <div class="row"><label><input type="checkbox" id="rFeed"> Pozycja mojego drona z Remote ID (panel DRON, kamera, kierunki)</label></div>
        <div class="row"><label>Mój numer operatora</label><input type="text" id="rOrn" placeholder="POL…" spellcheck="false" style="flex:1;min-width:0"></div>
        <div class="note">Drony nadające ten numer są od razu oznaczane jako Twoje. Wystarczy pierwsze 16 znaków (bez 3 cyfr tajnych).</div>
        <div class="row"><label>Alarm, gdy obcy dron bliżej niż</label><select id="rAlarm">
          <option value="0">wyłączony</option><option value="200">200 m</option><option value="300">300 m</option><option value="500">500 m</option><option value="1000">1 km</option><option value="2000">2 km</option></select></div>
        <div class="row"><label><input type="checkbox" id="rSound"> Dźwięk alarmu</label><label><input type="checkbox" id="rTracks"> Ślady lotu</label><label><input type="checkbox" id="rOps"> Piloci obcych</label></div>
        <div class="btns"><button class="btn sm" id="rdSim">Tryb demonstracyjny</button>${IS_ANDROID ? '' : '<button class="btn sm" id="rdFlash">Wgraj firmware do odbiornika</button>'}</div>
        <div class="note">Alarm liczy odległość od Twojego drona i od punktu odniesienia (pozycja pilota z Remote ID, ikona Start albo WP1). Pojawia się na mapie, na ekranie pilota i w dzienniku. Drony bez Remote ID (FPV, starsze modele) są niewidoczne, a dron bez GPS nie nadaje pozycji.</div>`;
      const ck = (id, key) => { const el = $('#' + id, body); el.checked = !!R[key]; el.onchange = () => { R[key] = el.checked; saveRadar(); Radar.afterUpdate(); }; };
      ck('rFeed', 'feed'); ck('rSound', 'sound'); ck('rTracks', 'tracks'); ck('rOps', 'ops');
      $('#rOrn', body).value = R.orn || '';
      $('#rOrn', body).onchange = (e) => { R.orn = e.target.value.trim(); saveRadar(); Radar.contacts = Radar.contacts.map((c) => Radar.decorate(c)); Radar.afterUpdate(); };
      $('#rAlarm', body).value = String(R.alarm);
      $('#rAlarm', body).onchange = (e) => { R.alarm = +e.target.value; saveRadar(); Radar.alerted.clear(); Radar.afterUpdate(); };
      $('#rdSim', body).onclick = () => Radar.sim(!Radar.status?.sim);
      $('#rdFlash', body)?.addEventListener('click', () => window.open('/flash.html', '_blank'));
      $('#rdList', body).addEventListener('click', (e) => {
        const card = e.target.closest('[data-rcard]'); if (!card) return;
        const key = card.dataset.rcard;
        const b = e.target.closest('button');
        if (b?.dataset.rown != null) Radar.setOwn(key, b.dataset.rown === '1');
        else if (b?.hasAttribute('data-rshow')) Radar.select(key);
        else if (b?.hasAttribute('data-rname')) {
          const c = Radar.contacts.find((x) => x.key === key);
          const v = prompt('Nazwa drona', state.radar.own[c.sn]?.name || 'Mój dron');
          if (v != null && c?.sn) { state.radar.own[c.sn] = { ...(state.radar.own[c.sn] || {}), name: v.trim() || 'Mój dron' }; saveRadar(); Radar.contacts = Radar.contacts.map((x) => Radar.decorate(x)); Radar.afterUpdate(); }
        } else if (!b) { Radar.sel = key; Radar.afterUpdate(); }
      });
      $('#rdScope', body).addEventListener('click', (e) => { const d = e.target.closest('[data-rkey]'); if (d) Radar.select(d.dataset.rkey); });
      Radar.updatePanel();
    },
  },
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.ctrlKey || e.metaKey) {
    if (e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    return;
  }
  const k = e.key;
  const tool = TOOLS.find((t) => t.key.toLowerCase() === k.toLowerCase());
  if (tool) { setTool(tool.id); return; }
  switch (k.toLowerCase()) {
    case '1': setBase('orto'); break;
    case '2': setBase('sat'); break;
    case '3': setBase('topo'); break;
    case 't': set3D(!state.is3d); break;
    case 'k': Compass.cycle(); break;
    case 'g': setGrid(!state.grid); break;
    case 'h': setLabels(!state.labels); break;
    case 'j': addLogEntry(); break;
    case 'd': Side.toggle('radar'); break;
    case '[': pilotLeg(-1); break;
    case ']': pilotLeg(1); break;
    case 'w': setVideoMode(Video.mode === 'float' ? 'hidden' : 'float'); break;
    case 's': setVideoMode(Video.mode === 'split' ? 'float' : 'split'); break;
    case 'enter': if (state.draft) finishDraft(); break;
    case 'backspace':
    case 'delete':
      if (state.draft) removeLastVertex();
      else if (state.selectedId) deleteFeature(state.selectedId);
      e.preventDefault();
      break;
    case 'escape':
      if (state.tool === 'bearing' && state.shotOrigin) { state.shotOrigin = null; shotOriginMarker?.remove(); shotOriginMarker = null; Side.refresh(); }
      else if (state.draft) cancelDraft();
      else if (Side.current) Side.close();
      else if (state.selectedId) selectFeature(null);
      else setTool('select');
      break;
    default:
  }
});

map.on('load', () => {
  setBase(state.base);
  applyTheme();
  renderRings();
  renderResect();
  updateGrid();
  updateTicks();
  loadAreas();
  const c = map.getCenter();
  fetch('/api/view', { method: 'POST', body: JSON.stringify({ lat: c.lat, lon: c.lng }) }).catch(() => {});
  if (state.is3d) set3D(true, false);
  renderFeatures();
});
window.Compass = Compass;
$('#btnCompass').addEventListener('click', () => Compass.cycle());
$('#btnGrid').addEventListener('click', () => setGrid(!state.grid));
$('#btnLabels').addEventListener('click', () => setLabels(!state.labels));
$('#btnGrid').classList.toggle('on', state.grid);
$('#btnTheme').addEventListener('click', cycleTheme);
renderDrone();
updateMissionTitle();
renderLog();
setPilotOn(!!state.pilot.on);
Compass.setMode(Compass.mode);
buildToolbar();
buildIconBar();
applyVideoSide();
setTool('select');
setVideoMode(Video.mode);
applyTips();
applyTheme();
$('#stZoom').textContent = `z ${map.getZoom().toFixed(1)}`;
pollJobs();
Radar.poll();

if (IS_ANDROID) $('#stDefault').textContent = 'Przytrzymaj mapę = współrzędne punktu';

// przycisk „Wstecz” na Androidzie: zamyka to, co otwarte; false = wyjście z aplikacji
window.NavBack = () => {
  if (state.draft) { cancelDraft(); return true; }
  if (Side.current) { Side.close(); return true; }
  if (state.tool !== 'select') { setTool('select'); return true; }
  return false;
};

// udostępnione do testów w konsoli
window.DJS = { GEO, formatCoord, parseCoordInput, state, map };
