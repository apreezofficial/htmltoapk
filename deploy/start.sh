#!/bin/sh
# Container entry point. Some hosts (Pxxl) do not carry the image's ENV into the running
# container, so the toolchain locations are set here too. Values already set win.
export HOME=/home/builder GRADLE_USER_HOME=/home/builder/.gradle
export ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
export JAVA_HOME="${JAVA_HOME:-/opt/java/openjdk}"
export HERMETIC="${HERMETIC:-1}"
# apksigner is a shell script that runs "java" from PATH.
export PATH="$JAVA_HOME/bin:$PATH"
# Logs what the server can see, so a missing tool shows up in the host's runtime log.
echo "Running as $(id)"
node packages/cli/dist/index.js doctor || true
exec node packages/web/dist/main.js
