/** The toast after pressing Runes (M-044). Fixed wording; names come from the generated rune and champion data. */
import type { RuneApplyResult, RuneBuildTab } from "@lol-viewer/protocol";
import { getChampion } from "../champions.ts";
import { perkName, spellName, styleName } from "./data.ts";
import { BUILD_LABEL, RUNE_REASON_TEXT } from "./readiness.ts";

export type RuneMessage = { kind: "info" | "success" | "warn"; text: string };

const TAB_NAME: Record<RuneBuildTab, string> = { win: "Highest Win Build", pick: "Most Common Build" };
const championName = (id: number | undefined): string => (id === undefined ? "?" : (getChampion(id)?.name ?? `#${id}`));

const AFTER_DELETE_NO_ANSWER = "The LoL Viewer page was removed and the new one may or may not have been created. Check your rune page.";
const AFTER_DELETE_HTTP = "The LoL Viewer page was removed; it will be created on the next apply.";

/** The fixed text of a page or build reason, with its blanks filled (what the row's popover says). */
function pageReasonText(r: Extract<RuneApplyResult, { status: "error" }>): string {
  const code = r.pageReason ?? "state-not-found";
  const d = r.detail;
  return RUNE_REASON_TEXT[code].text
    .replaceAll("{Build}", r.build ? BUILD_LABEL[r.build] : "This")
    .replace(
      "{why}",
      d?.startsWith("http-") ? `HTTP ${d.slice(5)}` : d === "too-large" ? "too large" : d === "not-html" ? "not a web page" : "no answer",
    )
    .replace("{what}", d === "lane" ? "lane" : d === "champion" ? "champion" : "page");
}

export function runeResultMessage(result: RuneApplyResult): RuneMessage {
  if (result.status === "applied") {
    const { runes, spells } = result;
    const tab = TAB_NAME[result.build];
    const r = `${perkName(runes.keystoneId)} + ${styleName(runes.subStyleId)}`;
    if ("spellIds" in spells) {
      const s = `${spellName(spells.spellIds[0])} + ${spellName(spells.spellIds[1])}`;
      if (runes.status === "unchanged" && spells.status === "unchanged") return { kind: "info", text: `Already set: ${r}, ${s}` };
      return { kind: "success", text: `Applied ${tab}: ${r}, ${s}` };
    }
    if ("reason" in spells) {
      if (runes.status === "unchanged") return { kind: "info", text: `Already set: ${r}. Summoner spells can only be set in champ select.` };
      return { kind: "success", text: `Applied ${tab} runes: ${r}. Summoner spells can only be set in champ select.` };
    }
    const why =
      spells.error === "game-in-progress"
        ? "a game is starting."
        : spells.error === "lcu-rejected"
          ? `the League Client refused (HTTP ${spells.httpStatus ?? "?"}).`
          : spells.noAnswer
            ? "the League Client did not answer in time (they may have been set, check the game)."
            : "the League Client did not answer.";
    return { kind: "warn", text: `Applied ${tab} runes: ${r}. Summoner spells were not set: ${why}` };
  }

  const warn = (text: string): RuneMessage => ({ kind: "warn", text });
  switch (result.error) {
    case "disabled":
      return warn("Rune import is off. Turn it on in Settings > Rune import.");
    case "busy":
      return warn("Already applying runes. Wait a moment.");
    case "not-connected":
      return warn("Connect to the League Client first.");
    case "no-view":
      return warn("The page is not open any more.");
    case "not-build-page":
      return warn("Open a LoLalytics build page first.");
    case "page-not-ready":
      return warn(`${pageReasonText(result)} Nothing was changed.`);
    case "champion-mismatch":
      return warn(
        `This page is for ${championName(result.pageChampionId)}, but your champion is ${championName(result.myChampionId)}. Nothing was changed.`,
      );
    case "game-in-progress":
      return warn(
        result.afterDelete
          ? "A game started while applying: the LoL Viewer rune page was removed and not created again. It will be created on the next apply."
          : "Not available during a game. Nothing was changed.",
      );
    case "pages-full":
      return warn(RUNE_REASON_TEXT["pages-full"].text);
    case "lcu-rejected":
      return warn(
        `The League Client refused the rune page (HTTP ${result.httpStatus ?? "?"}). ${result.afterDelete ? AFTER_DELETE_HTTP : "Nothing was changed."}`,
      );
    case "lcu-unavailable":
      if (result.noAnswer) {
        // The request was sent: it may have been applied.
        return warn(
          `The League Client did not answer in time. ${result.afterDelete ? AFTER_DELETE_NO_ANSWER : "The change may have been applied. Check your rune page."}`,
        );
      }
      return warn(`The League Client did not answer. ${result.afterDelete ? AFTER_DELETE_HTTP : "Nothing was changed."}`);
  }
}
