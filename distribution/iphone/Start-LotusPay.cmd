@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist ios\LotusPay.xcodeproj\project.pbxproj (
    echo Extract the whole Windows kit first. Then open Start-LotusPay.cmd in that folder.
    goto failed
)
set "EAS_NO_VCS=1"
set "EAS_BUILD_SKIP_LOCKFILE_CHECK=1"
set "EAS_PROJECT_ROOT=%CD%"
set "EXPO_NO_TELEMETRY=1"
where npx.cmd >nul 2>&1 || (
    echo Install Node.js 22 or later on Windows, then open this file again.
    goto failed
)
node.exe -e "process.exit(Number.parseInt(process.versions.node,10) >= 22 ? 0 : 1)" || (
    echo Install Node.js 22 or later on Windows, then open this file again.
    goto failed
)
set "EAS=npx.cmd --yes eas-cli@28.2.0"
call %EAS% whoami --json >nul
if errorlevel 1 (
    call %EAS% login --browser
    if errorlevel 1 goto failed
)
call %EAS% init
if errorlevel 1 goto failed
echo In the LotusPay project settings on expo.dev, disable unauthenticated access to internal builds before building.
choice /c YN /n /m "Is unauthenticated access disabled for this project? [Y/N] "
if not errorlevel 1 goto failed
if errorlevel 2 goto failed
echo 1. Apple Developer Program member - private install link
echo 2. Free Apple Account - sign the IPA with AltServer on Windows
choice /c 12 /n /m "Select your signing route: "
if errorlevel 3 goto failed
if errorlevel 2 goto personal
if not errorlevel 1 goto failed
echo For a new test phone, open the registration link on the iPhone and complete registration before starting the build.
choice /c NY /n /m "Is this iPhone already registered with your Apple team and listed in Expo? [N/Y] "
if errorlevel 3 goto failed
if errorlevel 2 goto registered
if not errorlevel 1 goto failed
call %EAS% device:create
if errorlevel 1 goto failed
:registered
echo Select your iPhone when EAS prepares the ad hoc profile. For a new device, regenerate the profile if prompted.
call %EAS% credentials:configure-build --platform ios --profile preview
if errorlevel 1 goto failed
node "%~dp0build-iphone.cjs" preview
if errorlevel 1 goto failed
goto done
:personal
node "%~dp0build-iphone.cjs" personal
if errorlevel 1 goto failed
:done
popd
pause
exit /b 0
:failed
echo The requested step did not finish. The message above identifies where it stopped.
popd
pause
exit /b 1
