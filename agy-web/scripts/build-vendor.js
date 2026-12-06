import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const rootDir = path.resolve(import.meta.dir, "..");
const outDir = path.join(rootDir, "public", "vendor");
const fontsOutDir = path.join(outDir, "fonts");

await rm(outDir, { recursive: true, force: true });
await mkdir(fontsOutDir, { recursive: true });

const buildResult = await Bun.build({
  entrypoints: [path.join(rootDir, "src", "vendor-entry.js")],
  outdir: outDir,
  naming: "libs.js",
  format: "esm",
  target: "browser",
  minify: true,
});

if (!buildResult.success) {
  for (const log of buildResult.logs) console.error(log);
  process.exit(1);
}

// Copy KaTeX stylesheet (trimmed to woff2-only font sources to keep repo light) and .woff2 fonts.
const katexDistDir = path.join(rootDir, "node_modules", "katex", "dist");
const katexCssRaw = await readFile(path.join(katexDistDir, "katex.min.css"), "utf8");
const katexCssTrimmed = katexCssRaw.replace(
  /src:url\((fonts\/[^)]+\.woff2)\) format\("woff2"\),url\([^)]+\.woff\) format\("woff"\),url\([^)]+\.ttf\) format\("truetype"\)/g,
  'src:url($1) format("woff2")',
);
await writeFile(path.join(outDir, "katex.min.css"), katexCssTrimmed, "utf8");

const fontFiles = await readdir(path.join(katexDistDir, "fonts"));
let woff2Count = 0;
for (const name of fontFiles) {
  if (!name.endsWith(".woff2")) continue;
  await copyFile(path.join(katexDistDir, "fonts", name), path.join(fontsOutDir, name));
  woff2Count++;
}

console.log(`Built agy-web/public/vendor/libs.js + katex.min.css + ${woff2Count} woff2 fonts.`);
