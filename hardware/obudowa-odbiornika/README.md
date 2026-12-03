# Obudowa odbiornika Remote ID (płytka A: XIAO ESP32S3 + Wio-SX1262)

Wymiary zewnętrzne 60 × 38 × 22 mm. Druk bez podpór (np. Bambu Lab A1 mini), najlepiej PETG: 3 obrysy, 15–20% wypełnienia, warstwa 0,2 mm.

| Plik | Druk |
| --- | --- |
| `navstudi0-odbiornik-podstawa.stl` | otwartą stroną do góry |
| `navstudi0-odbiornik-pokrywa-1sma.stl` | tak jak jest: zewnętrzna strona na stole, kołnierz do góry. Jedno gniazdo SMA (antena Wi-Fi 2,4 GHz) |
| `navstudi0-odbiornik-pokrywa-2sma.stl` | jw. Dwa gniazda SMA – na później, gdy dojdzie antena 868 MHz |

Do złożenia: 4 wkręty M3×8 do plastiku (samogwintujące), przewód u.FL–SMA (gniazdo SMA przykręcone nakrętką do pokrywy), opcjonalnie nakrętka 1/4"-20 do gniazda statywowego w dnie (wciśnij od środka).

- Płytka leży w kieszeni przy ścianie z otworem USB-C; przyklej ją kawałkiem taśmy dwustronnej (piankowej) do dna kieszeni.
- Antenę LoRa z zestawu (na razie nieużywaną) przyklej do bocznej ściany w środku.
- Okienko w pokrywie nad płytką pokazuje diodę (mignięcie co sekundę = działa).
- Wymiary w `gen_case.py` (wnętrze, otwory, luz kołnierza, gniazdo statywowe). Po zmianie: `python3 gen_case.py` tworzy nowe pliki STL (tylko Python, bez programów CAD).
