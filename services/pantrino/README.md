# Pantrino

Pantrino brings Kitchen, Bodyshop, and Train to iOS and Android. A local
kitchen and workout journal work without an account. Sign in with a Tools
account to sync shared kitchens and use the private Bodyshop diary.

Local mode starts with an empty kitchen. Recipes, meal plans, shopping lists,
and manual ingredients stay on this device. It has no sync, cloud backup,
online ingredient catalogue, or product search. Uninstalling the app loses
the local data. Sign-in opens separate account kitchens. It does not upload
or merge the local kitchen. Return to the local kitchen from the sign-in screen.

## How it works

- Sign-in uses OAuth with PKCE against Tools. The app is the public client
  `com.lab4code.pantrino`. The refresh token is in the secure store. The
  access token stays in memory.
- The app reads `GET /api/kitchen/sync`, sends changes to
  `POST /api/kitchen/actions`, and finds packaged foods for a new ingredient
  with `GET /api/kitchen/products`. These routes accept only this app's bearer
  tokens. Browser sessions and MCP tokens cannot use them.
- Each change goes into a local queue with its own ID. The server applies
  each ID at most once, so the app can send a change again after a network
  failure. Screens show the last snapshot with the queued changes applied.
- Local data is in encrypted SQLCipher databases. Each database has a random
  key in the secure store for this device only. The app needs SQLCipher.
  Account and local kitchens have separate databases and keys. Sign-out
  deletes only the account database and key. Local edits save a compact
  snapshot instead of an unsent queue.
- The phone keeps the meal plan from four weeks back. Older weeks stay on
  the web.

## Food, workouts, and health

Cooking creates a shared batch. Logging a portion consumes it and writes an
entry to the person's private diary in one transaction. Recipes can also be
logged without consuming stock. Weekly coaching in Insights shows the proposed
calorie and macro targets before the person accepts them.

Train records sets, load, and optional reps in reserve. It keeps drafts and
finished workouts on the phone and syncs account workouts when connected.
Open **Watch in 3D** to play a rep, inspect its muscle targets, or pose the
athlete. Metro builds the offline viewer from `exercise-viewer/`. Restart
Metro after changing its HTML, renderer, or model. The athlete uses
[MakeHuman assets](https://github.com/makehumancommunity/makehuman) and a
[Quaternius rig](https://quaternius.com/). See the
[asset license](./exercise-viewer/LICENSE.ASSETS.md).

Apple Health and Android Health Connect provide device data after permission.
The Train history reads recent device workouts on request. Food exports and
imports of weight, steps, and sleep have separate switches in Bodyshop.

## Commands

Set `TOOLS_ORIGIN` for every command that reads the app config. Never set
it to production for a development build.

```sh
pnpm install                                            # at the repository root
TOOLS_ORIGIN=http://localhost:3000 pnpm --dir services/pantrino start
TOOLS_ORIGIN=http://localhost:3000 pnpm --dir services/pantrino android
pnpm --dir services/pantrino typecheck
pnpm --dir services/pantrino test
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
