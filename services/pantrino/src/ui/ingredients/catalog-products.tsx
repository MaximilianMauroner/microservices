import { CATALOG_SOURCE_NAMES, formatNumber, type CatalogProduct } from "@tools-platform/service/kitchen-contract";
import { type ReactNode, useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { useApp } from "../../state";
import { searchCatalog } from "../../sync/api";
import { Press, T } from "../kit";
import { useLanguage, useText } from "../language";
import { useColors } from "../theme";
import { TEXT } from "./text";

/** Packaged foods that match the typed name. Picking one fills in the name, the unit, and the nutrition. Offline, the list stays away. */
export function CatalogProducts({ query, onPick, empty }: { query: string; empty?: ReactNode; onPick: (product: CatalogProduct) => void }) {
  const { session } = useApp();
  const language = useLanguage();
  const text = useText(TEXT);
  const colors = useColors();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ query: string; failed?: boolean; products: readonly CatalogProduct[] }>();
  useEffect(() => {
    if (session !== "signed-in") return;
    const typed = query.trim();
    let current = true;
    const timer = setTimeout(() => {
      if (typed.length < 2) return;
      searchCatalog(typed).then((found) => { if (current) setResult({ query: typed, products: found }); }, () => { if (current) setResult({ query: typed, failed: true, products: [] }); });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [query, session, attempt]);
  if (session === "local") return empty ?? null;
  if (session !== "signed-in") return null;
  if (query.trim().length < 2) return empty ?? null;
  if (result?.query !== query.trim()) return <T muted>{language === "de" ? "Produktsuche läuft…" : "Searching products…"}</T>;
  if (result.failed) return <View style={{ gap: 6 }}>
    <T accessibilityRole="alert" style={{ color: colors.destructive }}>{language === "de" ? "Produktkatalog nicht erreichbar." : "Product catalog unavailable."}</T>
    <Press accessibilityRole="button" onPress={() => { setResult(undefined); retry(n => n + 1); }}><T>{language === "de" ? "Erneut versuchen" : "Try again"}</T></Press>
  </View>;
  const { products } = result;
  if (!products.length) return empty ?? null;

  return (
    <View style={{ gap: 6, paddingTop: 4 }}>
      <T muted weight="medium" style={{ fontSize: 12 }}>{text.fromProduct}</T>
      <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.controlBorder, backgroundColor: colors.control, overflow: "hidden" }}>
        {products.map((product, index) => (
          <Press key={product.code} accessibilityRole="button" onPress={() => onPick(product)}
            style={({ pressed }) => ({ minHeight: 48, justifyContent: "center", gap: 2, paddingHorizontal: 12, paddingVertical: 8, borderTopWidth: index ? 1 : 0, borderTopColor: colors.controlBorder, backgroundColor: pressed ? colors.muted : "transparent" })}>
            <T weight="medium" style={{ fontSize: 14 }}>{product.name}</T>
            <T muted style={{ fontSize: 12 }}>
              {[product.brand, product.quantity, product.nutrition.kcal !== null ? `${formatNumber(product.nutrition.kcal, language)} ${text.kcal} ${text.per100(product.unit)}` : "", CATALOG_SOURCE_NAMES[product.source]].filter(Boolean).join(" · ")}
            </T>
          </Press>
        ))}
      </View>
      <Press accessibilityRole="link" onPress={() => void Linking.openURL("https://world.openfoodfacts.org")}>
        <T muted style={{ fontSize: 12, textDecorationLine: "underline" }}>{text.catalogSource}</T>
      </Press>
    </View>
  );
}
