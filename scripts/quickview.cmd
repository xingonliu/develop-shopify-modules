@echo off
setlocal
if defined QUICKVIEW_HOME (
  set "QUICKVIEW_ROOT=%QUICKVIEW_HOME%"
) else (
  set "QUICKVIEW_ROOT=%~dp0quickview-runtime"
)

if not exist "%QUICKVIEW_ROOT%\quickview.mjs" (
  >&2 echo QuickView runtime not found at "%QUICKVIEW_ROOT%". Set QUICKVIEW_HOME to its directory.
  exit /b 2
)

node "%QUICKVIEW_ROOT%\quickview.mjs" %*
