@echo off
setlocal
set "ROOT_DIR=%~dp0"
set "ENTRY=%ROOT_DIR%server\scripts\main.js"
if not exist "%ENTRY%" (
  echo Error: server/scripts/main.js was not found in the repository root.
  exit /b 1
)
where node.exe >nul 2>nul || (
  echo Error: install Node.js 26 with npm and ensure both are on PATH.
  exit /b 1
)
pushd "%ROOT_DIR%"
node.exe "%ROOT_DIR%scripts\initialize_workspace.cjs"
if errorlevel 1 (
  popd
  exit /b 1
)

if not defined PORT for /f %%P in ('node.exe -p "require('./server/config/main.json').port"') do set "PORT=%%P"
start "AI Paradise Server" /D "%ROOT_DIR%" node.exe "%ENTRY%"
start "" "http://localhost:%PORT%"
popd
endlocal
