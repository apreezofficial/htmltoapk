# Hosting the web converter

Nothing here has been deployed. The container setup passes the manual "Container" GitHub Actions test (one safe and one blocked build) but has not been run on a real server.

## What you need

- A Linux x86_64 server with Docker Compose. Start with 2 CPUs, 4 GB of memory for the converter and 20 GB of disk. A static host or serverless platform cannot run it.
- A domain name pointing at the server, with ports 80 and 443 open.

## Start

Read the [Android SDK terms](https://developer.android.com/studio/terms) first. Setting `ACCEPT_ANDROID_SDK_LICENSE=yes` accepts them.

```bash
DOMAIN=apk.example.com ACCEPT_ANDROID_SDK_LICENSE=yes docker compose -f deploy/compose.yaml up -d --build
```

## Pxxl (or another host that builds a Dockerfile)

The top-level `Dockerfile` **accepts the Android SDK terms by default**. This has not been tried on Pxxl yet.

| Setting | Value |
| --- | --- |
| Working directory | empty (repository root) |
| Framework | leave it to detection, so the Dockerfile is used |
| Port | fixed, `4173` |
| Variables | `ALLOWED_HOSTS` = your domain (e.g. `htmltoapk.pxxl.pro`), `TRUST_PROXY` = `1` |
| Health check | off |

Without the Compose setup you lose its blocked internet access, dropped capabilities, process limit and in-memory `/tmp`, unless your host provides them. The debug signing key changes on each redeploy, so testers must uninstall before installing a newer build.

## Protections

| Risk | What limits it |
| --- | --- |
| Hostile upload | Never executed; ZIP path, symlink, count, size and ratio limits; scanned before building |
| Hang or memory blow-up | One process group per build, 15 minute timeout, container memory, CPU and process limits |
| Network abuse from a build | Gradle runs offline; with Compose the converter also has no internet route |
| Flooding | One build at a time, 5 builds per client per hour, 20 MB uploads |
| Retained user files | Upload deleted after the build; APK after 60 minutes; no build cache; `/tmp` is in memory |

Settings: `MAX_UPLOAD_MB`, `BUILDS_PER_HOUR`, `APK_TTL_MINUTES`. Raising the upload limit also means editing `deploy/Caddyfile`.

## Limits you should know

- **Builds are not sandboxed from each other.** They run as one user in one container. A flaw in the build tools triggered by a crafted upload could affect later builds. Per-build containers or microVMs are needed for a higher-risk service.
- **APKs are debug builds**, signed with a key shared by everyone using your server. They are for testing, not for publishing. Do not treat that signature as proof of who made an app.
- **No accounts, abuse reporting or audit log.** Anyone can use the service. A scan that passes does not mean an app is safe, and you are serving files that strangers made.
- **No queue.** A second visitor is told to retry while a build runs.
- Limits are held in memory and reset on restart. Visitors sharing an IP address share a limit.
- Publish a privacy notice and an abuse contact before opening it to the public.
