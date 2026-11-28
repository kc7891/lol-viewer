/**
 * Helpers for the unit tests and the Electron E2E (M-043): read a saved LoLalytics page with jsdom the way the app reads
 * a live one. NOT exported from the package index (jsdom is a dev dependency); import this file by path from tests.
 */
import { JSDOM } from "jsdom";
import { LOLALYTICS_SCAN_SCRIPT } from "./scan-script.ts";

/** Run LOLALYTICS_SCAN_SCRIPT on `html` (scripts of the page never run: runScripts "outside-only") and return its JSON. */
export function scanHtml(html: string, url: string): unknown {
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  try {
    return JSON.parse(JSON.stringify(dom.window.eval(LOLALYTICS_SCAN_SCRIPT)));
  } finally {
    dom.window.close();
  }
}

/**
 * Run inside the page: makes the DOM look as if "Most Common Build" were open (what the real page is expected to do on a click;
 * see the design 8.4 and 14): the summary comment becomes summary_pick, the two tabs swap their colors, the second primary row
 * selects 9101 instead of 9111, and the second spell is Teleport (12) instead of Ignite (14).
 */
export const PICK_MUTATION_SCRIPT = String.raw`(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) n.data = n.data.replace(/summary_win\b/, "summary_pick");
  const win = document.querySelector('[data-type="win"]');
  const pick = document.querySelector('[data-type="pick"]');
  if (win && pick) {
    win.classList.replace("bg-[#3a7e93]", "bg-[#214753]");
    pick.classList.replace("bg-[#214753]", "bg-[#3a7e93]");
  }
  const byRune = (id) => document.querySelector('img[src*="/rune"][src*="/' + id + '.webp"]');
  const off = byRune(9111);
  const on = byRune(9101);
  if (off) off.classList.add("grayscale", "opacity-70");
  if (on) on.classList.remove("grayscale", "opacity-70");
  const spell = document.querySelector('img[src*="/spell"][src*="/14.webp"]');
  if (spell) {
    spell.setAttribute("src", spell.getAttribute("src").replace("/14.webp", "/12.webp"));
    spell.setAttribute("alt", "Teleport");
  }
})()`;

/** The page as it looks after PICK_MUTATION_SCRIPT ran. */
export function toPickVariant(html: string): string {
  const dom = new JSDOM(html, { url: "https://lolalytics.com/lol/aatrox/build/", runScripts: "outside-only" });
  try {
    dom.window.eval(PICK_MUTATION_SCRIPT);
    return dom.serialize();
  } finally {
    dom.window.close();
  }
}

/** The page without the summary box (the element after the summary comment): a layout that "changed" (reason summary-not-found). */
export function withoutSummary(html: string): string {
  const dom = new JSDOM(html, { url: "https://lolalytics.com/lol/aatrox/build/", runScripts: "outside-only" });
  try {
    const walker = dom.window.document.createTreeWalker(dom.window.document.body, 128 /* SHOW_COMMENT */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!/\bq:key=\S*:summary_(win|pick)\b/.test((n as Comment).data)) continue;
      let el = n.nextSibling;
      while (el && el.nodeType !== 1) el = el.nextSibling;
      el?.remove();
    }
    return dom.serialize();
  } finally {
    dom.window.close();
  }
}
