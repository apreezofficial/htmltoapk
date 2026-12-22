# Security

Automated scanning cannot guarantee that an application is safe or lawful. It finds known indicators.

## How a build is decided

1. The project is copied to a private staging folder. Symlinks are rejected; `.env`, keystores and `node_modules` are left out; ZIPs have traversal, size and compression-ratio limits.
2. That snapshot is scanned: HTML, inline and external JavaScript (AST with intra-file data tracking), and `package-lock.json` if present. `--online` adds OSV.dev advisories.
3. The verdict is applied.
4. After compiling, the files inside the APK are compared by SHA-256 with the scanned files, and APK permissions with the configuration.

| Verdict | Debug build | Release build |
| --- | --- | --- |
| Passed, passed with warnings | yes | yes |
| Manual review required | yes, with a warning | blocked |
| Rejected | blocked | blocked |
| Scan incomplete | blocked | blocked |

## Exceptions

Request one at https://preciousadedokun.com.ng/contact. An exception is an Ed25519-signed statement bound to one project hash, one policy version, named rules and an expiry of at most 90 days. Changing any file or permission invalidates it. An incomplete scan cannot be excepted.

### Maintainer setup

No key is trusted until the maintainer creates one, so no exception is currently accepted.

```bash
npm run build && node scripts/maintainer.mjs keygen
```

Commit the updated `packages/core/trusted-keys.json`. The private key stays in `~/.html2apk-maintainer/`. To grant an exception after reviewing a project:

```bash
node scripts/maintainer.mjs sign --hash <projectHash> --rules JS-EVAL --days 7 --reason "Reviewed: template engine" > exception.txt
```

The developer runs `html2apk build <project> --exception exception.txt`.

## Trust boundaries

- **Local checks are not tamper-proof.** This is open source: anyone can fork it and remove the scanner or add their own key. An APK from a local or modified tool proves nothing about review. Only a future server-side verified build with signed attestations can.
- **`allowedOrigins` is self-declared.** It lets a developer's own login API pass. It never excuses cookie, token or clipboard data sent through covert channels.
- **Your build machine trusts** this tool, Gradle, the Android SDK and Google's Maven repository. Project files are packaged as data and never executed on your computer.

## Known limits

Data tracking works within one file and is defeated by indirection such as computed property names, cross-module flows or runtime-built code. CSS, TypeScript sources, images and remote content are not analysed. There is no dynamic analysis, malicious-domain list, phishing-brand detection or licence compatibility check. Scripts loaded from a server can change after the scan.

## Privacy

No telemetry. Network requests happen only for Gradle dependencies, and for OSV.dev when you pass `--online`.
