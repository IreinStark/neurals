#!/usr/bin/env node
/**
 * Builds the Neural Style Studio front end into public/studio/ (generated, git-ignored):
 *   studio/index.html               ← web/studio/index.html (the designer's page, plugged in)
 *   studio/engine.js                ← src/studio/engine.ts            (window.NS)
 *   studio/style-preview-worker.js  ← src/workers/style-preview-worker.ts (module worker)
 *   studio/ort/*.wasm               ← onnxruntime-web runtime binaries
 *   studio/tailwind.css, fonts.css, fonts/  ← compiled Tailwind 3 + local fonts, so the studio works offline
 * Runs automatically before `npm run dev` and `npm run build`.
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "studio");
mkdirSync(join(out, "ort"), { recursive: true });

// Public OAuth client ID: env var first, else the file Django also reads.
const idFile = join(root, "..", "backend", "google_client_id.txt");
const googleClientId = (
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || (existsSync(idFile) ? readFileSync(idFile, "utf8") : "")
).replace(/^\uFEFF/, "").trim();

const common = {
  define: { __GOOGLE_CLIENT_ID__: JSON.stringify(googleClientId) },
  bundle: true,
  minify: true,
  sourcemap: true,
  target: ["es2022"],
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "warning",
  legalComments: "none",
};

await Promise.all([
  build({ ...common, entryPoints: [join(root, "src/studio/engine.ts")], outfile: join(out, "engine.js"), format: "iife" }),
  build({
    ...common,
    entryPoints: [join(root, "src/workers/style-preview-worker.ts")],
    outfile: join(out, "style-preview-worker.js"),
    format: "esm",
  }),
]);

copyFileSync(join(root, "studio", "index.html"), join(out, "index.html"));
const offline = bundleOfflineAssets();

const ortDist = join(root, "node_modules", "onnxruntime-web", "dist");
let copied = 0;
for (const f of readdirSync(ortDist)) {
  // runtime binaries + their JS glue (loaded on demand by the bundled runtime)
  if (!/^ort-wasm.*\.(wasm|mjs)$/.test(f)) continue;
  const to = join(out, "ort", f);
  if (existsSync(to) && statSync(to).size === statSync(join(ortDist, f)).size) continue;
  copyFileSync(join(ortDist, f), to);
  copied++;
}
console.log(
  `[build-studio] engine + worker built, index.html copied, ${copied} ORT runtime file(s) updated, ` +
    (offline ? "Tailwind + fonts bundled (works offline)" : "using Tailwind/font CDNs (offline bundle unavailable)"),
);

/**
 * The designer's page loads Tailwind's Play CDN and Google Fonts at runtime, so without internet the studio loses
 * all styling. Compile the same Tailwind 3 config ahead of time, copy the fonts in, and point the served copy of
 * index.html at those local files. The source page in web/studio/ keeps its CDN tags (it stays the design's copy).
 * If any piece is missing, the served page keeps the CDN tags, so nothing breaks.
 */
function bundleOfflineAssets() {
  const req = createRequire(import.meta.url);
  const pageFile = join(out, "index.html");
  let html = readFileSync(pageFile, "utf8");
  const CDN_TW = '<script src="https://cdn.tailwindcss.com/3.4.17"></script>';
  const fontLinks = html.match(/<link href="https:\/\/fonts\.googleapis\.com\/[^"]+" rel="stylesheet">/g) ?? [];
  const cfg = html.match(/tailwind\.config=(\{.*?\})<\/script>/s)?.[1];
  if (!html.includes(CDN_TW) || fontLinks.length !== 2 || !cfg) {
    console.warn("[build-studio] studio page no longer matches the expected CDN tags; leaving them as they are");
    return false;
  }
  let twCli, outfitDir, playfairDir, symbolsDir;
  try {
    twCli = join(dirname(req.resolve("tailwindcss-v3/package.json")), "lib", "cli.js");
    outfitDir = join(dirname(req.resolve("@fontsource/outfit/package.json")), "files");
    playfairDir = join(dirname(req.resolve("@fontsource/playfair-display/package.json")), "files");
    symbolsDir = dirname(req.resolve("material-symbols/package.json"));
  } catch {
    console.warn("[build-studio] run `npm install` to bundle Tailwind and fonts for offline use");
    return false;
  }

  // 1) Tailwind: the page's own inline config, scanning the page itself
  const tmp = mkdtempSync(join(tmpdir(), "studio-tw-"));
  try {
    writeFileSync(join(tmp, "tailwind.config.cjs"),
      `module.exports={content:[${JSON.stringify(join(root, "studio", "index.html"))}],${cfg.slice(1)};`);
    writeFileSync(join(tmp, "in.css"), "@tailwind base;@tailwind components;@tailwind utilities;");
    execFileSync(process.execPath, [twCli, "-c", join(tmp, "tailwind.config.cjs"), "-i", join(tmp, "in.css"),
      "-o", join(out, "tailwind.css"), "--minify"], { stdio: "pipe" });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 2) fonts: Outfit 300–800, Playfair Display 600–800, Material Symbols Outlined (variable)
  const fontsOut = join(out, "fonts");
  mkdirSync(fontsOut, { recursive: true });
  const faces = [];
  const face = (family, dir, file, weight) => {
    copyFileSync(join(dir, file), join(fontsOut, file));
    faces.push(`@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(fonts/${file}) format('woff2')}`);
  };
  for (const w of [300, 400, 500, 600, 700, 800]) face("Outfit", outfitDir, `outfit-latin-${w}-normal.woff2`, w);
  for (const w of [600, 700, 800]) face("Playfair Display", playfairDir, `playfair-display-latin-${w}-normal.woff2`, w);
  const symbolsCss = readFileSync(join(symbolsDir, "outlined.css"), "utf8")
    .replace(/url\((["']?)\.\/material-symbols-outlined\.woff2\1\)/g, "url(fonts/material-symbols-outlined.woff2)");
  copyFileSync(join(symbolsDir, "material-symbols-outlined.woff2"), join(fontsOut, "material-symbols-outlined.woff2"));
  writeFileSync(join(out, "fonts.css"), faces.join("\n") + "\n" + symbolsCss);

  // 3) served page: local stylesheets instead of the CDNs. The Play CDN injects its CSS at the end of <head>,
  //    after the page's own <style>, so the compiled sheet goes there too and the cascade order is unchanged.
  html = html.replace(fontLinks[0], '<link href="/studio/fonts.css" rel="stylesheet">').replace(fontLinks[1], "");
  html = html.replace(CDN_TW, "<script>window.tailwind=window.tailwind||{}</script>");
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://neurals-mauve.vercel.app").replace(/\/$/, "");
  html = html.replaceAll("__SITE_URL__", siteUrl); // share previews need whole addresses; same default as src/lib/site.ts
  html = html.replace("</head>", '<link href="/studio/tailwind.css" rel="stylesheet"></head>');
  writeFileSync(pageFile, html);
  return true;
}
