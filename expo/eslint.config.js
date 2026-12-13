const { defineConfig, globalIgnores } = require("eslint/config");
const universeNative = require("eslint-config-universe/flat/native");
const globals = require("globals");

module.exports = defineConfig([
  globalIgnores([".expo/", "dist/", "web-build/", "expo-env.d.ts"]),
  universeNative,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      quotes: ["error", "double"],
      // React Compiler rules that eslint-plugin-react-hooks 7 turned on: the
      // existing code predates them, so they warn until it is migrated.
      "react-hooks/immutability": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/set-state-in-effect": "warn",
    },
  },
]);
