import { ingredientText } from "@tools-platform/service/kitchen-contract";
import type { KitchenLanguage } from "../language";

const en = {
  ...ingredientText.en,
  nameTooLong: "Use up to 120 characters for the ingredient name.",
  amountsNeeded: "Use amounts from 0.001 to 1,000,000.",
  arrangeGroups: "Groups",
  findPlaceholder: "Search ingredients",
  quickAdd: "Tap a recipe to add it with a usual amount. You can change the amount.",
  addToRecipe: (name: string) => `Add to ${name}`,
  duplicateName: "An ingredient with this name already exists.",
  nutritionNeeded: "Enter nutrition values from 0 to 10,000, or leave them empty.",
  conversionNeeded: "Enter a size greater than 0 to change the unit.",
  groupLimit: "An ingredient can be in at most 11 groups.",
  showAllRecipes: (count: number) => `Show all ${count} recipes`,
  showAllMatches: (count: number) => `Show all ${count} matches`,
  pickRecipes: "Add to recipes",
  addToRecipes: (count: number) => count === 1 ? "Add to 1 recipe" : count ? `Add to ${count} recipes` : "Add",
  scanBarcode: "Scan barcode",
};
type KitText = typeof en;
export const TEXT: Record<KitchenLanguage, KitText> = {
  en,
  de: {
    ...ingredientText.de,
    nameTooLong: "Der Zutatenname darf höchstens 120 Zeichen haben.",
    amountsNeeded: "Verwende Mengen von 0,001 bis 1.000.000.",
    arrangeGroups: "Gruppen",
    findPlaceholder: "Zutaten suchen",
    quickAdd: "Tippe auf ein Rezept, um sie mit einer üblichen Menge hinzuzufügen. Du kannst die Menge ändern.",
    addToRecipe: (name: string) => `Zu ${name} hinzufügen`,
    duplicateName: "Eine Zutat mit diesem Namen gibt es bereits.",
    nutritionNeeded: "Gib Nährwerte von 0 bis 10.000 ein oder lass sie leer.",
    conversionNeeded: "Gib eine Größe größer als 0 ein, um die Einheit zu ändern.",
    groupLimit: "Eine Zutat kann in höchstens 11 Gruppen sein.",
    showAllRecipes: (count: number) => `Alle ${count} Rezepte zeigen`,
    showAllMatches: (count: number) => `Alle ${count} Treffer zeigen`,
    pickRecipes: "Zu Rezepten hinzufügen",
    addToRecipes: (count: number) => count === 1 ? "Zu 1 Rezept hinzufügen" : count ? `Zu ${count} Rezepten hinzufügen` : "Hinzufügen",
    scanBarcode: "Barcode scannen",
  }
};

