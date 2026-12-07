export type TimedSignal = { signal: AbortSignal; didTimeout: () => boolean; dispose: () => void };

/**
 * A signal that aborts after `timeoutMs` or when `parent` aborts. Implemented with AbortController + setTimeout
 * because AbortSignal.timeout / AbortSignal.any are not available on every React Native runtime.
 */
export function timedSignal(timeoutMs: number, parent?: AbortSignal): TimedSignal {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onParentAbort = () => controller.abort();

  if (parent?.aborted) controller.abort();
  else parent?.addEventListener("abort", onParentAbort);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}
