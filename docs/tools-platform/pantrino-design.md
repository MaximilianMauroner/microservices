# Pantrino design

Pantrino puts Kitchen, Bodyshop, and Train in one app. A user moves between
them many times a day, so the three areas must feel like one product. Each
area keeps its own hue. Everything else is shared: type, surfaces, controls,
states, and navigation.

## One source for every color

`services/pantrino/src/ui/theme.ts` owns the palette for the light and the
dark theme. The app follows the system theme and treats an unknown theme as
dark.

- Use `useColors()` for every color. Do not write a hex value in a screen.
- Each page has a hue (`page`) and a readable version of the hue for text and
  icons (`pageInk`). The hue fills buttons and selected options. The ink
  colors small text, chart lines, and tinted surfaces.
- Put text and icons on a solid hue in `onPage`.
- Make a tinted surface with `tint(color, percent, base)`. Keep the percent
  between 8 and 20 so text on the surface keeps its contrast.
- Show a failure in `destructive` with `accessibilityRole="alert"`. Show a
  confirmation or a neutral note in the normal text color.

There is one exception. The scanner draws on a live camera image, so its bar,
frame, and close control stay white in both themes.

## Web content takes the app's colors and language

The 3D exercise viewer is an HTML page
(`services/pantrino/exercise-viewer/studio.html`) inside a WebView.
`viewerDocument()` in `services/pantrino/src/ui/train/viewer-document.ts` writes the app's
palette into the page as CSS variables. The page has no colors of its own.
`viewer-document.test.ts` fails when the page reads a
variable that the app does not set. Give a new variable a value in
`viewerPalette()` before you use it in the page.

`viewerDocument()` also passes the body type that the person picked in an
earlier demo. The page shows the picker; the app saves the choice.

`viewerDocument()` also sets the page language. English muscle names and
cues stay with their data in `target-catalog.js` and the motion files. German
text and the interface words are in `services/pantrino/exercise-viewer/viewer-text.js`.
`viewer-text.test.ts` fails when German misses a word, a muscle, or a phase.
Write muscle names and cues for a person without training knowledge: use
"Front of thigh", not "Vastus lateralis".

The native screen owns the title and the back link. The page hides its own
title in exercise mode and shows the title only when it has no demo for the
exercise.

## Shared components before local styles

`services/pantrino/src/ui/kit.tsx` holds the shared components. Use them
before you style a view by hand.

| Need | Use |
| --- | --- |
| Page with a title, a back link, and actions | `Screen` |
| Back link on a screen that cannot use `Screen` | `BackLink` |
| Stack route outside the tabs | `Standalone` with the page key |
| Loading, empty, or failed page or list | `Empty`, with an `ActivityIndicator` or a **Try again** `Button` |
| Previous and next | `StepNav` |
| Action | `Button` (`primary`, `outline`, `ghost`, `destructive`) |
| Tap target | `Press` |

- Keep every tap target at least 48 pt. `Press` sets this minimum. Do not
  lower it.
- Use `RADIUS` (12) for controls, rows, and the exercise viewer.

## Text hierarchy

Use `TYPE_SIZE` in the theme and the shared components in the kit. Apply the
same rules to English and German. Allow wrapping and system text scaling.

| Role | Default size | Rule |
| --- | --- | --- |
| Screen | 32 pt, 26 on short displays | Name the destination once. Reserve `facts` for context such as the selected date or target. |
| Sheet or pane | 20 pt | Name the task or item. Include a description only if it identifies the selection or explains a consequence. |
| SectionTitle | 18 pt | Group related content under one accessible heading. Skip headings that repeat a tab or only introduce an empty message. |
| T | 15 pt | Use a short label for a row or field. Buttons name the action. |
| Meta | 14 pt | Keep one useful detail per row, such as a unit, source or exercise count. Put the full list on the detail screen. |

- Hide optional sections with no data. An empty destination gets one message
  and a direct action when available. Skip instructions for visible buttons.
- Use `SectionTitle` with `help` for optional explanations such as how a chart
  is calculated. Keep relevant dates, incomplete data, unsaved edits, errors
  and irreversible consequences visible where the user makes the decision.
- Distinguish the latest weight from the daily average. Keep units on values.
  Expose edit actions and gesture alternatives to assistive technology.

## Not yet shared

These patterns still have several local versions. Move them to `kit.tsx`
before you add another copy, and check each changed screen in both themes:

- Segmented controls and option chips. They have three selected looks and
  several radii.
- Cards. Body uses radius 16 with a border. Kitchen and Train use other values.
