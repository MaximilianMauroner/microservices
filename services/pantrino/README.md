# Pantrino

Pantrino brings Kitchen, Bodyshop, and Train to iOS and Android. A local
kitchen and workout journal work without an account. Sign in with a Tools
account to sync shared kitchens and use the private Bodyshop diary.

Local mode starts with an empty kitchen. Recipes, meal plans, shopping lists,
and manual ingredients stay on this device. It has no sync, cloud backup,
online ingredient catalogue, or product search. Uninstalling the app loses
the local data. Sign-in opens separate account kitchens. It does not upload
or merge the local kitchen. Return to the local kitchen from the sign-in screen.

## Decisions

- Local mode never uploads or merges into an account kitchen.
- Health data is read only after permission. Food export and each import
  (weight, steps, sleep) have separate switches.
- The 3D athlete uses [MakeHuman assets](https://github.com/makehumancommunity/makehuman)
  and a [Quaternius rig](https://quaternius.com/) under the
  [asset license](./exercise-viewer/LICENSE.ASSETS.md). Keep the attribution.

## Commands

Set `TOOLS_ORIGIN` for every command that reads the app config. Never set
it to production for a development build.

```sh
TOOLS_ORIGIN=http://localhost:3000 pnpm --dir services/pantrino start
```

An Android emulator reaches a local Tools server through
`adb reverse tcp:<port> tcp:<port>`.

For a local stack without Google sign-in, a development build can start
with a refresh token in `EXPO_PUBLIC_DEV_REFRESH_TOKEN`. Release builds
ignore it.

## Release

`eas build --profile production --platform ios` builds against
`https://tools.mauroner.net`. `eas submit --profile production --platform ios`
sends the build to TestFlight. Before the first release, Tools in
production must have the `kitchen_applied_actions` table and the
registered app client. The Tools pre-deploy schema push does both.
