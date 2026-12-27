#!/usr/bin/env bash
# Builds the signed APK and its checksum into dist/. It publishes nothing.
set -euo pipefail
cd "$(dirname "$0")"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
signing="${TOOLS_SIGNING_PROPERTIES:-$HOME/.config/tools-app/signing.properties}"
if [[ ! -f "$signing" ]]; then
  echo "No signing key at $signing. See README.md. An APK signed with another key cannot update installed apps." >&2
  exit 1
fi

./gradlew --no-daemon :app:testReleaseUnitTest :app:assembleRelease

rm -rf dist
mkdir dist
cp app/build/outputs/apk/release/app-release.apk dist/tools.apk
(cd dist && sha256sum tools.apk > tools.apk.sha256)
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs dist/tools.apk | grep 'SHA-256'
ls -l dist
