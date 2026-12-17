import { exercises, type ExerciseId } from "@tools-platform/service/bodyshop-contract";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { BackLink, Button, T } from "../ui/kit";
import { useDemoBody } from "../state";
import { useLanguage, useText } from "../ui/language";
import { Standalone } from "../ui/page";
import { useWindowLayout } from "../ui/responsive";
import { useColors, useScheme } from "../ui/theme";
import { trainText } from "../ui/train/text";
import { demoBody, viewerDocument } from "../ui/train/viewer-document";

export default function ExerciseDemo() {
  return <Standalone page="train"><Demo /></Standalone>;
}

function Demo() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const colors = useColors();
  const scheme = useScheme();
  const language = useLanguage();
  const text = useText(trainText);
  const layout = useWindowLayout();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { body, setBody } = useDemoBody();
  // The page switches the body itself; reading the latest choice without a dependency keeps it from reloading.
  const shownBody = useRef(body);
  useEffect(() => { shownBody.current = body; }, [body]);
  const source = useMemo(() => ({ html: viewerDocument(require("../../.expo/exercise-viewer/studio.js"), id, scheme, language, shownBody.current) }), [id, scheme, language, attempt]);
  const exercise = id !== undefined && Object.hasOwn(exercises, id) ? exercises[id as ExerciseId] : undefined;

  return <View style={{ flex: 1, paddingBottom: layout.bottomInset }}>
    <View style={{ paddingHorizontal: layout.gutter, paddingTop: 8 }}>
      <BackLink label={text.back} onPress={() => router.canGoBack() ? router.back() : router.replace("/train")} />
      {exercise && <T weight="semibold" accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit
        style={{ fontSize: layout.short ? 26 : 32, letterSpacing: -0.6, marginTop: 8 }}>{exercise[language]}</T>}
    </View>
    {failed ? <View style={{ padding: layout.gutter, gap: 12 }}>
      <T accessibilityLiveRegion="polite" style={{ color: colors.destructive }}>{text.demoFailed}</T>
      <Button label={text.tryAgain} onPress={() => { setFailed(false); setAttempt(attempt + 1); }} />
    </View> : <WebView key={attempt} source={source} style={{ backgroundColor: colors.background }} originWhitelist={["*"]} allowFileAccess={false}
      onShouldStartLoadWithRequest={(request) => request.url === "about:blank" || request.url === "about:srcdoc"}
      onMessage={({ nativeEvent }) => {
        if (nativeEvent.data === "renderer-failed") setFailed(true);
        else if (nativeEvent.data.startsWith("body:")) setBody(demoBody(nativeEvent.data.slice(5)));
      }}
      onError={() => setFailed(true)} onRenderProcessGone={() => setFailed(true)} onContentProcessDidTerminate={() => setFailed(true)} />}
  </View>;
}
