@echo off
chcp 65001 >nul
title Mi IA Local
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalalo para usar Mi IA Local.
  pause
  exit /b 1
)
if not exist "node_modules\unpdf" (
  echo Instalando el lector de PDF por unica vez...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo No se pudo instalar el lector de PDF. Revisa tu conexion a internet.
    pause
    exit /b 1
  )
)
echo Mi IA Local esta funcionando. Cierra esta ventana para apagarlo.
node server.js --open
pause
