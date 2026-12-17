import type { ReactNode } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { cn } from "../lib/utils.js";

/**
 * A single choice from a few options, such as a time range or a list filter. Shared by every tool.
 * `className` and `itemClassName` change the layout, such as a full-width grid or wrapping chips; the
 * keyboard behaviour stays the same.
 */
export function Segmented<Value extends string>({
  label,
  options,
  value,
  onValue,
  disabled,
  className,
  itemClassName,
}: {
  label: string;
  options: readonly (readonly [Value, ReactNode])[];
  value: Value;
  onValue: (value: Value) => void;
  disabled?: boolean;
  className?: string;
  itemClassName?: string;
}) {
  return (
    <RadioGroup className={cn("segmented", className)} aria-label={label} value={value} onValueChange={onValue} disabled={disabled}>
      {options.map(([option, text]) => (
        <Radio.Root key={option} value={option} className={itemClassName} nativeButton render={<button type="button" />}>
          {text}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
