/** React Query keys shared by the Directory hooks and the composition root (outbox flush refreshes them). */
export const DIRECTORY_QUERY_KEY = "directory";
export const DIRECTORY_PREVIEWS_QUERY_KEY = "directory-previews";
/** The encrypted SQLCipher mirror read on its own (never the network): instant first paint for Directory screens. */
export const DIRECTORY_LOCAL_QUERY_KEY = "directory-local";
