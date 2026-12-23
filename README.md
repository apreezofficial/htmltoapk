# html2apk

Turn a web project into an installable Android app with one command, with a security scan that runs before every build. No Kotlin, Java or Gradle knowledge needed.

**Status: early (0.1.0).** Local builds work. The hosted "verified build" service is designed but not built, so no APK from this tool is officially verified. The name is a placeholder.

## Requirements

- Node.js 22.13+
- JDK 17 to 25 (17 recommended)
- Android SDK with `platforms;android-36` and `build-tools;36.0.0`
- Gradle 9.6+

Tested on macOS (Apple Silicon). Linux runs the unit tests in CI. Windows is untested.

## Quick start

```bash
git clone https://github.com/apreezofficial/htmltoapk
cd htmltoapk
npm ci
npm run build
node packages/cli/dist/index.js doctor
node packages/cli/dist/index.js build examples/vanilla
node packages/cli/dist/index.js run output/vanilla.apk
```

The first build downloads Android dependencies. The CLI is not published to npm; `npm link --workspace=@html2apk/cli` puts `html2apk` on your PATH.

## Web converter

```bash
npm run web
```

Open http://localhost:4173, drop in a `.zip` or `.html`, and download the APK. It runs the same scan and build as the CLI, produces debug APKs only, and listens on your own computer only. To host it for other people, use the container setup in [docs/hosting.md](docs/hosting.md), and read its limits first.

## Inputs

A single `.html` file, a folder, a `.zip`, or the build output of a Vite, React, Vue, Angular, Svelte, Astro or Next.js (`output: 'export'`) project. html2apk never runs your build scripts: build your project first.

Server code (PHP, Laravel, Node.js, Next.js SSR and API routes) cannot run inside an Android WebView. Host it, and call it from the app with `permissions.internet` enabled.

## Commands

| Command | Purpose |
| --- | --- |
| `init`, `doctor` | Create a config, check the toolchain |
| `scan <input>` | Report as `--format text\|json\|sarif\|html\|sbom` |
| `check <input>` | Would this build be allowed? |
| `build <input>` | `--release`, `--format apk\|aab`, `--out`, `--exception` |
| `permissions <input>` | Permissions a build would request |
| `inspect`, `verify <apk>` | Package, signature, permissions, checksum |
| `install`, `run <apk>` | Use a connected device or emulator |
| `history`, `logs <id>` | Local only, never transmitted |

Global flags: `--json`, `--verbose`. Exit codes: 0 ok, 1 usage error, 2 blocked by security, 3 build failed, 4 environment.

## Blocked builds

There is no skip-scan flag. If you believe a block is wrong, or need an exception, contact **https://preciousadedokun.com.ng/contact** with the project hash shown in the message. See [docs/security.md](docs/security.md).

## Documentation

- [Configuration, permissions and signing](docs/configuration.md)
- [Security scanning, exceptions and trust boundaries](docs/security.md)
- [What is implemented and what is not](docs/status.md)

## License

MIT
