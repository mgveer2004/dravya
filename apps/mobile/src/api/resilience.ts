import { ApiError, NetworkError, ResponseContractError } from "./errors";

/** Failures that mean "the server is unreachable right now": the cached bundle is the right answer, not an error. */
export const isServerUnreachable = (err: unknown): boolean =>
  err instanceof NetworkError || (err instanceof ApiError && err.status >= 500);

/** Optional sub-requests degrade to a fallback on contract / HTTP errors, but never mask offline or auth failures. */
export async function bestEffort<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ResponseContractError || (err instanceof ApiError && err.status < 500 && err.status !== 401)) return fallback;
    throw err;
  }
}

export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

