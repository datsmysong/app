// Checks that public/_headers allows every inline script the web app runs:
// the SoundCloud bridge, and, given an export directory, each inline script
// of its HTML pages. Usage: npm run check:csp [-- <export directory>]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(import.meta.dirname, "..");
const { SOUNDCLOUD_BRIDGE_SCRIPT } = await import(
  pathToFileURL(join(root, "lib/soundcloud-widget-html.ts")).href
);

const headers = readFileSync(join(root, "public/_headers"), "utf8");
const scriptSrc = /script-src ([^;]+)/.exec(headers)?.[1].split(" ") ?? [];

const hashOf = (script) =>
  `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

// Hash → where the script was found.
const scripts = new Map([
  [hashOf(SOUNDCLOUD_BRIDGE_SCRIPT), "lib/soundcloud-widget-html.ts"],
]);

const exportDir = process.argv[2];
if (exportDir) {
  const pages = readdirSync(exportDir, { recursive: true }).filter((path) =>
    path.endsWith(".html")
  );
  for (const page of pages) {
    const html = readFileSync(join(exportDir, page), "utf8");
    for (const [, attributes, body] of html.matchAll(
      /<script([^>]*)>([\s\S]*?)<\/script>/g
    )) {
      if (!attributes.includes("src=")) scripts.set(hashOf(body), page);
    }
  }
}

const missing = [...scripts].filter(([hash]) => !scriptSrc.includes(hash));
for (const [hash, source] of missing) {
  console.error(`${source}: add ${hash} to script-src`);
}
if (missing.length > 0) process.exit(1);
console.log(
  `script-src allows the ${scripts.size} distinct inline scripts checked.`
);
