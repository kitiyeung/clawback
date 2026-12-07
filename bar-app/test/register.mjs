// Lets Node's test runner load the app's TypeScript as Vite does, with no extra dependency:
// Node strips the types itself (Node 24, or 22.18+); this hook adds what Vite resolves for us:
// extensionless relative imports (`./debrief` -> `./debrief.ts`), the `@shared/*` alias, and JSON imports
// without an import attribute. It also defines the build-time global `__BUSY_ADDR__`.
import { register } from "node:module";

globalThis.__BUSY_ADDR__ = "localhost";

register(
  "data:text/javascript," +
    encodeURIComponent(`
const SHARED = ${JSON.stringify(new URL("../shared/", import.meta.url).href)};
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@shared/")) specifier = SHARED + specifier.slice(8);
  const local = specifier.startsWith(".") || specifier.startsWith("file:");
  if (local && !/\\.[a-z]+$/i.test(specifier)) {
    try {
      return await next(specifier + ".ts", context);
    } catch {}
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.endsWith(".json")) {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL(url), "utf8");
    return { format: "module", source: "export default " + text, shortCircuit: true };
  }
  return next(url, context);
}
`),
);
