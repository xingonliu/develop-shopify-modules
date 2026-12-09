@echo off
setlocal
set "UPLOAD_RESOURCES_ROOT=%~dp0upload-resources"

if not exist "%UPLOAD_RESOURCES_ROOT%\upload.mjs" (
  >&2 echo upload-resources runtime not found at "%UPLOAD_RESOURCES_ROOT%\upload.mjs".
  exit /b 2
)

node "%UPLOAD_RESOURCES_ROOT%\upload.mjs" %*
