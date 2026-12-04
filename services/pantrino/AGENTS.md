## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. Before you write code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt and follow its links. Do not answer from memory.

## Rules

- Add dependencies with `pnpm exec expo install <package>` so versions match the SDK.
- Native behavior lives in `app.config.ts` and config plugins. `ios/` and `android/` are generated.
- Prefer Expo modules over third-party libraries.
