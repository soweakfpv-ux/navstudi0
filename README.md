# NavStudi0 dla Androida (Galaxy Tab S8)

Ta sama aplikacja co na komputerze: mapy offline, współrzędne, trasy z azymutami, namiar, wcięcie wstecz, kamera drona, profil terenu, widoczność, wzorce przeszukiwania, dziennik, plik misji, karta odpraw i ekran pilota. Nie ma tylko podglądu obrazu z drona.

Serwer, który na komputerze działa w Pythonie, jest tu wbudowany w aplikację (Java). Mapy zapisują się w pamięci tabletu, w folderze aplikacji.

## Jak zbudować plik APK (bez instalowania Android Studio)

GitHub zbuduje aplikację za Ciebie, za darmo.

1. Na github.com utwórz nowe repozytorium, np. `navstudi0-android`. Może być **prywatne**.
2. Wrzuć do niego zawartość tego folderu, czyli to, co jest **w środku** `navstudi0-android`, a nie sam folder:
   - **z komputera przez git:** `git init`, `git add .`, `git commit -m start`, `git branch -M main`, `git remote add origin <adres repozytorium>`, `git push -u origin main`
   - **przez przeglądarkę:** „Add file → Upload files” i przeciągnij pliki. Ukryty folder `.github` czasem się nie przesyła. Wtedy kliknij „Add file → Create new file”, wpisz nazwę `.github/workflows/android.yml` i wklej zawartość tego pliku.
3. Wejdź w zakładkę **Actions**. Budowanie startuje samo po wrzuceniu plików, a ręcznie uruchomisz je przyciskiem „Run workflow” w „Zbuduj APK”. Trwa ok. 3–5 minut.
4. Po zakończeniu (zielony znaczek) otwórz to uruchomienie i na dole, w sekcji **Artifacts**, pobierz `NavStudi0-apk`. To ZIP z plikiem `NavStudi0-0.7.apk`.
5. Przenieś APK na tablet, np. przez Dysk Google, kabel albo Quick Share, i otwórz go. Android poprosi o zgodę na instalację z tego źródła. Zezwól.

Kolejne wersje instalują się jako aktualizacja i nie kasują danych, bo każda wersja jest podpisana tym samym kluczem (`app/navstudi0.keystore`).

## Pierwsze uruchomienie

- Zezwól na powiadomienia. Aplikacja trzyma w tle serwer map, a w pasku powiadomień widać „NavStudi0 działa” z przyciskiem Zatrzymaj.
- Za pierwszym razem połącz się z internetem. Ruszy pobieranie podkładu Polski i map okolicy, a postęp widać w zakładce Offline.
- **Przytrzymanie palca na mapie** pokazuje współrzędne punktu (odpowiednik prawego przycisku myszy).
- Przycisk **Wstecz** zamyka otwarty panel albo narzędzie. Gdy nic nie jest otwarte, chowa aplikację, ale jej nie zamyka.
- Pliki (misja `.navmis`, GeoJSON, dziennik CSV) zapisują się w **Pobrane/NavStudi0**.
- Karta odpraw otwiera systemowe okno drukowania. Wybierz „Zapisz jako PDF” albo drukarkę.

## Ekran pilota z tabletu

Telefon pilota i tablet muszą być w jednej sieci Wi-Fi. Internet nie jest potrzebny. Najprościej: **telefon pilota włącza hotspot, a tablet się do niego łączy**. Tablet Wi-Fi zwykle nie udostępnia hotspotu, ale tak jest równie dobrze. Następnie w aplikacji: Pilot → wybierz trasę → adres albo kod QR otwierasz na telefonie.

## Radar Remote ID (od v0.8)

Odbiornik ESP32 (firmware wgrywasz raz z laptopa – patrz `desktop/README.md`) podłącz do tabletu kablem USB-C. Android zapyta „Otworzyć NavStudi0 po podłączeniu tego urządzenia?” – zaznacz **zawsze** i zatwierdź. Od tej pory aplikacja sama łączy się z odbiornikiem; stan widać na przycisku **Radar** (zielona kropka). Żeby jednocześnie ładować tablet, użyj huba USB-C z przelotem ładowania (PD).

## Klawiatura

Z klawiaturą Book Cover działają wszystkie skróty z wersji na komputer (V, C, R, N, B, A, Q, J, D, G, K, T, 1/2/3, [ ]).

## Firmware odbiornika

Folder `firmware/` (PlatformIO, Seeed XIAO ESP32S3). Workflow **Firmware i paczka desktop** buduje go przy każdej zmianie i dokłada do paczki `NavStudi0-desktop` (plik `firmware/navstudi0-rid.bin` + strona wgrywania `flash.html`).

## Wersja na laptopa

Folder `desktop/` zawiera wersję na komputer (Windows: `start.bat`, macOS: `start.command`). Opis w `desktop/README.md`.
