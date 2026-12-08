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

- Kitchen, Bodyshop, and Train share one design. Read
  [Pantrino design](../../docs/tools-platform/pantrino-design.md) before you
  add a color, a control, or a page state.
- Local mode never uploads or merges into an account kitchen.
- Health data is read only after permission. Food export and each import
  (weight, steps, sleep) have separate switches.
- The 3D athlete uses [MakeHuman assets](https://github.com/makehumancommunity/makehuman)
  and a [Quaternius rig](https://quaternius.com/) under the
  [asset license](./exercise-viewer/LICENSE.ASSETS.md). Keep the attribution.
  Rebuild `athlete.glb.gz` only with
  [optimize-athlete.mjs](./exercise-viewer/optimize-athlete.mjs). The foot
  exercises address body vertices by number, so the script keeps every vertex
  in its original position and order. Its tools are not app dependencies:

  ```sh
  npm i --prefix "$TOOLS" @gltf-transform/core@4 @gltf-transform/extensions@4 @gltf-transform/functions@4 meshoptimizer sharp
  node exercise-viewer/optimize-athlete.mjs "$TOOLS"
  ```

## Expo development

Read the installed Expo major version in `package.json` before changing an Expo,
EAS, or React Native API. Use the matching [versioned Expo documentation](https://docs.expo.dev/versions/)
and the [documentation index](https://docs.expo.dev/llms.txt). Add dependencies
with `pnpm exec expo install <package>` for SDK-compatible versions. Diagnose
config or dependency issues with `pnpm dlx expo-doctor`. Use
`pnpm exec expo install --fix` to resolve incompatible versions. Import
`Link`, `router`, and `useLocalSearchParams` from `expo-router`.
Use EAS CLI for build, submit, and update. Restart Metro after changing
HTML, the renderer, or the model under `exercise-viewer/`.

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
