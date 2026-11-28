/**
 * Build the committed LoLalytics fixture (M-043 design 8.4) from a saved page.
 *
 *   pnpm lolalytics-fixture <saved.html> <out.html>
 *
 * Writes <out.html> (the build tabs and the summary box only, without scripts, svg, on:* and srcset) and
 * <out>.scan.json next to it (what LOLALYTICS_SCAN_SCRIPT returns for it). The input is untrusted third-party HTML:
 * it is only parsed (jsdom with scripts off), never executed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { scanHtml } from "../src/runes/test-helpers.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: pnpm lolalytics-fixture <saved.html> <out.html>");
  process.exit(2);
}

const dom = new JSDOM(readFileSync(input, "utf8"));
const doc = dom.window.document;

// 1. the build tab pair (design 8.2), the summary comment and the box after it
let tabs: Element | null = null;
for (const win of Array.from(doc.querySelectorAll('[data-type="win"]'))) {
  const p = win.parentElement;
  const kids = p ? Array.from(p.children) : [];
  if (kids.length === 2 && kids[0] === win && kids[1]!.getAttribute("data-type") === "pick" && /Build\s*$/.test(win.textContent ?? "")) {
    tabs = p;
    break;
  }
}
let marker: Comment | null = null;
const walker = doc.createTreeWalker(doc.body, 128 /* SHOW_COMMENT */);
for (let n = walker.nextNode(); n; n = walker.nextNode()) {
  if (/\bq:key=\S*:summary_(win|pick)\b/.test((n as Comment).data)) {
    marker = n as Comment;
    break;
  }
}
let summary: Element | null = null;
for (let x = marker?.nextSibling ?? null; x; x = x.nextSibling) {
  if (x.nodeType === 1) {
    summary = x as Element;
    break;
  }
}
if (!tabs || !marker || !summary) {
  console.error(`not found: ${[!tabs && "build tabs", !marker && "summary comment", !summary && "summary box"].filter(Boolean).join(", ")}`);
  process.exit(1);
}

// 2. strip what a fixture does not need
for (const el of [tabs, summary]) {
  for (const x of Array.from(el.querySelectorAll("script, q\\:template, svg"))) x.remove();
  for (const x of [el, ...Array.from(el.querySelectorAll("*"))]) {
    for (const a of Array.from(x.attributes)) if (a.name.startsWith("on:") || a.name === "srcset") x.removeAttribute(a.name);
  }
}

// 3. write
const title = doc.title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "https://lolalytics.com/lol/aatrox/build/";
const html =
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="canonical" href="${canonical.replace(/"/g, "&quot;")}"></head>` +
  `<body><div class="m-auto">${tabs.outerHTML}<!--${marker.data}-->${summary.outerHTML}</div></body></html>`;
writeFileSync(output, html);

// 4. the scan result for it (Storybook reads this in the browser)
const scanPath = output.replace(/\.html?$/, "") + ".scan.json";
writeFileSync(scanPath, JSON.stringify(scanHtml(html, "https://lolalytics.com/lol/aatrox/build/"), null, 2) + "\n");
console.log(`${output}: ${html.length} bytes, ${(html.match(/<img /g) ?? []).length} images; ${scanPath}`);
