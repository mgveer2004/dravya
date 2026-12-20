import { useNavigation } from "expo-router";
import { useEffect, useState } from "react";

/** The one native-stack screen event this hook listens to. */
type TransitionEvents = {
  addListener: (type: "transitionEnd", listener: (event: { data?: { closing?: boolean } }) => void) => () => void;
};

/** A screen shown without a push animation (deep link, app relaunch) may never emit transitionEnd. */
const FALLBACK_MS = 650;

/**
 * False until this screen's native-stack slide-in has finished, so a heavy native view (the satellite MapView) mounts
 * after the animation instead of freezing its first frames. React Native 0.88 removed InteractionManager, so this
 * listens for the stack's own `transitionEnd`.
 */
export function useAfterTransition(): boolean {
  const navigation = useNavigation<TransitionEvents>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setReady(true), FALLBACK_MS);
    const unsubscribe = navigation.addListener("transitionEnd", (event) => {
      if (!event.data?.closing) setReady(true);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [navigation, ready]);

  return ready;
}
