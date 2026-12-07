const { withMainActivity } = require("expo/config-plugins");

/**
 * Sets WindowManager.LayoutParams.FLAG_SECURE on MainActivity in onCreate, so screenshots, screen recordings and the
 * Recents thumbnail are blank from cold start (before JS loads and expo-screen-capture can apply it).
 */
const MARKER = "// @dravya/flag-secure";

function addKotlin(src) {
  let out = src;
  if (!out.includes("import android.view.WindowManager")) {
    out = out.replace(/^(package [^\n]+\n)/m, "$1\nimport android.view.WindowManager\n");
  }
  return out.replace(
    /(super\.onCreate\([^)]*\)[ \t]*;?)/,
    `$1\n    ${MARKER}\n    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)`,
  );
}

function addJava(src) {
  let out = src;
  if (!out.includes("import android.view.WindowManager;")) {
    out = out.replace(/^(package [^\n]+;\n)/m, "$1\nimport android.view.WindowManager;\n");
  }
  return out.replace(
    /(super\.onCreate\([^)]*\);)/,
    `$1\n    ${MARKER}\n    getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);`,
  );
}

module.exports = function withAndroidFlagSecure(config) {
  return withMainActivity(config, (cfg) => {
    const { contents, language } = cfg.modResults;
    if (contents.includes(MARKER)) return cfg;

    const next = language === "java" ? addJava(contents) : addKotlin(contents);
    if (!next.includes(MARKER)) {
      throw new Error("with-android-flag-secure: could not find super.onCreate(...) in MainActivity to apply FLAG_SECURE");
    }
    cfg.modResults.contents = next;
    return cfg;
  });
};
