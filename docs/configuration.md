# Configuration

`html2apk.config.json` in the project folder (or `--config <file>`). Every field except `app.name` and `app.packageId` is optional. Editor autocomplete: point `$schema` at `packages/core/config.schema.json`.

```json
{
  "schemaVersion": 1,
  "app": { "name": "My App", "packageId": "com.yourdomain.myapp", "versionName": "1.0.0", "versionCode": 1, "icon": "icon.png" },
  "source": { "entry": "index.html" },
  "android": { "orientation": "auto", "fullscreen": false, "minSdk": 24 },
  "appearance": { "statusBarColor": "#ffffff", "navigationBarColor": "#ffffff" },
  "permissions": { "internet": false, "camera": false, "microphone": false, "location": false, "notifications": false, "vibration": false },
  "security": { "allowedOrigins": ["https://api.yourdomain.com"], "externalNavigation": "browser" },
  "build": { "output": "dist-android", "signing": { "keystore": "../release.jks", "alias": "upload" } }
}
```

Without `build.output`, artifacts are written to `./output` in the folder you run the command from.

## Permissions

All are off by default. Enable `internet` if the app loads anything remote. `notifications` only adds the manifest entry; there is no native bridge yet. Camera, microphone and location are requested at runtime and only for pages bundled in the app.

## Release signing

Create your own keystore once and keep it outside the project and outside Git:

```bash
keytool -genkeypair -v -keystore release.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000
```

Set `HTML2APK_KEYSTORE_PASSWORD` (and `HTML2APK_KEY_PASSWORD` if different) in your environment, then:

```bash
html2apk build ./my-project --release
```

Add `--format aab` for a Play Store bundle. Losing the keystore means you can no longer update the app.

## Offline behaviour

Bundled files are served from `https://appassets.androidplatform.net/` inside the app, so absolute paths, `localStorage` and client-side routing work without a network. Anything on a remote server still needs `internet` and a connection.
