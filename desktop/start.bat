@echo off
cd /d "%~dp0"
where /q py
if %errorlevel%==0 (py -3 server.py) else (python server.py)
echo.
echo Serwer zatrzymany. Jesli pojawil sie blad "python nie jest rozpoznawany", zainstaluj Python 3 z python.org (zaznacz "Add to PATH").
pause
