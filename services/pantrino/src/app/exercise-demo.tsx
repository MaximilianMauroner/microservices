import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { Button, T } from "../ui/kit";
import { useLanguage } from "../ui/language";
import { useColors } from "../ui/theme";

export default function ExerciseDemo() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const colors = useColors();
  const german = useLanguage() === "de";
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = useMemo(() => {
    const template: string = require("../../.expo/exercise-viewer/studio.js");
    const exercise = typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id) ? id : "";
    return { html: template.replace('<main data-exercise="">', '<main data-exercise="' + exercise + '">') };
  }, [id]);

  return <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 10 }}>
      <Button tone="ghost" label={german ? "Zurück" : "Back"} onPress={() => router.canGoBack() ? router.back() : router.replace("/")} />
    </View>
    {failed ? <View style={{ padding: 16, gap: 12 }}>
      <T>{german ? "Die 3D-Ansicht konnte nicht geladen werden." : "The 3D viewer could not load."}</T>
      <Button label={german ? "Erneut versuchen" : "Try again"} onPress={() => { setFailed(false); setAttempt(attempt + 1); }} />
    </View> : <WebView key={attempt} source={source} originWhitelist={["*"]} allowFileAccess={false}
      onShouldStartLoadWithRequest={(request) => request.url === "about:blank" || request.url === "about:srcdoc"}
      onMessage={({nativeEvent}) => { if (nativeEvent.data === "renderer-failed") setFailed(true); }}
      onError={() => setFailed(true)} onRenderProcessGone={() => setFailed(true)} onContentProcessDidTerminate={() => setFailed(true)} />}
  </SafeAreaView>;
}
