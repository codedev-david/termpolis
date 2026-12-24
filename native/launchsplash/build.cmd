@echo off
rem Builds launchsplash.node with the Windows SDK alone (no Node headers or libraries): see launchsplash.c.
rem Usage: build.cmd [x64|arm64]  (from any prompt; it finds Visual Studio's C++ tools itself)
setlocal
set ARCH=%1
if "%ARCH%"=="" set ARCH=x64
set VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe
for /f "usebackq delims=" %%i in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set VS=%%i
if "%VS%"=="" ( echo No Visual Studio C++ tools found & exit /b 1 )
if "%ARCH%"=="arm64" ( call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" x64_arm64 >nul ) else ( call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul )
if not exist "%~dp0out\%ARCH%" mkdir "%~dp0out\%ARCH%"
cl /nologo /O2 /W4 /WX /LD /utf-8 /DNDEBUG "%~dp0launchsplash.c" /Fo"%~dp0out\%ARCH%\\" /Fe"%~dp0out\%ARCH%\launchsplash.node" /link /NOLOGO user32.lib gdi32.lib advapi32.lib
exit /b %ERRORLEVEL%
