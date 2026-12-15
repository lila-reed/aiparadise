@echo off
setlocal
set "ROOT_DIR=%~dp0"
set "NODE=node.exe"
set "BUNDLED_NODE=%ROOT_DIR%tools\node-v26.13.1-win-x64"
if exist "%BUNDLED_NODE%\node.exe" set "NODE=%BUNDLED_NODE%\node.exe"
set "ENTRY=%ROOT_DIR%server\scripts\main.js"
if not exist "%ENTRY%" (
  echo Error: server/scripts/main.js was not found in the repository root.
  exit /b 1
)
where node.exe >nul 2>nul || if not exist "%NODE%" (
  echo Error: install Node.js 26 with npm, or provide the bundled Windows Node.js runtime.
  exit /b 1
)
pushd "%ROOT_DIR%"
"%NODE%" "%ROOT_DIR%scripts\initialize_workspace.cjs"
if errorlevel 1 (
  popd
  exit /b 1
)
set "PATH=%BUNDLED_NODE%;%PATH%"
if not defined PORT for /f %%P in ('node.exe -p "require('./server/config/main.json').port"') do set "PORT=%%P"
start "AI Paradise Server" /D "%ROOT_DIR%" "%NODE%" "%ENTRY%"
start "" "http://localhost:%PORT%"
popd
endlocal
