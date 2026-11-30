// NavStudi0 – odbiornik Remote ID na Seeed XIAO ESP32S3 (+ Wio-SX1262, na razie nieużywany).
//
// Słucha Remote ID dronów:
//   * Wi-Fi beacon (tak nadaje m.in. DJI w UE) – skanowanie kanałów 1–13 z zatrzymaniem
//     na kanałach, na których coś słychać,
//   * Wi-Fi NAN (Wi-Fi Aware, kanał 6),
//   * Bluetooth LE (reklamy z UUID 0xFFFA, pasywnie – odbiornik nic nie nadaje).
// Wynik wysyła przez USB jako linie JSON (115200, ale przy USB CDC prędkość nie ma znaczenia):
//   {"src":"rid", ...}  – stan drona po każdej nowej pozycji (najwyżej 2× na sekundę na drona)
//   {"src":"hb", ...}   – co sekundę: odbiornik żyje, wersja, kanał, liczniki
// Polecenia (linia tekstu przez USB): "ble 0" / "ble 1", "ch auto" / "ch 6", "info".
#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <NimBLEDevice.h>
#include "odid.h"

#define FW_VERSION "0.1"
#define LED_PIN 21  // żółta dioda XIAO, aktywna stanem niskim
#define MAX_DRONES 24
#define OUT_INTERVAL_MS 500
#define DRONE_TIMEOUT_MS 120000

struct RawPack {
  uint8_t mac[6];
  uint8_t transport;
  int8_t rssi;
  uint8_t channel;
  uint8_t len;
  uint8_t data[252];
};

static QueueHandle_t rxQueue;
static OdidDrone drones[MAX_DRONES];
static volatile uint32_t cntWifi = 0, cntNan = 0, cntBle = 0, cntDrop = 0;
static uint8_t curChannel = 6;
static int fixedChannel = 0;  // 0 = automatycznie
static uint32_t chanSeen[14];  // ostatni RID na kanale (ms)
static bool bleOn = true;
static uint32_t ledOffAt = 0;
static char line[640];

// ---------------------------------------------------------------- odbiór (wątki radia)

static void pushPack(const uint8_t *mac, uint8_t tr, int8_t rssi, uint8_t ch, const uint8_t *p, size_t n) {
  RawPack r;
  memcpy(r.mac, mac, 6);
  r.transport = tr;
  r.rssi = rssi;
  r.channel = ch;
  if (n > sizeof(r.data)) n = sizeof(r.data);
  r.len = (uint8_t)n;
  memcpy(r.data, p, n);
  if (xQueueSend(rxQueue, &r, 0) != pdTRUE) cntDrop++;
}

static void wifiSniffer(void *buf, wifi_promiscuous_pkt_type_t type) {
  if (type != WIFI_PKT_MGMT) return;
  const wifi_promiscuous_pkt_t *pkt = (const wifi_promiscuous_pkt_t *)buf;
  int len = pkt->rx_ctrl.sig_len - 4;  // bez FCS
  if (len < 36) return;
  const uint8_t *f = pkt->payload;
  const uint8_t *pack;
  size_t packLen;
  uint8_t tr;
  if (f[0] == 0x80 && odid_find_beacon(f, len, &pack, &packLen)) { tr = TR_WIFI_BEACON; cntWifi++; }
  else if (f[0] == 0xD0 && odid_find_nan(f, len, &pack, &packLen)) { tr = TR_WIFI_NAN; cntNan++; }
  else return;
  uint8_t ch = pkt->rx_ctrl.channel;
  if (ch >= 1 && ch <= 13) chanSeen[ch] = millis();
  pushPack(f + 10, tr, pkt->rx_ctrl.rssi, ch, pack, packLen);
}

class BleCb : public NimBLEAdvertisedDeviceCallbacks {
  void onResult(NimBLEAdvertisedDevice *dev) override {
    static const NimBLEUUID RID_UUID((uint16_t)0xFFFA);
    if (!dev->haveServiceData()) return;
    std::string sd = dev->getServiceData(RID_UUID);
    if (sd.empty()) return;
    const uint8_t *pack;
    size_t packLen;
    if (!odid_find_ble((const uint8_t *)sd.data(), sd.size(), &pack, &packLen)) return;
    cntBle++;
    const uint8_t *a = dev->getAddress().getNative();  // kolejność odwrócona
    uint8_t mac[6] = {a[5], a[4], a[3], a[2], a[1], a[0]};
    pushPack(mac, TR_BLE, (int8_t)dev->getRSSI(), 0, pack, packLen);
  }
};
static BleCb bleCb;

// ---------------------------------------------------------------- tablica dronów

static OdidDrone *findDrone(const uint8_t *mac, uint32_t now) {
  OdidDrone *freeSlot = nullptr, *oldest = nullptr;
  for (auto &d : drones) {
    if (d.used && memcmp(d.mac, mac, 6) == 0) return &d;
    if (d.used && now - d.lastMs > DRONE_TIMEOUT_MS) d.used = false;
    if (!d.used && !freeSlot) freeSlot = &d;
    if (d.used && (!oldest || d.lastMs < oldest->lastMs)) oldest = &d;
  }
  OdidDrone *d = freeSlot ? freeSlot : oldest;
  memset(d, 0, sizeof(*d));
  d->used = true;
  memcpy(d->mac, mac, 6);
  d->altBaro = d->altGeo = d->height = d->speed = d->vspeed = d->track = d->opAlt = NAN;
  return d;
}

static void handlePack(const RawPack &r) {
  uint32_t now = millis();
  OdidDrone *d = findDrone(r.mac, now);
  if (!odid_apply(d, r.data, r.len)) return;
  d->transport = r.transport;
  d->rssi = r.rssi;
  if (r.channel) d->channel = r.channel;
  d->lastMs = now;
  d->frames++;
  digitalWrite(LED_PIN, LOW);
  ledOffAt = now + 30;
  bool due = now - d->lastOutMs >= OUT_INTERVAL_MS;
  if ((d->locDirty && due) || (d->dirty && now - d->lastOutMs >= 200)) {
    odid_json(d, line, sizeof line);
    Serial.println(line);
    d->lastOutMs = now;
    d->dirty = d->locDirty = false;
  }
}

// ---------------------------------------------------------------- kanały Wi-Fi

static void setChannel(uint8_t ch) {
  if (ch == curChannel) return;
  curChannel = ch;
  esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
}

// Co 110 ms: kanały, na których w ciągu 6 s był Remote ID, dostają 4 z 5 przydziałów,
// reszta kanałów jest skanowana po kolei, żeby wyłapać nowe drony.
static void hopChannel() {
  static uint8_t sweep = 0, hotIdx = 0, tick = 0;
  if (fixedChannel) { setChannel(fixedChannel); return; }
  uint32_t now = millis();
  uint8_t hot[13], nh = 0;
  for (uint8_t c = 1; c <= 13; c++)
    if (chanSeen[c] && now - chanSeen[c] < 6000) hot[nh++] = c;
  tick++;
  if (nh && (tick % 5) != 0) {
    hotIdx = (hotIdx + 1) % nh;
    setChannel(hot[hotIdx]);
  } else {
    sweep = sweep % 13 + 1;
    setChannel(sweep);
  }
}

static bool anyHot() {
  uint32_t now = millis();
  for (uint8_t c = 1; c <= 13; c++)
    if (chanSeen[c] && now - chanSeen[c] < 6000) return true;
  return false;
}

// ---------------------------------------------------------------- BLE

static void bleStart() {
  NimBLEScan *s = NimBLEDevice::getScan();
  s->setAdvertisedDeviceCallbacks(&bleCb, true);  // także powtórzenia
  s->setActiveScan(false);                        // pasywnie: nic nie nadajemy
  s->setInterval(160);                            // 100 ms
  s->setWindow(48);                               // 30 ms – reszta czasu dla Wi-Fi
  s->setDuplicateFilter(false);
  s->setMaxResults(0);
  s->start(0, nullptr, false);
}

static void bleStop() { NimBLEDevice::getScan()->stop(); }

// ---------------------------------------------------------------- polecenia przez USB

static void handleCommand(String c) {
  c.trim();
  if (c == "ble 0") { bleOn = false; bleStop(); }
  else if (c == "ble 1") { bleOn = true; bleStart(); }
  else if (c == "ch auto") fixedChannel = 0;
  else if (c.startsWith("ch ")) { int ch = c.substring(3).toInt(); if (ch >= 1 && ch <= 13) fixedChannel = ch; }
  Serial.printf("{\"src\":\"info\",\"fw\":\"%s\",\"ble\":%d,\"fix\":%d}\n", FW_VERSION, bleOn ? 1 : 0, fixedChannel);
}

// ---------------------------------------------------------------- start i pętla

void setup() {
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, HIGH);
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // bez podłączonej aplikacji nie blokujemy pętli

  rxQueue = xQueueCreate(48, sizeof(RawPack));

  NimBLEDevice::init("");
  bleStart();

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT};
  esp_wifi_set_promiscuous_filter(&flt);
  esp_wifi_set_promiscuous_rx_cb(&wifiSniffer);
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(curChannel, WIFI_SECOND_CHAN_NONE);

  Serial.printf("{\"src\":\"info\",\"fw\":\"%s\",\"board\":\"xiao-s3\"}\n", FW_VERSION);
}

void loop() {
  static uint32_t lastHop = 0, lastHb = 0;
  static String cmd;
  RawPack r;
  while (xQueueReceive(rxQueue, &r, 0) == pdTRUE) handlePack(r);

  uint32_t now = millis();
  if (now - lastHop >= 110) { lastHop = now; hopChannel(); }
  if (ledOffAt && (int32_t)(now - ledOffAt) >= 0) { digitalWrite(LED_PIN, HIGH); ledOffAt = 0; }

  if (now - lastHb >= 1000) {
    lastHb = now;
    int active = 0;
    for (auto &d : drones) if (d.used && now - d.lastMs < 10000) active++;
    Serial.printf("{\"src\":\"hb\",\"fw\":\"%s\",\"up\":%lu,\"ch\":%u,\"lock\":%d,\"ble\":%d,\"n\":%d,\"wb\":%lu,\"nan\":%lu,\"bt\":%lu,\"drop\":%lu}\n",
                  FW_VERSION, (unsigned long)(now / 1000), curChannel, anyHot() ? 1 : 0, bleOn ? 1 : 0, active,
                  (unsigned long)cntWifi, (unsigned long)cntNan, (unsigned long)cntBle, (unsigned long)cntDrop);
    if (!active) { digitalWrite(LED_PIN, LOW); ledOffAt = now + 5; }  // krótkie mignięcie: działa
  }

  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n' || c == '\r') { if (cmd.length()) handleCommand(cmd); cmd = ""; }
    else if (cmd.length() < 32) cmd += c;
  }
  delay(2);
}
