# Tools for Android

One app (`net.mauroner.tools`) for Money, Reviews, Publisher, Short links, Forms, Tools home, Reports and Status.
It is a WebView on <https://tools.mauroner.net>, so those pages change with the site and need no app update.

The app adds what a browser tab does not: sign-in handover, sharing into Publisher and Short links, long-press
shortcuts, downloads, a retry screen, an optional lock and self-update. It has no database and no push service.

## Sign-in

Google refuses to sign in inside a WebView. The app opens `/api/auth/native-app/authorize` in a Custom Tab, where
the person signs in and confirms. A one-time code returns to the app and opens a WebView session together with a
verifier only the app holds. See `services/tools/platform/auth/native-app.ts`.

## Build

Needs a JDK 17 or newer (a JRE is not enough) in `JAVA_HOME`, and the Android SDK (platform 36).

```sh
./build-release.sh   # writes dist/tools.apk and dist/tools.apk.sha256
```

The signing key stays outside the repository, in `~/.config/tools-app/` with mode 600:

```properties
# signing.properties
storeFile=/home/you/.config/tools-app/release.keystore
storePassword=…
keyAlias=tools
```

Keep a backup of both files. If the key is lost, installed apps cannot update and must be reinstalled.

## Release

1. Raise `appVersion` in `app/build.gradle.kts`.
2. Run `./build-release.sh`.
3. Publish a GitHub release tagged `android-v<appVersion>` with `tools.apk` and `tools.apk.sha256`.

The app looks for such a release when it starts.
