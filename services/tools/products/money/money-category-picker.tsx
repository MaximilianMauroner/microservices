"use client";

import { useState, type ComponentType } from "react";
import {
  ArrowLeftRight,
  Bus,
  ChartNoAxesCombined,
  ChevronDown,
  CircleDollarSign,
  CircleHelp,
  Clapperboard,
  Ellipsis,
  Gift,
  GraduationCap,
  HeartPulse,
  House,
  Landmark,
  Plane,
  ReceiptText,
  Repeat2,
  Mountain,
  Laptop,
  Scissors,
  ShoppingBag,
  ShoppingBasket,
  SlidersHorizontal,
  Utensils,
  WalletCards,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { MONEY_CATEGORY_TONE_KEYS, moneyCategoryToneStyle } from "./money-category-palette.js";
import type { MoneyCategory } from "./money-enums.js";

type CategoryMeta = Readonly<{
  label: string;
  icon: ComponentType<{ className?: string }>;
  searchTerms: string;
}>;

const CATEGORY_META = {
  housing: { label: "Housing", icon: House, searchTerms: "rent mortgage utilities electricity gas water home apartment property maintenance repair cleaning" },
  groceries: { label: "Groceries", icon: ShoppingBasket, searchTerms: "supermarket grocery food market household bakery butcher convenience supplies" },
  dining: { label: "Dining", icon: Utensils, searchTerms: "restaurant cafe coffee takeaway lunch dinner bar delivery" },
  transport: { label: "Transport", icon: Bus, searchTerms: "train bus metro subway tram taxi uber rideshare fuel petrol parking car vehicle bicycle bike commute toll rental" },
  shopping: { label: "Shopping", icon: ShoppingBag, searchTerms: "retail clothes clothing shoes electronics purchase store books hardware furniture appliance" },
  health: { label: "Health", icon: HeartPulse, searchTerms: "doctor pharmacy medicine dentist hospital gym fitness insurance optical glasses therapy counseling vet veterinary pet" },
  personal_care: { label: "Personal care", icon: Scissors, searchTerms: "barber hairdresser haircut salon beauty spa nails cosmetics makeup skincare grooming massage tattoo piercing laundry dry cleaning" },
  travel: { label: "Travel", icon: Plane, searchTerms: "flight airline hotel hostel resort holiday vacation booking airbnb luggage trip cruise visa tourism" },
  subscriptions: { label: "Subscriptions", icon: Repeat2, searchTerms: "recurring membership software streaming plan monthly internet mobile phone cloud hosting newspaper magazine" },
  software: { label: "Software", icon: Laptop, searchTerms: "app ai artificial intelligence software saas cloud hosting developer tools license digital service" },
  education: { label: "Education", icon: GraduationCap, searchTerms: "school university course books tuition training learning childcare daycare exam certification" },
  entertainment: { label: "Entertainment", icon: Clapperboard, searchTerms: "cinema movie concert game gaming theatre music event sports museum festival ticket hobby" },
  recreation: { label: "Recreation", icon: Mountain, searchTerms: "outdoors hiking skiing cable car gondola lift leisure excursion activity" },
  gifts: { label: "Gifts", icon: Gift, searchTerms: "present donation charity flowers birthday wedding" },
  taxes: { label: "Taxes", icon: Landmark, searchTerms: "tax vat government duty revenue" },
  fees: { label: "Fees", icon: ReceiptText, searchTerms: "fee charge commission penalty service cost legal lawyer accountant accounting postage shipping professional" },
  cash: { label: "Cash", icon: WalletCards, searchTerms: "atm withdrawal deposit notes coins" },
  investments: { label: "Investments", icon: ChartNoAxesCombined, searchTerms: "stock shares etf crypto trade broker portfolio dividend" },
  income: { label: "Income", icon: CircleDollarSign, searchTerms: "salary wage paycheck interest bonus earnings" },
  transfer: { label: "Transfer", icon: ArrowLeftRight, searchTerms: "move money bank transfer topup top up internal send receive" },
  adjustment: { label: "Adjustment", icon: SlidersHorizontal, searchTerms: "correction balance migration reconciliation" },
  other: { label: "Other", icon: Ellipsis, searchTerms: "misc miscellaneous general" },
  uncategorized: { label: "Uncategorized", icon: CircleHelp, searchTerms: "unknown needs category review unclassified" },
} as const satisfies Record<MoneyCategory, CategoryMeta>;

const CATEGORY_GROUPS = [
  { label: "Living", categories: ["housing", "groceries", "dining", "transport", "shopping", "health", "personal_care"] },
  { label: "Lifestyle", categories: ["travel", "subscriptions", "software", "education", "entertainment", "recreation", "gifts"] },
  { label: "Money", categories: ["income", "transfer", "cash", "investments", "taxes", "fees", "adjustment"] },
  { label: "Other", categories: ["other", "uncategorized"] },
] as const satisfies readonly Readonly<{ label: string; categories: readonly MoneyCategory[] }>[];

export function moneyCategoryLabel(category: MoneyCategory) {
  return CATEGORY_META[category].label;
}

export function moneyCategorySearchValue(category: MoneyCategory) {
  const meta = CATEGORY_META[category];
  return `${meta.label} ${category} ${meta.searchTerms}`;
}

export function MoneyCategoryPicker({
  value,
  onValue,
  disabled = false,
  mobile = false,
  compact = false,
  suggestions = [],
  ariaLabel,
}: Readonly<{
  /** Missing until someone chooses. Compact chips also treat "uncategorized" as missing. */
  value: MoneyCategory | undefined;
  onValue: (value: MoneyCategory) => void;
  disabled?: boolean;
  mobile?: boolean;
  /** A small chip for ledger rows instead of a full-width field. */
  compact?: boolean;
  /** Offered first, for example the categories earlier rows with the same description used. */
  suggestions?: readonly MoneyCategory[];
  ariaLabel?: string;
}>) {
  const [open, setOpen] = useState(false);
  const selected = value === undefined ? undefined : CATEGORY_META[value];
  const missing = value === undefined || value === "uncategorized";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          compact ? (
            <button
              type="button"
              className={`inline-flex h-7 max-md:min-h-11 max-w-full items-center gap-1.5 rounded-md border px-2 text-[.8125rem] transition-colors disabled:opacity-50 ${missing ? "border-dashed border-warning/70 text-warning hover:bg-warning/10" : "border-transparent bg-muted hover:border-control-border-hover"}`}
              disabled={disabled}
              aria-label={ariaLabel ?? (selected ? `Category: ${selected.label}` : "Choose category")}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              size={mobile ? "default" : "sm"}
              className={`${mobile ? "h-11 w-full" : "min-w-40"} justify-between rounded-md font-normal`}
              disabled={disabled}
              aria-label={ariaLabel ?? (selected ? `Category: ${selected.label}` : "Choose category")}
            />
          )
        }
      >
        {value === undefined || (compact && missing) ? <span className={compact ? undefined : "text-muted-foreground"}>Choose category</span> : <CategoryValue category={value} />}
        <ChevronDown className={compact ? "size-3.5 opacity-60" : "ml-auto text-muted-foreground"} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] gap-0 p-0">
        <Command>
          <CommandInput autoFocus placeholder="Find a category…" />
          <CommandList className="max-h-[min(28rem,70vh)]">
            <CommandEmpty>No category found.</CommandEmpty>
            {suggestions.length ? (
              <CommandGroup heading="Suggested">
                {suggestions.map((category) => (
                  <CommandItem
                    key={category}
                    value={`suggested ${moneyCategorySearchValue(category)}`}
                    onSelect={() => {
                      onValue(category);
                      setOpen(false);
                    }}
                  >
                    <CategoryValue category={category} />
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {CATEGORY_GROUPS.map((group) => (
              <CommandGroup key={group.label} heading={group.label}>
                <div className="grid sm:grid-cols-2">
                  {group.categories.map((category) => (
                    <CommandItem
                      key={category}
                      value={moneyCategorySearchValue(category)}
                      data-checked={category === value}
                      onSelect={() => {
                        onValue(category);
                        setOpen(false);
                      }}
                    >
                      <CategoryValue category={category} />
                    </CommandItem>
                  ))}
                </div>
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function CategoryValue({ category }: Readonly<{ category: MoneyCategory }>) {
  const meta = CATEGORY_META[category];
  const Icon = meta.icon;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className="money-category-badge grid size-5 shrink-0 place-items-center rounded-md"
        data-tone={MONEY_CATEGORY_TONE_KEYS[category]}
        style={moneyCategoryToneStyle(category)}
      >
        <Icon className="size-3.5" />
      </span>
      <span className="truncate">{meta.label}</span>
    </span>
  );
}
