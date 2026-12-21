# NavStudi0

Mapa nawigatora dla zespołu dronowego: mapy offline, współrzędne w wielu formatach, trasy z azymutami, namiar, wcięcie wstecz, kamera drona, profil terenu, widoczność, wzorce przeszukiwania, dziennik, plik misji, karta odpraw, ekran pilota na telefonie i radar Remote ID.

Są dwie wersje z tym samym wyglądem i tymi samymi narzędziami:
- **Android** (tablet, np. Galaxy Tab S8). Nie ma tylko podglądu obrazu z drona.
- **PC**: Windows (gotowy program `.exe`), macOS i Linux (przez Pythona). Ma wszystko, łącznie z podglądem obrazu z drona.

---

## Pobieranie

Gotowe pliki są w zakładce **Releases** repozytorium: **[Releases → najnowsza wersja](../../releases/latest)**.

Repozytorium jest prywatne. Pliki pobierze tylko osoba zalogowana na GitHubie, która ma dostęp do repozytorium. Żeby dać dostęp komuś z zespołu: **Settings → Collaborators → Add people**.

W sekcji **Assets** najnowszej wersji są trzy pliki:

| Plik | Dla kogo |
| --- | --- |
| `NavStudi0-Android-vX.Y.Z.apk` | tablet / telefon z Androidem 8.0 lub nowszym |
| `NavStudi0-PC-vX.Y.Z.zip` | komputer (Windows, macOS, Linux) |
| `navstudi0-rid.bin` | firmware odbiornika Remote ID (jest też w paczce PC) |

### Android – instalacja

1. Na tablecie otwórz w przeglądarce stronę **Releases** i zaloguj się na GitHub. Możesz też pobrać APK na komputerze i przenieść go na tablet przez kabel, Dysk Google albo Quick Share.
2. Pobierz plik `NavStudi0-Android-….apk` i otwórz go.
3. Android zapyta o zgodę na instalację z nieznanego źródła (przeglądarki albo menedżera plików). Zezwól i zainstaluj.
4. Przy pierwszym uruchomieniu zezwól na powiadomienia. Aplikacja trzyma w tle serwer map, a w pasku widać „NavStudi0 działa” z przyciskiem Zatrzymaj.

**Aktualizacja:** pobierz nowszy APK i zainstaluj go na starszą wersję. Dane (mapy, obiekty, ustawienia) zostają, bo każda wersja jest podpisana tym samym kluczem.

### PC – Windows

1. Pobierz `NavStudi0-PC-….zip` i rozpakuj go, np. do `Dokumenty\NavStudi0`. Nie uruchamiaj programu z wnętrza ZIP-a. Unikaj też `Program Files`, bo aplikacja zapisuje mapy obok siebie.
2. Uruchom **`NavStudi0.exe`**. Python nie jest potrzebny.
3. Windows może pokazać okno „System Windows ochronił ten komputer”, bo program nie ma płatnego podpisu. Kliknij **Więcej informacji → Uruchom mimo to**.
4. Zapora Windows zapyta o dostęp do sieci. Zezwól dla **sieci prywatnych**, jeśli chcesz używać ekranu pilota na telefonie.
5. Aplikacja otworzy się w przeglądarce pod adresem **http://localhost:8765**. Najlepiej działa w Chrome albo Edge. Czarne okno konsoli musi zostać otwarte, a jego zamknięcie wyłącza aplikację.

**Aktualizacja:** rozpakuj nową wersję i przenieś do niej ze starego folderu `cache/` (pobrane mapy), `areas.json` (obszary lotów) i `settings.json`. Albo po prostu podmień pliki w starym folderze, zostawiając te trzy.

### PC – macOS / Linux

1. Zainstaluj **Python 3** (macOS: python.org; Linux: zwykle jest już w systemie).
2. Rozpakuj `NavStudi0-PC-….zip`.
3. macOS: kliknij dwukrotnie **`start.command`**. Przy pierwszym razie może być potrzebne: prawy przycisk → Otwórz. Linux: w tym folderze uruchom `python3 server.py`.
4. Przeglądarka otworzy się sama pod adresem **http://localhost:8765**.

---

## Pierwsze uruchomienie (obie wersje)

- **Połącz się z internetem.** Ruszy pobieranie podkładu Polski i map okolicy. Postęp widać w zakładce **Offline**.
- **Obszary lotów pobierz przed wyjazdem** narzędziem **O**, z zapasem 1–2 km. W terenie aplikacja ma tylko to, co pobrała wcześniej.
- Wsp. punktu: prawy przycisk myszy (PC) albo przytrzymanie palca na mapie (tablet).
- Na tablecie rysowanie trasy, linii i obszaru kończysz paskiem **Zakończ · Cofnij punkt · Anuluj** na dole mapy. Na PC działa też Enter.
- Na tablecie pliki (misja `.navmis`, GeoJSON, dziennik CSV) zapisują się w **Pobrane/NavStudi0**. Karta odpraw otwiera systemowe drukowanie, w którym wybierzesz „Zapisz jako PDF”.

Pełna instrukcja nawigatora (zasady nawigacji, narzędzia, scenariusze): dokument „NavStudi0 – instrukcja nawigatora”.

## Napisy i profile dronów (od v0.9)

- **Napisy (klawisz H):** nazwy miejscowości, ulice i numery domów (od przybliżenia 15) na ortofotomapie i satelicie. Dane GUGiK pobierają się w tle razem z mapą, więc działają offline. Co pokazywać ustawisz w ⚙ Ustawienia → Napisy na mapie.
- **Profile dronów:** Kamera → Dron → **Profile…**. Są wbudowane profile (Air 3, Air 3S, Mavic 3T, Matrice 4T). Własny profil wpisujesz albo wklejasz jako tekst, np.:

  ```
  DJI Mini 4 Pro
  Szeroka: 82°
  Tele: 70 mm
  ```

  Wartość to kąt widzenia po przekątnej (°) albo ogniskowa ekwiwalentna (mm). Przycisk **Kopiuj** daje ten sam tekst do wysłania komuś z zespołu. Profil zapisuje się też w pliku misji. Pojedynczą wartość można wpisać bez profilu: Kamera → **Inny…**.

## Ekran pilota na telefonie

Telefon pilota i tablet albo laptop muszą być w jednej sieci Wi-Fi. Internet nie jest potrzebny. Najprościej: telefon pilota włącza hotspot, a tablet albo laptop się do niego łączy. W aplikacji: **Pilot** → wybierz trasę → na telefonie otwórz pokazany adres albo zeskanuj kod QR.

## Radar Remote ID

Odbiornik: Seeed XIAO ESP32S3 (+ Wio-SX1262) z anteną Wi-Fi.

1. **Firmware (raz, na komputerze):** uruchom wersję PC, podłącz płytkę kablem USB-C i otwórz **Radar → Wgraj firmware do odbiornika**. Wymaga Chrome albo Edge oraz internetu tylko na czas wgrywania.
2. **Laptop:** odbiornik wykrywa się sam po podłączeniu. Zielona kropka na przycisku Radar oznacza, że działa.
3. **Tablet:** po podłączeniu kablem USB-C Android zapyta „Otworzyć NavStudi0 po podłączeniu tego urządzenia?”. Zaznacz **zawsze**. Żeby jednocześnie ładować tablet, użyj huba USB-C z przelotem ładowania (PD).
4. Na liście dronów oznacz swojego: **To mój dron**. Możesz też wpisać numer operatora w ustawieniach radaru, wtedy Twoje drony oznaczą się same.

**Tryb demonstracyjny** w zakładce Radar pozwala poćwiczyć obsługę bez odbiornika.

Obudowa do druku 3D (60 × 38 × 22 mm, gniazdo SMA na antenę, gniazdo statywowe 1/4"): folder [`hardware/obudowa-odbiornika`](hardware/obudowa-odbiornika).

## Klawiatura

Z klawiaturą (PC albo Book Cover na tablecie) działają skróty: V, C, I, R, N, B, A, Q, L, P, F, O, X, J, D, G, H, K, T, 1/2/3, [ ], na PC także W / S (podgląd wideo). Pełna lista: ⚙ Ustawienia albo instrukcja.

---

## Dla twórcy

### Struktura repozytorium

| Folder | Zawartość |
| --- | --- |
| `app/` | Android (Gradle, Java, bez AndroidX). Kod webowy w `app/src/main/assets/www` to kopia plików z `desktop/` |
| `desktop/` | wersja PC: `server.py` (Python 3, bez dodatkowych pakietów), `index.html`, `app.js`, `app.css`, `pilot.html`, `flash.html` |
| `firmware/` | firmware odbiornika Remote ID (PlatformIO, XIAO ESP32S3) |
| `.github/workflows/` | `android.yml` (APK przy każdej zmianie), `firmware.yml` (firmware + paczka PC przy każdej zmianie), `release.yml` (wydanie) |

### Nowa wersja do pobrania

1. Podnieś `versionCode` i `versionName` w `app/build.gradle`.
2. Skopiuj zmienione pliki webowe z `desktop/` do `app/src/main/assets/www/`.
3. Wypchnij zmiany i znacznik wersji:
   ```
   git tag v0.9.0
   git push origin main v0.9.0
   ```
   Bez gita z wiersza poleceń: **Actions → Wydanie (Android + PC) → Run workflow** i wpisz znacznik, np. `v0.9.0`.
4. Workflow **Wydanie (Android + PC)** zbuduje APK, `NavStudi0.exe` z paczką PC i firmware, a potem utworzy wydanie w **Releases**. Trwa to ok. 10 minut.

Pliki z zakładki Actions (artefakty) służą do testów i znikają po 30–60 dniach. Wydania w Releases zostają na stałe.
