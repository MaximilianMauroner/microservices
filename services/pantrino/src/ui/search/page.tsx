import { Results } from "../search/results";
import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { fromScan, type Loggable } from "../../body/model";
import { TemplateRecipe } from "../body/template-recipe";
import { ScanFood } from "../body/scan-food";
import { CatalogProducts } from "../ingredients/catalog-products";
import { LIBRARY } from "../body/food-fields";
import { useBodyshop, useKitchen } from "../../state";
import { HitRow, LogSheet } from "../body/log-sheet";

import { Button, useKitText, type Notice, PageContext, Screen, SearchField, Sheet, Snackbar, T } from "../kit";
import { type KitchenLanguage, useText } from "../language";
import { search, type SearchHit, searchIndex } from "./model";

const en = {
  title: "Search",
  label: "Recipes, ingredients, and foods",
  hint: "One search finds your Kitchen recipes and ingredients and your Bodyshop foods and meals.",
  kitchenHint: "Search finds your recipes and ingredients.",
  noMatch: (query: string) => `Nothing in Kitchen or Bodyshop matches “${query}”`,
  noKitchenMatch: (query: string) => `No recipe or ingredient matches “${query}”`,
  log: "Log",
  logNamed: (name: string) => `Log ${name} in Bodyshop`,
};
const TEXT: Record<KitchenLanguage, typeof en> = {
  en,
  de: {
    title: "Suche",
    label: "Rezepte, Zutaten und Lebensmittel",
    hint: "Eine Suche findet deine Rezepte und Zutaten aus der Küche und deine Lebensmittel und Mahlzeiten aus Bodyshop.",
    kitchenHint: "Die Suche findet deine Rezepte und Zutaten.",
    noMatch: (query: string) => `Nichts in Küche oder Bodyshop passt zu „${query}“`,
    noKitchenMatch: (query: string) => `Kein Rezept und keine Zutat passt zu „${query}“`,
    log: "Eintragen",
    logNamed: (name: string) => `${name} in Bodyshop eintragen`,
  },
};

/**
 * Searches Kitchen and Bodyshop at once, whichever product is open. Without Bodyshop it searches the kitchen only. A tap opens the hit where it lives. A Kitchen recipe or
 * ingredient can also go straight into the Bodyshop log.
 */
export function SearchPage() {
  const text = useText(TEXT);
  const kitText = useKitText();
  const labels = useText(LIBRARY);
  const [template, setTemplate] = useState("");
  const kitchen = useKitchen();
  const [query, setQuery] = useState("");
  const [logging, setLogging] = useState<Loggable>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const bodyshop = useBodyshop().snapshot;
  const hits = search(searchIndex(kitchen?.kitchen ?? null, bodyshop), query);

  async function open(hit: SearchHit) {
    if (hit.kind === "recipe") router.navigate({ pathname: "/kitchen/[recipeId]", params: { recipeId: hit.id } });
    else if (hit.kind === "ingredient") router.navigate({ pathname: "/kitchen", params: { list: "ingredients", open: hit.id } });
    else if (hit.loggable) setLogging(hit.loggable);
    else if (bodyshop) setTemplate(hit.id);
  }

  return (
    <PageContext.Provider value="today">
      <Screen title={text.title} back={{ label: kitText.back, onPress: () => router.back() }} floating={<Snackbar notice={notice} onUndo={() => undefined} onDone={() => setNotice(null)} />}>
        <SearchField value={query} onValue={setQuery} label={text.label} />
        {!query.trim() ? <T muted>{bodyshop ? text.hint : text.kitchenHint}</T> : null}
        <View style={{ gap: 2 }}>
          <Results key={query} items={hits} render={hit => (
            <HitRow key={hit.key} hit={hit} onPress={() => void open(hit)}
              action={hit.product === "kitchen" && bodyshop && hit.loggable
                ? <Button tone="outline" compact label={text.log} accessibilityLabel={text.logNamed(hit.label)} onPress={() => setLogging(hit.loggable)} />
                : undefined} />
          )} />
          {query.trim() && !kitchen && !hits.length ? <T muted style={{ padding: 16, textAlign: "center" }}>{bodyshop ? text.noMatch(query.trim()) : text.noKitchenMatch(query.trim())}</T> : null}
        </View>
        {kitchen && !!query.trim() && <CatalogProducts query={query} empty={!hits.length && <T muted>{bodyshop ? text.noMatch(query.trim()) : text.noKitchenMatch(query.trim())}</T>} onPick={(product) => setLogging(fromScan({ kind: "product", product }))} />}
        {bodyshop && template && <Sheet open title={template} onClose={() => setTemplate("")}><TemplateRecipe template={template} snapshot={bodyshop}
          onDone={() => { setTemplate(""); setNotice({ message: labels.copied }); }} /></Sheet>}
        {logging?.scan && !bodyshop ? <Sheet open title={logging.name} onClose={() => setLogging(undefined)}>
          <ScanFood scan={logging.scan} onDone={(message) => { setLogging(undefined); setNotice({ message }); }} /></Sheet>
          : logging ? <LogSheet initial={logging} onClose={() => setLogging(undefined)} notify={setNotice} /> : null}
      </Screen>
    </PageContext.Provider>
  );
}
