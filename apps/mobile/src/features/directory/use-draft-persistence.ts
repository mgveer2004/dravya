import { useCallback, useEffect, useRef, useState } from "react";
import { DRAFT_SAVE_DEBOUNCE_MS } from "./draft-storage";

type Options<V, R> = {
  /** The live form value (changes on every edit). */
  value: V;
  load: () => Promise<R | null>;
  save: (value: V) => Promise<void>;
  clear: () => Promise<void>;
  /** Called once with the stored draft so the form can fill itself in. */
  onRestore: (restored: R) => void;
};

/**
 * Auto-save + restore for a form draft:
 *  - loads the stored draft once on mount (autosave stays off until that finishes, so the empty initial form can never
 *    overwrite a saved draft),
 *  - saves after DRAFT_SAVE_DEBOUNCE_MS of typing silence, and flushes immediately when the screen unmounts (back / swipe away),
 *  - `markSubmitted` clears the draft and permanently stops autosave for this screen; `discard` clears it.
 */
export function useDraftPersistence<V, R>({ value, load, save, clear, onRestore }: Options<V, R>) {
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const latest = useRef(value);
  const dirty = useRef(false);
  const closed = useRef(false);
  const saveRef = useRef(save);
  const clearRef = useRef(clear);
  const loadRef = useRef(load);
  const restoreRef = useRef(onRestore);

  useEffect(() => {
    latest.current = value;
    saveRef.current = save;
    clearRef.current = clear;
    loadRef.current = load;
    restoreRef.current = onRestore;
  });

  useEffect(() => {
    let cancelled = false;
    void loadRef.current().then((stored) => {
      if (cancelled) return;
      if (stored !== null) {
        restoreRef.current(stored);
        setRestored(true);
      }
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready || closed.current) return;
    dirty.current = true;
    const timer = setTimeout(() => {
      dirty.current = false;
      void saveRef.current(latest.current);
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value, ready]);

  // Leaving the screen with an unsaved edit still inside the debounce window: save it now.
  useEffect(
    () => () => {
      if (dirty.current && !closed.current) void saveRef.current(latest.current);
    },
    [],
  );

  const saveNow = useCallback(async () => {
    dirty.current = false;
    await saveRef.current(latest.current);
  }, []);

  const markSubmitted = useCallback(() => {
    closed.current = true;
    dirty.current = false;
    setRestored(false);
    void clearRef.current();
  }, []);

  const discard = useCallback(() => {
    dirty.current = false;
    setRestored(false);
    void clearRef.current();
  }, []);

  return { restored, ready, saveNow, markSubmitted, discard };
}
