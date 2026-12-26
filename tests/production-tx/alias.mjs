// Lets node load the route files directly: "@/x" -> <repo>/src/x(.ts).  Use:  node --import ./tests/production-tx/alias.mjs --test ...
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(src, specifier.slice(2));
      const file = [base, base + ".ts", base + ".tsx", path.join(base, "index.ts")].find((f) => existsSync(f) && !f.endsWith(path.sep));
      if (file) return nextResolve(pathToFileURL(file).href, context);
    }
    // files under src import their neighbours without ".ts" (the Next way)
    if (specifier.startsWith(".") && !path.extname(specifier) && context.parentURL && context.parentURL.startsWith("file:")) {
      const file = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier) + ".ts";
      if (file.startsWith(src) && existsSync(file)) return nextResolve(pathToFileURL(file).href, context);
    }
    return nextResolve(specifier, context);
  },
});
