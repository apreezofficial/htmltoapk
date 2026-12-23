# Implementation status (0.1.0)

Verified on macOS arm64 with JDK 17, Gradle 9.9.4, AGP 9.5.3 and an API 36 emulator:
debug APK (install, launch, JavaScript, localStorage, navigation, back, persistence), signed release APK (install, launch) and signed AAB (built and asset-checked, not installed).

## Implemented
- [x] CLI: init, doctor, scan, check, build, permissions, inspect, verify, install, run, history, logs
- [x] Folder, single HTML, ZIP and framework build-output input
- [x] Versioned config with JSON Schema validation
- [x] Kotlin WebView runtime with local asset serving
- [x] Debug APK, release APK, AAB, user-owned signing keys
- [x] Permission configuration; post-build permission and asset check (APK; assets only for AAB)
- [x] Scanner: HTML, JavaScript AST, npm lockfile, optional OSV; text, JSON, SARIF, HTML, SBOM
- [x] Maintainer-signed exceptions
- [x] Local build history
- [x] Local web converter: upload, scan, build and download a debug APK

## Partial
- [ ] Hosting: isolated build process, rate limits, expiry and offline builds are tested; the container setup in `deploy/` passes a smoke test in GitHub Actions but has not run on a real server
- [ ] Framework adapters: detection and output discovery only, covered by a unit test for Vite. No real React, Next.js, Vue, Angular, Svelte or Astro example has been built
- [ ] Runtime: file uploads, camera, microphone and location prompts, service workers, external links, fullscreen and orientation are written but not tested on a device
- [ ] Icons: a custom PNG is supported but untested; no splash screen image
- [ ] Interactive configuration: `init` asks for name and package id only

## Not started
- [ ] Website URL mode (`--url`), deep links, downloads, offline and loading screens
- [ ] `preview`, `clean`, `config`, `update` commands
- [ ] Public web converter: nothing deployed; needs per-build sandboxing, accounts, abuse reporting, audit logs and a queue
- [ ] Official verification service, build workers, attestations, abuse prevention, audit logs
- [ ] Native JavaScript bridge and SDK
- [ ] Dynamic analysis, malicious-domain list, licence compatibility, APK manifest scanning beyond permissions and debuggability
- [ ] Plugin system, visual studio, GitHub Action, published npm package
- [ ] Android instrumentation tests, benchmarks, Windows testing
