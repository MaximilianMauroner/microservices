import { UploadIcon } from "lucide-react";
import { useId, useRef, type Ref } from "react";
import { Button } from "./ui/button.js";

/**
 * A file chooser that matches the other buttons, instead of the browser's unstyled "Choose File / No file chosen"
 * control. The real input stays in the page (hidden), so drag-free picking, `accept`, and form resets still work.
 */
export function FilePicker({
  label,
  accept,
  fileName,
  emptyText = "No file chosen",
  disabled,
  onChoose,
  inputRef,
}: {
  label: string;
  accept?: string;
  fileName?: string;
  emptyText?: string;
  disabled?: boolean;
  onChoose: (file: File | undefined) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const own = useRef<HTMLInputElement | null>(null);
  const nameId = useId();
  const setInput = (node: HTMLInputElement | null) => {
    own.current = node;
    if (typeof inputRef === "function") inputRef(node);
    else if (inputRef) inputRef.current = node;
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <input
        ref={setInput}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(event) => onChoose(event.currentTarget.files?.[0])}
      />
      <Button type="button" variant="outline" disabled={disabled} aria-describedby={nameId} onClick={() => {
        if (!own.current) return;
        // Clearing first lets the same file be picked again after an error.
        own.current.value = "";
        own.current.click();
      }}>
        <UploadIcon aria-hidden="true" /> {label}
      </Button>
      <span id={nameId} className={`min-w-0 truncate text-sm ${fileName ? "font-medium" : "text-muted-foreground"}`}>{fileName ?? emptyText}</span>
    </div>
  );
}
