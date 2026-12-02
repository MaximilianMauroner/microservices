# Kitchen and Bodyshop

Kitchen plans meals, buys food, and cooks for a household. Bodyshop records
what one person eats, weighs, and trains. In the Pantrino app, the two meet
when a person eats food that the kitchen made. The owner made the decisions
below on 26 November 2026. The first work is the loop from cooking to
logging: cooked batches, one food search, and logging a portion from Kitchen
into Bodyshop.

## Who owns what

Kitchen holds facts about a food: its name, brand, barcode, package, and
nutrition per 100 g, including fiber. Bodyshop holds a person's judgment
about what they ate: how sure they are, estimate notes, descriptions,
history, and favorites. When a Kitchen food exists, Bodyshop links to it and
adds this personal layer on top. Kitchen never sees the personal layer.

The owner did not want one merged food list. The kitchen is only where food
is made. A confidence of 80 % for a described meal is personal, and it has
nothing to do with the kitchen.

- A food has a default confidence range, and each diary entry can change it.
- Food that never goes through a kitchen, such as a restaurant meal or a
  described estimate, is a private Bodyshop food. Existing Bodyshop foods
  stay in Bodyshop.

## Cooked batches

When a meal is marked cooked, Kitchen makes a batch. The portions left in a
batch are its leftovers.

- A batch splits into the planned servings. The cooked weight of the pot is
  optional. With a weight, a person can log grams when portions differ in
  size.
- Cooking uses the recipe as written. An optional Adjust step changes amounts
  or swaps ingredients for this batch only. Stock and nutrition follow the
  change.
- The Cooked confirmation offers to log one portion for the cook now. It
  never logs without a tap.
- All members of a kitchen take portions from the same batch.
- A leftover added by hand, such as takeaway, is a batch with no recipe.
  Calories per portion are optional. Existing leftovers become batches of
  this kind.
- Portions past their use-by date stay in Use first, marked red, until
  someone eats them or throws them away.
- A batch can be logged when some ingredients have no nutrition. The batch
  shows which values are missing, and its diary entries are marked for
  review. Missing values never count as zero.
- When someone corrects a batch, Pantrino offers to update the diary entries
  that came from it. An update keeps the earlier values in the entry's
  history.

## Logging food

One search covers cooked batches, recipes, ingredients, personal foods, and
packaged products.

- A person can log a recipe that nobody cooked as a batch, such as a snack.
  The entry uses the recipe's current nutrition. It makes no batch and does
  not change stock.
- When a person logs a recipe, they can change ingredient amounts for that
  entry only. The recipe does not change.
- Log food picks the meal from the time of day: Breakfast until 10:30, Lunch
  until 15:00, Snack until 17:30, then Dinner. One tap changes it.
- Before the person types, a short Leftovers row shows open batches, the
  first use-by date first. Below it, foods for the selected meal are ranked
  by how often the person logged them for that meal. Logs from the last two
  weeks count twice. Older entries count once.

## Recipes replace meal templates

A usual meal, such as a breakfast, is a recipe in the kitchen, and the person
logs it by serving. Bodyshop meal templates repeated what recipes already do.

- Each Bodyshop template becomes a recipe in the open kitchen. Its foods
  become ingredients, and personal foods are copied in with their nutrition.
  The owner checks the list before it is saved. Then the template is
  deleted.
- The preview shows the destination kitchen, the amounts, and the nutrition
  that other members will see. Saving the recipe and removing the template
  happen together. Past diary entries keep their original values.

## Barcode scans

A scanned product always becomes an ingredient in the open kitchen. In local
mode it stays on the phone. The scan uses the Kitchen product catalog
described in [kitchen-catalog.md](./kitchen-catalog.md). Pantrino checks
the open kitchen for a known barcode before an online lookup. For an
unknown barcode in local mode, a person can photograph the package label.

- After a scan, one tap logs the product, adds it to stock, or does both.
  The amount eaten and the amount added to stock can differ.
- Every member of a shared kitchen can see a scanned product. The owner
  accepts this, because a product is a fact about a food. The diary entry
  stays private.

## Privacy

In a shared kitchen, members see only how many portions of a batch are left.
They do not see who ate what. No member can see another person's Bodyshop
diary.

## Coaching

Each week, Bodyshop proposes new calorie and macro targets and gives the
reason. Targets change only after the person accepts or edits the proposal.
Today the energy model only gives advice, and the owner wants to approve
each change.

- The goal is a target weight and a date. If the date needs a fast rate, the
  check-in shows a warning but still proposes the targets that the date
  needs.
- When the calorie target changes, protein and fiber stay at fixed grams.
  Carbs and fat change and keep their current ratio.
- After the goal date, the next check-in proposes maintenance targets and
  asks for a new goal.
- The person chooses the check-in weekday during goal setup.

## Training

- The first version has programs and progression suggestions. It does more
  than record sets and history.
- Effort per set is reps in reserve, and it is optional. Progression uses it
  when a set has it. Otherwise progression uses load and reps.
- Imports from Health Connect and Apple Health come first.
