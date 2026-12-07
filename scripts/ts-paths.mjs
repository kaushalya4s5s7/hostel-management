/**
 * Lets the command-line scripts (`pnpm db:seed-demo`, `pnpm platform:grant`) run the app's own
 * TypeScript services with plain Node (type stripping, Node 24), without another dependency:
 *
 *   node --import ./scripts/ts-paths.mjs scripts/seed-demo.ts
 *
 * Node resolves neither the `@/` alias (tsconfig `paths`) nor the extensionless relative imports
 * the bundler-style source uses; this in-thread hook maps both to the `.ts` file. `server-only`
 * is a marker for the bundler: a script is server code, so it resolves to an empty module. A
 * JSON import without an import attribute (the bundler's habit) is loaded as JSON.
 */
import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = new URL("../", import.meta.url).href;
const SRC = new URL("../src/", import.meta.url);
const EMPTY = "data:text/javascript,export {};";
const CANDIDATES = [".ts", ".tsx", "/index.ts"];

/** The file a source import means: the path itself if it is a file, else with an extension. */
function sourceFile(href) {
  const path = fileURLToPath(href);
  if (existsSync(path) && statSync(path).isFile()) return href;
  for (const suffix of CANDIDATES) {
    if (existsSync(path + suffix)) return pathToFileURL(path + suffix).href;
  }
  return href;
}

function resolved(url) {
  return url.endsWith(".json")
    ? { url, importAttributes: { type: "json" }, shortCircuit: true }
    : { url, shortCircuit: true };
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: EMPTY, shortCircuit: true };
    if (specifier.startsWith("@/"))
      return resolved(sourceFile(new URL(specifier.slice(2), SRC).href));
    const own =
      context.parentURL?.startsWith(ROOT) && !context.parentURL.includes("/node_modules/");
    if (own && (specifier.startsWith("./") || specifier.startsWith("../"))) {
      const target = new URL(specifier, context.parentURL);
      if (target.protocol === "file:") return resolved(sourceFile(target.href));
    }
    if (!own) return nextResolve(specifier, context);
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      // A package without an exports map, imported by an extensionless subpath (next/headers).
      if (error?.code !== "ERR_MODULE_NOT_FOUND" || !/^[@\w][^:]*\/[^.]+$/.test(specifier)) {
        throw error;
      }
      return nextResolve(`${specifier}.js`, context);
    }
  },
});
