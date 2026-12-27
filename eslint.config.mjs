import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    // Global: files no rule looks at.
    ignores: [
      "node_modules/**",
      ".next/**",
      "build/**",
      "dist/**",
      "app/routeTree.gen.ts",
      "convex/_generated/**",
      "coverage/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Hooks called after an early return crash the page on its next render.
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      // A missing dependency leaves an effect or callback working with old values.
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    rules: {
      "no-undef": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["*/_generated/server"],
              importNames: ["mutation", "internalMutation", "action"],
              message:
                "Import mutation and action builders from convex/functions.ts so search triggers run and API keys stay inside their scopes.",
            },
          ],
        },
      ],
    },
  },
);
