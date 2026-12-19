import { useSync } from "../state";
import { Meta } from "./kit";
import { useLocalText } from "./local-mode";
import { useColors } from "./theme";

export function LocalModeNotice() {
  const { status } = useSync();
  const text = useLocalText();
  const colors = useColors();
  if (status.kind !== "local" || status.persistence === "saved") return null;
  return status.persistence === "failed"
    ? <Meta accessibilityRole="alert" style={{ color: colors.destructive }}>{text.failed}</Meta>
    : <Meta accessibilityLiveRegion="polite">{text.saving}</Meta>;
}
