// Package version, read at runtime so it always matches package.json.
// Resolves from both src/ (tsx, tests) and dist/ (published build).
import { createRequire } from "node:module";

const pkg = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

export const VERSION: string = pkg.version;
