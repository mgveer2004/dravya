import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, radii, spacing, typography } from "../theme/tokens";

type ToastTone = "warning" | "info" | "danger";
type Toast = { id: number; message: string; tone: ToastTone };
type ToastContextValue = { show: (message: string, tone?: ToastTone) => void };

const ToastContext = createContext<ToastContextValue | null>(null);
const DURATION_MS = 4500;

/** Non-blocking toast: never steals focus or interrupts the current task. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insets = useSafeAreaInsets();

  const show = useCallback((message: string, tone: ToastTone = "info") => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ id: Date.now(), message, tone });
    timer.current = setTimeout(() => setToast(null), DURATION_MS);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const value = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? (
        <View pointerEvents="none" style={[styles.host, { bottom: insets.bottom + spacing.lg }]}>
          <View
            key={toast.id}
            style={[styles.toast, styles[toast.tone]]}
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
          >
            <Text style={styles.text}>{toast.message}</Text>
          </View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside <ToastProvider>");
  return value;
}

const styles = StyleSheet.create({
  host: { position: "absolute", left: spacing.md, right: spacing.md, alignItems: "center" },
  toast: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.md, maxWidth: 480 },
  warning: { backgroundColor: colors.status.warning.fg },
  info: { backgroundColor: colors.action },
  danger: { backgroundColor: colors.status.error.fg },
  text: { ...typography.bodyStrong, color: colors.textInverse, textAlign: "center" },
});
