/** Copied spreadsheet cells have a tab or a new line between them: 12 and 345 are two amounts, not 12345. */
export const hasSeveralCells = (text: string) => /[\t\n\v\f\r\u2028\u2029]/.test(text.trim());

/**
 * Reads a euro amount typed or pasted by a person. Accepts Austrian style ("1.234,56", "12,5"), plain digits, and a
 * decimal point ("12.50") when it cannot be a thousands separator. Returns a plain decimal string ("1234.56") or
 * undefined when the text is not one unambiguous amount, so the form can say so instead of saving a wrong value.
 */
export function parseEuroAmount(text: string): string | undefined {
  if (hasSeveralCells(text)) return undefined;
  const cleaned = text.replace(/\s+/g, " ").trim().replace(/[−–]/, "-");
  // One euro sign, before or after the amount. "12 € 34 €" is two amounts, not 1234.
  const match = /^(?:€ ?([+-]?) ?|([+-]?) ?(?:€ ?)?)(\d[\d., ]*)$/.exec(cleaned) ?? /^()([+-]?) ?(\d[\d., ]*?) ?€$/.exec(cleaned);
  if (!match) return undefined;
  const sign = match[1] || match[2];
  // Spaces only group thousands: "1 234,56".
  const body = /^\d{1,3}( \d{3})+([.,]\d{1,2})?$/.test(match[3]!) ? match[3]!.replace(/ /g, "") : match[3]!;
  let whole: string;
  let fraction = "";
  if (/^\d+$/.test(body)) whole = body;
  else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(body)) [whole, fraction = ""] = body.replace(/\./g, "").split(",") as [string, string?];
  else if (/^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(body)) [whole, fraction = ""] = body.replace(/,/g, "").split(".") as [string, string?];
  else if (/^\d+,\d{1,2}$/.test(body)) [whole, fraction] = body.split(",") as [string, string];
  else if (/^\d+\.\d{1,2}$/.test(body)) [whole, fraction] = body.split(".") as [string, string];
  else return undefined;
  const value = `${sign === "-" ? "-" : ""}${whole.replace(/^0+(?=\d)/, "")}${fraction ? `.${fraction}` : ""}`;
  return value === "-0" ? "0" : value;
}
