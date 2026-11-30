// NavStudi0 – dekoder Remote ID (ASTM F3411 / ASD-STAN EN 4709-002).
// Czysty C/C++ bez zależności od Arduino, żeby dało się go testować na komputerze.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <math.h>

#define ODID_MSG_SIZE 25

enum OdidTransport { TR_WIFI_BEACON = 1, TR_WIFI_NAN = 2, TR_BLE = 3 };

struct OdidDrone {
  uint8_t mac[6];
  uint8_t transport;
  int8_t rssi;
  uint8_t channel;
  uint32_t lastMs;      // ostatni odebrany pakiet
  uint32_t lastOutMs;   // ostatnio wysłany JSON
  uint32_t frames;
  bool used;

  bool hasBasic, hasLoc, hasSys, hasOp, hasSelf, dirty, locDirty;
  uint8_t idType, uaType;
  char uasId[21];
  char opId[21];
  char selfId[24];

  uint8_t status, heightType;
  double lat, lon;
  float altBaro, altGeo, height;  // NAN = brak
  float speed, vspeed, track;      // NAN = brak
  uint8_t hAcc, vAcc;

  double opLat, opLon;
  float opAlt;
  uint8_t uaCategory, uaClass, classType;
};

static inline int32_t odid_i32(const uint8_t *p) {
  return (int32_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24));
}
static inline uint16_t odid_u16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }

static inline float odid_alt(const uint8_t *p) {
  uint16_t v = odid_u16(p);
  if (v == 0) return NAN;  // -1000 m = brak danych
  return v * 0.5f - 1000.0f;
}

static inline void odid_str(char *dst, const uint8_t *src, size_t n) {
  size_t k = 0;
  for (size_t i = 0; i < n; i++) {
    uint8_t c = src[i];
    if (c == 0) break;
    dst[k++] = (c >= 32 && c < 127 && c != '"' && c != '\\') ? (char)c : '?';
  }
  while (k > 0 && dst[k - 1] == ' ') k--;
  dst[k] = 0;
}

// Jedna wiadomość 25 B. Zwraca typ wiadomości albo -1.
static inline int odid_apply_message(OdidDrone *d, const uint8_t *m) {
  int type = m[0] >> 4;
  switch (type) {
    case 0x0: {  // Basic ID
      uint8_t idt = m[1] >> 4;
      if (idt == 0) return type;  // brak identyfikatora
      char id[21];
      odid_str(id, m + 2, 20);
      if (!id[0]) return type;
      // UE wymaga numeru seryjnego (typ 1); jeśli dron nadaje kilka Basic ID, numer seryjny ma pierwszeństwo
      if (d->hasBasic && d->idType == 1 && idt != 1) return type;
      if (!d->hasBasic || strcmp(id, d->uasId) || d->idType != idt) d->dirty = true;
      d->idType = idt;
      d->uaType = m[1] & 0x0F;
      strcpy(d->uasId, id);
      d->hasBasic = true;
      return type;
    }
    case 0x1: {  // Location / Vector
      uint8_t st = m[1] >> 4;
      uint8_t ht = (m[1] >> 2) & 1;
      uint8_t ew = (m[1] >> 1) & 1;
      uint8_t mult = m[1] & 1;
      int32_t la = odid_i32(m + 5), lo = odid_i32(m + 9);
      if (la == 0 && lo == 0) {  // brak pozycji (np. dron bez GPS)
        d->status = st;
        return type;
      }
      d->status = st;
      d->heightType = ht;
      d->lat = la * 1e-7;
      d->lon = lo * 1e-7;
      unsigned dir = m[2] + (ew ? 180u : 0u);
      d->track = dir <= 360 ? (float)(dir % 360) : NAN;
      if (m[3] == 255) d->speed = NAN;
      else d->speed = mult ? m[3] * 0.75f + 255 * 0.25f : m[3] * 0.25f;
      int8_t vs = (int8_t)m[4];
      d->vspeed = (vs == 63) ? NAN : vs * 0.5f;
      d->altBaro = odid_alt(m + 13);
      d->altGeo = odid_alt(m + 15);
      d->height = odid_alt(m + 17);
      d->vAcc = m[19] >> 4;
      d->hAcc = m[19] & 0x0F;
      d->hasLoc = true;
      d->locDirty = true;
      return type;
    }
    case 0x3: {  // Self-ID
      char s[24];
      odid_str(s, m + 2, 23);
      if (strcmp(s, d->selfId)) d->dirty = true;
      strcpy(d->selfId, s);
      d->hasSelf = s[0] != 0;
      return type;
    }
    case 0x4: {  // System (pozycja operatora)
      int32_t la = odid_i32(m + 2), lo = odid_i32(m + 6);
      d->classType = (m[1] >> 2) & 0x07;
      d->uaCategory = m[17] >> 4;
      d->uaClass = m[17] & 0x0F;
      if (la != 0 || lo != 0) {
        d->opLat = la * 1e-7;
        d->opLon = lo * 1e-7;
        d->opAlt = odid_alt(m + 18);
        d->hasSys = true;
        d->dirty = true;
      }
      return type;
    }
    case 0x5: {  // Operator ID
      char s[21];
      odid_str(s, m + 2, 20);
      if (s[0]) {
        if (strcmp(s, d->opId)) d->dirty = true;
        strcpy(d->opId, s);
        d->hasOp = true;
      }
      return type;
    }
    default:
      return (type <= 0xF) ? type : -1;  // Auth (0x2) pomijamy
  }
}

// Pojedyncza wiadomość albo paczka (Message Pack, typ 0xF). Zwraca liczbę wiadomości.
static inline int odid_apply(OdidDrone *d, const uint8_t *p, size_t len) {
  if (len < ODID_MSG_SIZE) return 0;
  if ((p[0] >> 4) != 0xF) {
    odid_apply_message(d, p);
    return 1;
  }
  if (len < 3) return 0;
  uint8_t size = p[1], n = p[2];
  if (size != ODID_MSG_SIZE || n == 0 || n > 9) return 0;
  if (3 + (size_t)n * ODID_MSG_SIZE > len) n = (uint8_t)((len - 3) / ODID_MSG_SIZE);
  for (int i = 0; i < n; i++) odid_apply_message(d, p + 3 + i * ODID_MSG_SIZE);
  return n;
}

// Ramka 802.11 beacon (bez FCS). Szuka elementu producenta FA:0B:BC typ 0x0D.
static inline bool odid_find_beacon(const uint8_t *f, size_t len, const uint8_t **pack, size_t *packLen) {
  if (len < 36 || f[0] != 0x80) return false;
  size_t i = 36;
  while (i + 2 <= len) {
    uint8_t id = f[i], l = f[i + 1];
    if (i + 2 + l > len) break;
    const uint8_t *ie = f + i + 2;
    if (id == 221 && l >= 6 && ie[0] == 0xFA && ie[1] == 0x0B && ie[2] == 0xBC && ie[3] == 0x0D) {
      *pack = ie + 5;  // po liczniku wiadomości
      *packLen = l - 5;
      return true;
    }
    i += 2 + l;
  }
  return false;
}

// Ramka akcji NAN (Wi-Fi Aware). Szuka atrybutu usługi z identyfikatorem Remote ID.
static inline bool odid_find_nan(const uint8_t *f, size_t len, const uint8_t **pack, size_t *packLen) {
  static const uint8_t sid[6] = {0x88, 0x69, 0x19, 0x9D, 0x92, 0x09};  // SHA-256("org.opendroneid.remoteid")[0..5]
  if (len < 40 || f[0] != 0xD0) return false;
  const uint8_t *b = f + 24;
  if (b[0] != 0x04 || b[1] != 0x09 || b[2] != 0x50 || b[3] != 0x6F || b[4] != 0x9A || b[5] != 0x13) return false;
  for (size_t i = 30; i + 6 + 5 <= len; i++) {
    if (memcmp(f + i, sid, 6) == 0) {
      const uint8_t *p = f + i + 6;  // instance id, requestor id, service control, długość info
      uint8_t infoLen = p[3];
      if (infoLen < 1 + ODID_MSG_SIZE || (size_t)(p + 4 - f) + infoLen > len) return false;
      *pack = p + 5;  // po liczniku wiadomości
      *packLen = infoLen - 1;
      return true;
    }
  }
  return false;
}

// Dane usługi BLE dla UUID 0xFFFA (już bez UUID): [0x0D][licznik][wiadomość lub paczka]
static inline bool odid_find_ble(const uint8_t *sd, size_t len, const uint8_t **pack, size_t *packLen) {
  if (len < 2 + ODID_MSG_SIZE || sd[0] != 0x0D) return false;
  *pack = sd + 2;
  *packLen = len - 2;
  return true;
}

static inline int odid_fmt_num(char *o, size_t n, const char *key, float v, int dec) {
  if (isnan(v)) return 0;
  return snprintf(o, n, ",\"%s\":%.*f", key, dec, (double)v);
}

// Linia JSON dla aplikacji. Zwraca długość.
static inline int odid_json(const OdidDrone *d, char *o, size_t n) {
  static const char *TR[] = {"?", "wb", "nan", "ble"};
  char mac[18];
  snprintf(mac, sizeof mac, "%02x:%02x:%02x:%02x:%02x:%02x", d->mac[0], d->mac[1], d->mac[2], d->mac[3], d->mac[4], d->mac[5]);
  int k = snprintf(o, n, "{\"src\":\"rid\",\"mac\":\"%s\",\"tr\":\"%s\",\"rssi\":%d,\"ch\":%u,\"fr\":%lu",
                   mac, TR[d->transport <= 3 ? d->transport : 0], d->rssi, d->channel, (unsigned long)d->frames);
  if (d->hasBasic && k < (int)n) k += snprintf(o + k, n - k, ",\"sn\":\"%s\",\"idt\":%u,\"uat\":%u", d->uasId, d->idType, d->uaType);
  if (d->hasOp && k < (int)n) k += snprintf(o + k, n - k, ",\"op\":\"%s\"", d->opId);
  if (d->hasSelf && k < (int)n) k += snprintf(o + k, n - k, ",\"desc\":\"%s\"", d->selfId);
  if (d->hasLoc && k < (int)n) {
    k += snprintf(o + k, n - k, ",\"lat\":%.7f,\"lon\":%.7f,\"st\":%u,\"ht\":%u,\"hacc\":%u", d->lat, d->lon, d->status, d->heightType, d->hAcc);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "alt", d->altGeo, 1);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "baro", d->altBaro, 1);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "h", d->height, 1);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "spd", d->speed, 2);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "vs", d->vspeed, 1);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "trk", d->track, 0);
  } else if (k < (int)n) {
    k += snprintf(o + k, n - k, ",\"st\":%u", d->status);
  }
  if (d->hasSys && k < (int)n) {
    k += snprintf(o + k, n - k, ",\"oplat\":%.7f,\"oplon\":%.7f", d->opLat, d->opLon);
    if (k < (int)n) k += odid_fmt_num(o + k, n - k, "opalt", d->opAlt, 1);
    if (d->uaCategory && k < (int)n) k += snprintf(o + k, n - k, ",\"cat\":%u,\"cls\":%u", d->uaCategory, d->uaClass);
  }
  if (k < (int)n) k += snprintf(o + k, n - k, "}");
  return k < (int)n ? k : (int)n - 1;
}
