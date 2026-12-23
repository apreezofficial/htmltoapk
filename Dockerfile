# Android build tools exist for Linux x86_64 only.
FROM --platform=linux/amd64 docker.io/library/node:24-bookworm-slim AS node

FROM --platform=linux/amd64 docker.io/library/gradle:9.9-jdk17
# Downloading the Android SDK means agreeing to Google's licence: https://developer.android.com/studio/terms
# WARNING: BUILDING THIS FILE ACCEPTS THOSE TERMS BY DEFAULT, because hosts such as Pxxl cannot
# pass build arguments. Do not build it if you do not agree. To refuse, pass
# --build-arg ACCEPT_ANDROID_SDK_LICENSE=no. Docker Compose (deploy/) still asks you to opt in.
ARG ACCEPT_ANDROID_SDK_LICENSE=yes
ARG CMDLINE_TOOLS=commandlinetools-linux-17093898_latest.zip
ARG CMDLINE_TOOLS_SHA1=004febf4fc1c08a429c3a8bb9811ce5b48c69652
ENV ANDROID_HOME=/opt/android-sdk

USER root
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm

RUN test "$ACCEPT_ANDROID_SDK_LICENSE" = yes || { echo "Set ACCEPT_ANDROID_SDK_LICENSE=yes after reading the Android SDK terms."; exit 1; }
RUN apt-get update && apt-get install -y --no-install-recommends unzip curl libatomic1 && rm -rf /var/lib/apt/lists/* && node --version \
 && curl -fsSLo /tmp/tools.zip "https://dl.google.com/android/repository/$CMDLINE_TOOLS" \
 && echo "$CMDLINE_TOOLS_SHA1  /tmp/tools.zip" | sha1sum -c - \
 && mkdir -p "$ANDROID_HOME/cmdline-tools" && unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools" \
 && mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" && rm /tmp/tools.zip \
 && yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses > /dev/null \
 && "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-36" "build-tools;36.0.0" "platform-tools" > /dev/null \
 && chmod -R a+rX "$ANDROID_HOME"

RUN useradd --create-home --uid 10001 builder && mkdir -p /app && chown builder /app
ENV HOME=/home/builder GRADLE_USER_HOME=/home/builder/.gradle
WORKDIR /app
COPY . .
# Build once while there is network access, so later builds can run offline.
# runuser, not USER: some builders (Pxxl) reject any RUN that follows USER.
# chown -R, not COPY --chown: Pxxl ignores --chown.
# Caches are set explicitly: Pxxl points them at a root-owned folder the builder cannot read.
RUN chown -R builder /app && runuser -u builder -- sh -ec 'unset NPM_CONFIG_CACHE \
 && export HOME=/home/builder GRADLE_USER_HOME=/home/builder/.gradle npm_config_cache=/tmp/npm-cache \
 && npm ci && npm run build \
 && node packages/cli/dist/index.js build examples/vanilla --out /tmp/warmup \
 && gradle --stop && rm -rf /tmp/warmup /tmp/npm-cache /home/builder/.html2apk \
 && rm -f /home/builder/.android/debug.keystore && mkdir -p /home/builder/.android'
USER builder

ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 HERMETIC=1
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fs http://127.0.0.1:4173/ > /dev/null || exit 1
CMD ["node", "packages/web/dist/main.js"]
