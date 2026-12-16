import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  { ignores: ["dist", "coverage", ".agents", ".claude"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      // stdout is the JSON-RPC channel in stdio mode; log to stderr only.
      "no-console": ["error", { allow: ["error", "warn"] }],
    },
  },
);
