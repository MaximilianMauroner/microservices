import type { BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import type { ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import { useApp } from "../../state";
import { bodyStore, useBody } from "../../body/store";
import { Button, T, Empty, PageContext, Screen, useKitText } from "../kit";
import { useLanguage, useText } from "../language";
import type { PageKey } from "../theme";
import { TEXT } from "./text";

/** One Bodyshop page in its color. Until a day is on the phone, it shows why: loading, offline, no access, or an error. */
export function BodyScreen({ page, children }: { page: PageKey; children: (snapshot: BodyshopAppSnapshot) => ReactNode }) {
  const de = useLanguage() === "de";
  const { snapshot, status, savedAwaitingRefresh } = useBody();
  const { session } = useApp();
  const text = useText(TEXT);
  const kitText = useKitText();
  return (
    <PageContext.Provider value={page}>
      {session === "signed-in" && snapshot && status !== "no-access" ? <>
        {page !== "day" && (status === "offline" || status === "failed") && <View style={{ padding: 12, gap: 6 }}>
          <T accessibilityRole="alert">{savedAwaitingRefresh
            ? de ? "Gespeichert. Ansicht noch nicht aktualisiert." : "Saved. The view hasn’t refreshed yet."
            : de ? "Die angezeigten Daten können veraltet sein." : "These details may be out of date."}</T>
          <Button tone="outline" label={text.tryAgain} onPress={() => void bodyStore.refresh()} />
        </View>}
        {children(snapshot)}
      </> : (
        <Screen title={kitText.tabs[page][0]}>
          {session !== "signed-in" || status === "no-access" ? <Empty title={text.noAccess} body={text.noAccessBody} />
            : status === "offline" ? <Empty title={text.offline} body={text.offlineBody} />
            : status === "failed" ? <Empty title={text.notLoaded}><Button label={text.tryAgain} onPress={() => void bodyStore.refresh()} /></Empty>
            : <Empty title={text.loading}><ActivityIndicator /></Empty>}
        </Screen>
      )}
    </PageContext.Provider>
  );
}
