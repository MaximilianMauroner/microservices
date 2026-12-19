# Pantrino · Third review

19 December 2026 · Follow-up to the [first inventory](ISSUES.md) and [second review](REVIEW-2.md). All 13 findings have fixes in the working tree. The original cases below describe the behavior before the fixes.

## What changed

| IDs | Behavior after the fix |
|---|---|
| 45, 56 | Undo restores the original meal, cooking time and customized ingredients. Logging waits until plan edits are saved. |
| 46, 48, 53 | Scans preview nutrient changes, keep known values for missing fields and require confirmation for name-only matches. The form checks the normalized name and waits for local storage. An uncertain diary save retries the original submission. Tools rejects changed content under the same request ID. |
| 47 | Batch correction previews the signed-in person’s matching entry count. Removing the weight leaves gram logs intact. Portion logs can still be updated. |
| 49 | Used up and Undo subtract and add the same quantity with a unit check. Manual replacements check the balance seen when editing began. |
| 50 | Changing days after a save still requests full history and keeps the pending refresh flag until it arrives. |
| 51, 57 | Diary calculations retain recipe precision. Resizing uses the original custom amounts. Ingredient quantities below 0.001 are rejected and scaled lines have a minimum of 0.001. |
| 52 | Recipe and meal editors share validation. Meal errors identify the row and failed saves leave the editor open. |
| 54 | A session searches older workout pages for the current exercise when needed. A late result leaves typed input alone. |
| 55 | Conversion shows the preview day and effective dates. The default keeps all versions. Removal requires an explicit selection and a matching set of dates on the server. |

Release Tools before the phone build. The phone needs the new version list, batch entry counts, stock guards and scan behavior. No production changes were made.

## Original findings

**Scope** — 13 findings. Four were reproduced with the service and a disposable PostgreSQL database, seven with local application functions and synthetic data, and two by tracing the code. The tests simulated the actions issued by the UI. No live accounts, physical devices or production data were used. The order below reflects potential impact, not measured frequency.

## High priority

### 45 · Removing a cooked meal and undoing it can double consumption

**PostgreSQL and local projection.** Plan three servings using 150 g, customize to 100 g, cook, remove and use the phone’s Undo action. The original batch remains. The replacement meal is uncooked, uses the base recipe and has a new ID. Cooking it again created a second batch and took another 150 g. With 300 g initially, 50 g remained instead of 200 g.

Restore the same plan ID, cooked timestamp and custom lines. Keep the existing batch linked and never repeat stock deductions on restore. The server already accepts restore data. The local reducer ignores it.

[Phone Undo](src/ui/week/sheets.tsx#L162) · [Local plan](src/sync/project.ts#L158) · [Server restore](../tools/products/kitchen/repository.ts#L566)

### 46 · A changed scan retry can succeed with the old amounts

**PostgreSQL.** Log 100 g and add 300 g to stock. Simulate losing the reply, then retry with 200 g eaten and 500 g stocked using the same form request ID. The service returned success and the first entry ID. The diary still contained 100 g and stock still contained 300 g. The form keeps the same ID after an ambiguous failure and lets the user change the payload.

Bind the receipt to the submitted content. When the first outcome is unknown, reconcile it before allowing a different submission. Simply generating a new ID could count both transactions.

[Scan form](src/ui/body/scan-food.tsx#L30) · [Combined operation](../tools/products/bodyshop/food-library-service.ts#L10) · [Receipt lookup](../tools/products/kitchen/repository.ts#L297)

### 47 · Clearing cooked weight can erase nutrition from past diary entries

**PostgreSQL.** Log 200 g from a 600 g batch, clear the optional cooked weight, then choose “Also update my diary entries”. The entry remained, but its reference became null. Its calories changed from about 137 to unknown. Portion-based entries do not need that conversion.

Protect gram-based entries by retaining their existing reference or requiring a replacement weight. Show the affected entry count before applying the change.

[Correction form](src/ui/home/correct-batch.tsx#L19) · [Diary update](../tools/products/bodyshop/batches.ts#L27) · [Nutrition calculation](../tools/products/bodyshop/model/day.ts#L6)

### 48 · Scanning an ingredient can wipe previously known nutrition

**PostgreSQL.** Scan Oats with 10 g protein, 58 g carbs and 7 g fat. Rescan the same name and unit with a new calorie value and those three fields unknown. All three became null in the shared ingredient. A name match alone can select an existing ingredient even when product identity is incomplete.

Preview changes to an existing ingredient, distinguish unknown fields from intentional clearing, and confirm a match when product identity is uncertain.

[Matching](../tools/products/kitchen/domain.ts#L231) · [Write](../tools/products/kitchen/repository.ts#L499) · [Local projection](src/sync/project.ts#L130)

### 49 · Pantry Undo can overwrite a later stock addition

**Local projection.** Start at 150 g, choose Used up, add 25 g separately, then replay Undo. The result was 150 g instead of 175 g. The shopping purchase fix did not cover Pantry. Editing an amount also restores an absolute prior balance. The test exercised the action order directly, without measuring the snackbar timing.

For Used up, restore only the removed amount with a unit check. For manual replacement, verify that the observed balance is still current or show a conflict.

[Pantry actions](src/ui/home/page.tsx#L95) · [Stock projection](src/sync/project.ts#L221)

### 50 · Day navigation can hide a successfully saved weigh-in

**Mocked API with the real diary store.** Start with 106.5 kg. Acknowledge a 106.3 kg save, delay the subsequent day refresh, then navigate to yesterday. The store reported ready with 106.5 still in history and no pending-refresh warning. Only the initial full history request ran. This demonstrates stale client data. No server deletion was observed.

Separate the selected-day request from the full-history refresh. Keep the saved-but-stale flag until the full snapshot has been reconciled. Check both response orders.

[Store](src/body/store.ts#L81) · [Date controls](src/ui/body/today.tsx#L38) · [Weight history](src/ui/body/weight.tsx#L31)

## Medium priority

### 51 · Recipe and cooked-batch logs disagree on nutrition

**Local calculation.** Split 100 g of an ingredient containing 101 kcal, 4 g protein and 4 g fiber into ten servings. Logging all ten as a recipe gave 100 kcal, 0 g protein and 0 g fiber. The batch retained 10.1 kcal, 0.4 g protein and 0.4 g fiber per serving. Recipe values are rounded before multiplication. Preserve precision until the final display.

[Recipe calculation](../tools/products/kitchen/domain.ts#L384) · [Batch calculation](../tools/products/kitchen/domain.ts#L108) · [Log scaling](src/body/model.ts#L59)

### 52 · Save for this meal can silently discard edits

**Local projection.** A 201-character meal ingredient note became 200 characters. A 401-character note left the old four-character note untouched. The meal editor closes and announces success after dispatch. The main recipe validation is not used here. Validate the entire meal before creating ingredients, show the offending row and keep the editor open on failure.

[Meal editor](src/ui/week/sheets.tsx#L190) · [Shared lines](src/ui/lines.tsx#L136) · [Action limit](../tools/products/kitchen/actions.ts#L16) · [Storage limit](../tools/products/kitchen/domain.ts#L273)

### 53 · A long scan name can appear saved without creating an ingredient

**Local projection.** The scan form allows 200 characters. Adding a 121-character ingredient left the ingredient count unchanged. The save-only path calls its success callback immediately. Validate the normalized 120-character limit, including prefilled names, and wait for storage before confirming success.

[Scan save](src/ui/body/scan-food.tsx#L54) · [Name rule](../tools/products/kitchen/domain.ts#L325)

### 54 · Workout suggestions depend on opening older history

**Local calculation.** With 20 newer training days of squats and a 50 kg bench set on day 21, the progression function returned no previous bench set. Supplying the older page restored the suggestion. The Train screen passes only loaded pages into the session. This is a regression from pagination. Fetch the latest relevant exercise history independently of browsing.

[Paging](../tools/products/bodyshop/app.ts#L35) · [Loaded workouts](src/ui/train/page.tsx#L135) · [Progression](src/ui/train/model.ts#L72)

### 55 · Converting a template can remove versions outside the preview

**Code review.** The preview uses the diary day and only the active component for each position. Conversion removes every matching component, including future versions. The button warns that the template will be removed, but the preview does not show which versions are included. Test a template with a future ingredient change. Show the effective date and require an explicit choice about other versions.

[Preview](src/ui/body/template-recipe.tsx#L22) · [Version selection](../tools/products/bodyshop/domain.ts#L217) · [Removal](../tools/products/bodyshop/food-library-service.ts#L25)

### 56 · Logging from an edited plan can use the previous date or meal

**Code review.** Change the day, meal or servings in the plan editor. Cooking and ingredient editing require saving first, but Log remains available and reads the original entry. The logging sheet shows the original date, so the user can catch the mismatch. Require saving first or build the log preview from the current edits.

[Log construction](src/ui/week/sheets.tsx#L216) · [Log button](src/ui/week/sheets.tsx#L283)

## Lower priority

### 57 · Small quantities lose precision or become zero

**Local projection and PostgreSQL comparison.** A custom 100 g line resized from three servings to one and back became 99.999 g locally. PostgreSQL returned 100 g because it retains the original basis. A separate 0.0004 g entry passed the positive check and became zero locally. Rescale from the original quantity and reject amounts below supported precision before saving.

[Local resize](src/sync/project.ts#L167) · [Server basis](../tools/products/kitchen/repository.ts#L416) · [Quantity validation](../tools/products/kitchen/domain.ts#L442)

## Verification

Disposable PostgreSQL checks covered changed and identical scan retries, partial nutrition, restored meal identity, cooking twice, stock conflicts, batch weight removal and template conversion with a future version. The original meal used 100 g once and left 200 g. A 200 g diary entry retained 136.67 kcal after clearing the batch weight.

The iPhone simulator showed a German template preview using synthetic data. Toggling removal changed the action label and toggling back restored the default. The fixture was removed and the ordinary home screen reopened. Android, physical camera and health integrations, assistive technology and live cross-device behavior were not exercised.
