import { includeIgnoreFile } from "@eslint/config-helpers"
import js from "@eslint/js"
import prettier from "eslint-config-prettier"
import { defineConfig } from "eslint/config"
import path from "node:path"
import tseslint from "typescript-eslint"

export default defineConfig([
  // Skills that other tools write into skills/ are gitignored; lint only what this repo owns.
  includeIgnoreFile(path.join(import.meta.dirname, ".gitignore"), { gitignoreResolution: true }),
  {
    ignores: [
      ".git/**",
      ".claude/worktrees/**",
      ".worktrees/**",
      "node_modules/**",
      ".github/**",
      "**/*.min.*",
      // The registered alias links to the TypeScript source linted below.
      "claude/hooks/block-protected-terms.mjs",
      "**/*.lock",
      "bun.lockb",
      "skills/.system/**",
      "skills/projects/**",
      "skills/**/scripts/**/*.ts",
      "!skills/bot-self-improve/scripts/**/*.ts",
      // Third-party skill kept byte-identical to upstream (see .prettierignore).
      "skills/extract-taste/**",
    ],
  },
  {
    files: ["**/*.{js,mjs,cjs,ts,mts,cts}"],
    ...js.configs.recommended,
  },
  {
    files: ["bots/**/*.ts", "skills/bot-self-improve/**/*.ts"],
    extends: [tseslint.configs.recommended],
  },
  { files: ["claude/hooks/block-protected-terms.ts"], extends: [tseslint.configs.recommended] },
  {
    // Skill scripts are Node CLIs. `document` and `Event` are here because Playwright
    // `page.evaluate(() => ...)` callbacks are serialised and run in the browser.
    files: ["skills/**/scripts/**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        AbortSignal: "readonly",
        Buffer: "readonly",
        Event: "readonly",
        URL: "readonly",
        console: "readonly",
        document: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly",
        window: "readonly",
      },
    },
  },
  {
    // Repository scripts are Bun CLIs.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
      },
    },
  },
  {
    // The A/B harness is a Node CLI.
    files: ["ab/**/*.mjs"],
    languageOptions: {
      globals: {
        URL: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        process: "readonly",
        setTimeout: "readonly",
      },
    },
  },
  prettier,
])
