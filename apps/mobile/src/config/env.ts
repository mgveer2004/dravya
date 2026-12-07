const URL_PATTERN = /^(https?):\/\/([^/:?#\s]+)(:\d{1,5})?(\/[^\s?#]*)?$/i;

const PRIVATE_DEV_HOST = [
  /^localhost$/i,
  /^127\.0\.0\.1$/,
  /^10\.0\.2\.2$/, // Android emulator → host loopback
  /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^192\.168\.\d{1,3}\.\d{1,3}$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/,
];

/**
 * Validates the API base URL. Release builds accept https:// only; dev builds additionally accept http:// for
 * localhost, the emulator loopback and private LAN addresses. Returns the URL without a trailing slash.
 */
export function resolveApiBaseUrl(raw: string | undefined, isDev: boolean): string {
  const value = raw?.trim();
  if (!value) throw new Error("EXPO_PUBLIC_API_BASE_URL is not set");

  const match = URL_PATTERN.exec(value);
  if (!match) throw new Error("EXPO_PUBLIC_API_BASE_URL is not a valid http(s) URL");
  const scheme = match[1]?.toLowerCase();
  const host = match[2] ?? "";

  if (scheme === "http") {
    if (!isDev) throw new Error("EXPO_PUBLIC_API_BASE_URL must use https:// in release builds");
    if (!PRIVATE_DEV_HOST.some((pattern) => pattern.test(host))) {
      throw new Error("http:// is only allowed for localhost or private LAN addresses in dev builds");
    }
  }
  return value.replace(/\/+$/, "");
}
