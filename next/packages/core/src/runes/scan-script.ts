/**
 * The fixed, read-only script that main runs in an isolated world of a LoLalytics build page (M-044).
 * It changes nothing in the DOM, sends no request, fires no page event and calls no page function; its last
 * expression (plain JSON) is the result. It works in jsdom and in Chromium (`checkVisibility` defaults to true).
 * A String.raw template, not Function.toString(): a bundler's transform would break the latter.
 */
export const LOLALYTICS_SCAN_SCRIPT: string = String.raw`
(() => {
  const ACTIVE_TAB_BG = "bg-[#3a7e93]";
  const HEADINGS = { "Primary Runes": "primary", "Secondary": "secondary", "Stat Mods": "shards", "Summoner Spells": "spells" };
  const KIND_OF_SECTION = { primary: "rune", secondary: "rune", shards: "statmod", spells: "spell" };
  const IMG_RE = /\/(rune|statmod|spell)\d*\/(\d{1,5})\.(?:webp|png|jpe?g)(?:[?#]|$)/;
  const LIMIT = 8;
  const visible = (el) => (typeof el.checkVisibility === "function" ? el.checkVisibility() : true);
  const nextElement = (n) => {
    let x = n.nextSibling;
    while (x && x.nodeType !== 1) x = x.nextSibling;
    return x;
  };
  const ownText = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.data).join("").trim();
  const cellOf = (img, kind) => {
    const m = IMG_RE.exec(img.getAttribute("src") || "");
    if (!m || m[1] !== kind) return null;
    const cs = getComputedStyle(img);
    const op = Number.parseFloat(cs.opacity);
    return {
      id: Number(m[2]),
      gray: img.classList.contains("grayscale"),
      filterGray: /grayscale\((?!0(?:%|\)))/.test(cs.filter || ""),
      opacity: Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1,
    };
  };
  const rowsOf = (column, kind) => {
    const rows = [];
    for (const row of Array.from(column.children)) {
      if (rows.length >= LIMIT) break;
      const cells = [];
      for (const img of Array.from(row.querySelectorAll("img"))) {
        const c = cellOf(img, kind);
        if (c && cells.length < LIMIT) cells.push(c);
      }
      if (cells.length) rows.push(cells);
    }
    return rows;
  };
  const sectionsOf = (block) => {
    const out = { primary: null, secondary: null, shards: null, spells: null };
    for (const el of Array.from(block.querySelectorAll("div"))) {
      const key = HEADINGS[ownText(el)];
      if (!key || out[key] !== null || !el.parentElement) continue;
      out[key] = rowsOf(el.parentElement, KIND_OF_SECTION[key]);
    }
    return out;
  };
  const scan = { v: 1, url: String(location.href).slice(0, 2048), markers: [], activeTabs: [], tabsFound: false, blocks: [] };
  const targets = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
  for (let n = walker.nextNode(); n && scan.markers.length < LIMIT; n = walker.nextNode()) {
    const m = /\bq:key=\S*:summary_(win|pick)\b/.exec(n.data);
    if (!m) continue;
    scan.markers.push(m[1]);
    const el = nextElement(n);
    if (el) targets.push({ via: "marker", build: m[1], el });
  }
  for (const win of Array.from(document.querySelectorAll('[data-type="win"]'))) {
    const p = win.parentElement;
    const kids = p ? Array.from(p.children) : [];
    if (kids.length !== 2 || kids[0] !== win || kids[1].getAttribute("data-type") !== "pick") continue;
    if (!/Build\s*$/.test(win.textContent || "") || !/Build\s*$/.test(kids[1].textContent || "")) continue;
    if (scan.tabsFound) { scan.activeTabs = ["win", "pick"]; break; } // a second build tab bar: ambiguous
    scan.tabsFound = true;
    for (const t of kids) if (t.classList.contains(ACTIVE_TAB_BG)) scan.activeTabs.push(t.getAttribute("data-type"));
    const after = nextElement(p);
    if (after && !targets.some((x) => x.el === after)) targets.push({ via: "after-tabs", build: null, el: after });
  }
  for (const t of targets.slice(0, 4)) scan.blocks.push({ via: t.via, build: t.build, visible: visible(t.el), ...sectionsOf(t.el) });
  return scan;
})()
`;
