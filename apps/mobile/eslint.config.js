const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*", ".expo/*", "android/*", "ios/*"],
  },
  {
    // eslint-plugin-react's "detect" mode calls context.getFilename(), which ESLint 10 removed.
    settings: { react: { version: "19.3" } },
    rules: {
      "no-console": "error",
    },
  },
]);
