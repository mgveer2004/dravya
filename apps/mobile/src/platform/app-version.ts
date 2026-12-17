import Constants from "expo-constants";
import * as Application from "expo-application";
import packageJson from "../../package.json";
import { resolveAppVersion } from "../utils/app-version";

/**
 * The version Profile shows and DLP incidents carry: app.json `expo.version` (via expo-constants), then the installed
 * binary's versionName, then apps/mobile/package.json. Null only if every source is missing or a placeholder.
 */
export const appVersion: string | null = resolveAppVersion([
  Constants.expoConfig?.version,
  Application.nativeApplicationVersion,
  packageJson.version,
]);
