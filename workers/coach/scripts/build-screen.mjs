import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const coach = new URL("../", import.meta.url);
const SLOT = "<!-- screen script -->";

/** zod, which the MCP Apps SDK validates messages with, bundles every language's error messages. The screen only needs English. */
const englishOnlyZod = {
  name: "english-only-zod",
  setup(build) {
    build.onResolve({ filter: /\/locales\/index\.js$/ }, ({ path, resolveDir }) =>
      resolveDir.includes(`${"/"}zod${"/"}`) ? { path: join(resolveDir, path), namespace: "zod-locales" } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "zod-locales" }, ({ path }) => ({
      contents: `export { default as en } from ${JSON.stringify(join(dirname(path), "en.js"))};`,
      resolveDir: dirname(path),
    }));
  },
};

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("screen/main.ts", coach))],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  legalComments: "none",
  plugins: [englishOnlyZod],
  write: false,
});
const script = outputFiles[0].text.replaceAll("</script", "<\\/script");
const template = await readFile(new URL("screen/index.html", coach), "utf8");
if (!template.includes(SLOT)) throw new Error(`screen/index.html has no ${SLOT}`);
const html = template.replace(SLOT, () => `<script>${script}</script>`);

await writeFile(
  new URL("src/mcp/screen-html.generated.ts", coach),
  `// Built from screen/ by scripts/build-screen.mjs, which test, typecheck, dev and deploy all run first.\nexport const SCREEN_HTML = ${JSON.stringify(html)};\n`,
);
console.log(`Built the workout screen: ${Math.round(html.length / 1024)} KB`);
