# NavStudi0 – wersja na komputer (v0.8.1)

Mapa offline do lotów: ortofotomapa, satelita i 3D, współrzędne w różnych formatach, trasy z azymutami, rysowanie, ikony i podgląd obrazu z RC 2.

## Przejście ze starszej wersji (DJI Studio)

Skopiuj do nowego folderu `cache/` (pobrane mapy), `areas.json` (obszary lotów) i `settings.json`. Rysunki zostaną same, bo zapisują się w przeglądarce.

## Uruchomienie

Gotową paczkę pobierasz z **Releases** repozytorium (plik `NavStudi0-PC-….zip`). Szczegóły w głównym README.

- **Windows:** uruchom **NavStudi0.exe** (Python nie jest potrzebny). Bez paczki, z samego kodu: zainstaluj Python 3 (python.org, zaznacz „Add to PATH”) i kliknij **start.bat**.
- **macOS / Linux:** zainstaluj Python 3, potem **start.command** (macOS) albo `python3 server.py`.
- Przeglądarka otworzy się sama pod adresem **http://localhost:8765**. Najlepiej działa w Chrome albo Edge.

Paczka z Releases ma już biblioteki (folder `lib/`). Uruchomiona z samego kodu pobierze je przy pierwszym starcie, więc potrzebny jest wtedy internet.

## Mapy offline – pobieranie automatyczne

Po uruchomieniu serwer sam pobiera mapy w tle, do folderu `cache/`:

1. **Okolica ostatniego widoku**: ok. 5 km wokół miejsca, które ostatnio oglądałeś (~0,7 m/px). Ma najwyższy priorytet.
2. **Obszary lotów**: narzędzie **O** (albo Offline → „Zaznacz obszar”). Przeciągasz prostokąt, wybierasz szczegółowość (do ~0,1 m/px) i obszar pobiera się w pełnej jakości. Przy każdym starcie aplikacja dociąga brakujące kafelki.
3. **Podkład całej Polski**: ortofotomapa ~12 m/px, mapa topograficzna i teren 3D, ok. 1,5 GB. Pobiera się jednorazowo, przy pierwszym uruchomieniu trwa to 1–2 h.

- Postęp widać na pasku stanu i w zakładce **Offline**. Tam też wyłączysz pobieranie w tle.
- Bez internetu pobieranie samo się wstrzymuje i wraca, gdy sieć się pojawi.
- Pobrane kafelki zostają na dysku, a kolejne starty pobierają tylko brakujące.
- Obszary zapisują się w `areas.json`. Folder `cache/` możesz skopiować na inny komputer razem z aplikacją.
- **Mapa** (klawisz 3) to mapa topograficzna GUGiK (BDOT10k): budynki, drogi, lasy i linie energetyczne. Jest darmowa i pobiera się na zapas razem z ortofotomapą.
- Zdjęcia satelitarne (Esri) zapisują się tylko podczas oglądania, bo ich licencja zabrania masowego pobierania.

## Nawigacja (v0.5)

- **Namiar (N):** kliknij swoją pozycję, wpisz azymut (geograficzny albo magnetyczny) i odległość („850”, „1,2 km”). Powstaje punkt P1, P2… z linią, a jego współrzędne trafiają do schowka. Zaznacz „Więcej punktów”, żeby każdy kolejny namiar liczył się od ostatniego punktu.
- **Wcięcie wstecz (B):** pozycja drona bez GPS. Pilot ustawia obiekt na środku kadru i podaje kurs z DJI Fly, a Ty klikasz ten obiekt na mapie i wpisujesz kurs. Dwa obiekty dają pozycję, trzy dają też rozrzut. Aplikacja ostrzega przy złym kącie przecięcia.
- **Dron i kierunki względne:** panel DRON w lewym dolnym rogu mapy. Pozycję ustawiasz z wcięcia, prawym przyciskiem („Tu jest dron”) albo przeciągając znacznik. Gdy wpiszesz kurs drona, przy kursorze pojawia się podpowiedź typu „godz. 2 · w prawo 58° · 800 m”, gotowa do przekazania pilotowi.
- **Wiatr i czasy (panel Misja):** po podaniu prędkości przelotowej i wiatru (skąd wieje) każdy odcinek trasy pokazuje kurs do ustawienia z poprawką, prędkość względem ziemi i czas. Na trasach są kropki co 100 m (większe co 500 m).
- **Pierścienie odległości:** z ikony albo prawym przyciskiem „Pierścienie stąd”. Krok i liczbę zmieniasz w panelu Misja.
- **Siatka MGRS (G):** linie co 10 km, 1 km albo 100 m zależnie od przybliżenia, z opisami. Kwadrat 100 km widać na pasku stanu.
- **Plik misji (.navmis):** Misja → Zapisz misję. Plik zawiera trasy, punkty, namiary, ikony, rysunki, obszary offline, wiatr, deklinację i notatki. Wczytanie pozwala zastąpić obecne obiekty albo do nich dołączyć.
- **Karta odpraw:** Misja → Otwórz kartę odpraw. Zawiera mapę z bieżącego widoku z opisanymi punktami, tabele kursów (geograficzny, magnetyczny, z wiatrem, czasy), punkty z MGRS i namiary. Wydrukujesz ją albo zapiszesz jako PDF.
- **Tryby wyświetlania:** przycisk z półkolem w górnym pasku przełącza tryb normalny, nocny (czerwony, przyciemniony) i słoneczny (wysoki kontrast).
- **Opisy:** po najechaniu na każde narzędzie i przycisk pojawia się dymek z opisem i skrótem.
- **Ustawienia → Kursy z DJI Fly są:** geograficzne albo magnetyczne. Dotyczy kursu drona i wcięcia wstecz.

## Nawigacja – partia 2 (v0.6)

- **Kamera drona (A):** w trybie „Dron → cel” podajesz kurs, wysokość H i kąt pochylenia gimbala z DJI Fly. Na mapie pojawia się punkt na środku kadru i fioletowy ślad tego, co widzi kamera (szeroka 24 mm albo tele 70 mm, z zoomem). Promień kamery przecina się z modelem terenu, nie z płaską ziemią. W trybie „Cel → dron” klikasz cel widoczny na środku kadru, a aplikacja wyznacza pozycję drona. H liczy się od miejsca startu (ikona „Start / lądowanie”, a gdy jej nie ma, WP1 trasy), tak samo jak w DJI.
- **Profil terenu:** w panelu trasy. Pokazuje teren względem startu, planowaną wysokość z panelu Misja, najmniejszy prześwit i zalecane H. Na czerwono zaznaczone są miejsca z prześwitem poniżej 30 m.
- **Widoczność stąd:** w panelu punktu albo ikony. Na czerwono widać miejsca, gdzie dron na wysokości H zniknie z pola widzenia pilota za terenem, czyli tam, gdzie łatwo o utratę sygnału. Model nie zawiera lasów ani budynków.
- **Wzorce przeszukiwania (Q):** klikasz punkt startowy i wybierasz rozszerzający się kwadrat, pasy równoległe albo sektor (trójkąty 120°). Podgląd widać od razu, a „Utwórz trasę” daje zwykłą trasę z kursami, wiatrem i czasami.
- **Dziennik misji (J):** jeden klawisz zapisuje wpis z godziną i pozycją (kursor, dron albo środek mapy), a potem dopisujesz notatkę. Eksport do CSV i tekstu. Dziennik zapisuje się w pliku misji i trafia na kartę odpraw.
- **Ekran pilota (Pilot):** telefon pilota łączy się z tą samą siecią co laptop (najprościej hotspot z laptopa, internet nie jest potrzebny) i otwiera adres pokazany w panelu albo zeskanowany z kodu QR. Pilot widzi duży kurs (z poprawką na wiatr), odcinek, dystans, czas i komunikaty (STOP, WRACAJ…). Lektor czyta kurs po polsku. Odcinki przełączasz klawiszami [ i ].
  - Z innych urządzeń w sieci dostępny jest tylko ekran pilota, reszta aplikacji jest zablokowana.
  - Przy pierwszym uruchomieniu Windows zapyta o zgodę zapory. Zezwól dla sieci prywatnych.
  - `python server.py --local-only` wyłącza dostęp z sieci.

## Kompas

Przycisk **Kompas** albo klawisz **K** przełącza: duży kompas → mały → ukryty.

- **Duży kompas** ma pełną tarczę 360° z podziałką co 1°, opisem co 10° i kierunkami N/E/S/W. Obraca się razem z mapą, a żółty znacznik u góry pokazuje, w którą stronę świata patrzy góra mapy (geograficznie i magnetycznie).
- Fioletowe **M** wskazuje północ magnetyczną według deklinacji z Ustawień.
- Po zaznaczeniu trasy na tarczy pojawiają się kierunki wszystkich odcinków (niebieskie), a podczas rysowania także kierunek do kursora (żółty).
- Kompas przesuwasz za pasek z napisem „Kompas”. ⊕ ustawia go na środku mapy, N↑ obraca mapę północą do góry. Rozmiar zmienisz w Ustawieniach.
- **Mały kompas** jest w prawym górnym rogu: kliknięcie ustawia północ do góry, dwuklik wraca do dużego.

## Podgląd z drona

RC 2 → przejściówka USB‑C/HDMI → karta przechwytująca HDMI→USB → komputer.
Przyciski **Okno** (W) i **Pół na pół** (S) w górnym pasku. Przy pierwszym włączeniu przeglądarka zapyta o dostęp do kamery: to jest Twoja karta przechwytująca. Kadr powiększasz kółkiem myszy, a dwuklik resetuje widok.

## Skróty

| Klawisz | Działanie |
|---|---|
| V / C / I / R / L / P / F / O / X | zaznacz / współrzędne / ikona / trasa / linia / obszar / odręcznie / obszar offline / usuń |
| 1 / 2 / 3 | ortofoto / satelita / mapa |
| T | widok 3D (prawy przycisk + przeciąganie = obrót i pochylenie) |
| K | kompas: duży / mały / ukryty |
| N / B | namiar / wcięcie wstecz |
| G | siatka MGRS |
| A / Q | kamera drona / wzorzec przeszukiwania |
| J | wpis do dziennika |
| D | radar Remote ID |
| [ / ] | poprzedni / następny odcinek na ekranie pilota |
| W / S | okno wideo / pół na pół |
| prawy przycisk myszy | współrzędne punktu |
| Enter / Backspace / Esc | koniec rysowania / cofnij punkt / anuluj |
| Ctrl+Z | cofnij |

## Radar Remote ID (v0.8)

Odbiornik: Seeed XIAO ESP32S3 (+ Wio-SX1262) z anteną Wi-Fi, podłączony kablem USB. Kod firmware jest w folderze `firmware/` repozytorium, a gotowy plik w paczce **NavStudi0-desktop** z GitHub Actions (`firmware/navstudi0-rid.bin`).

1. Wgranie firmware (raz): zakładka **Radar** (D) → **Wgraj firmware do odbiornika** → Chrome/Edge → wybierz port → gotowe po ok. minucie.
2. Podłącz odbiornik – serwer wykryje go sam (Windows: COM, macOS: `/dev/cu.usbmodem…`, Linux: `/dev/ttyACM…`). Na przycisku Radar zapali się zielona kropka.
3. Gdy na liście pojawi się Twój dron: **To mój dron** (albo wpisz swój numer operatora w ustawieniach radaru – Twoje drony oznaczą się same).
4. Pozycja Twojego drona trafia do panelu DRON (kamera, kierunki zegarowe, ekran pilota). Obce drony są czerwone, z pozycją ich pilota (P).
5. Alarm zbliżenia (domyślnie 500 m od Twojego drona lub pilota): migający znacznik, dźwięk, komunikat na ekranie pilota i wpis w dzienniku. Działa dopiero po oznaczeniu własnego drona.

**Tryb demonstracyjny** (przycisk w zakładce Radar) symuluje dwa drony wokół środka mapy – do nauki obsługi bez odbiornika.

DJI Air 3 w UE nadaje Remote ID przez Wi-Fi (beacon). Drony bez Remote ID (FPV, starsze) są niewidoczne, a dron bez GPS nie nadaje pozycji. Uruchomienie bez szukania odbiornika: `python server.py --no-radar`.

## Azymuty

Trasa (R) pokazuje dla każdego odcinka azymut do następnego punktu: geograficzny i magnetyczny. Magnetyczny to geograficzny minus deklinacja. Deklinację ustawisz w Ustawieniach (domyślnie +6,8°, w Polsce od ok. +6° do +8°).

## Dane

Rysunki zapisują się w przeglądarce. **Dane → Eksportuj GeoJSON** robi kopię zapasową, którą możesz też otworzyć w QGIS albo Google Earth (po konwersji). Tam też dodasz własne ikony SVG.
