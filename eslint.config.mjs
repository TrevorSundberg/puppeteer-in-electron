import {defineConfig, globalIgnores} from "eslint/config";
import eslint from "@eslint/js";
import stylistic from "@stylistic/eslint-plugin";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["bin", "bin-test"]),
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: {globals: {console: "readonly", process: "readonly"}}
  },
  {
    linterOptions: {reportUnusedDisableDirectives: "error"},
    plugins: {"@stylistic": stylistic},
    rules: {
      "@typescript-eslint/no-explicit-any": "off",

      "@stylistic/indent": ["error", 2],
      "@stylistic/max-len": ["error", 120],
      "@stylistic/no-extra-parens": ["error"],
      "@stylistic/padded-blocks": ["error", "never"],
      "@stylistic/quote-props": ["error", "consistent-as-needed"],

      "max-lines-per-function": ["error", 200],
      "max-params": ["error", 6],
      "max-statements": ["error", 100]
    }
  }
);
