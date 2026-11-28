import type { Meta, StoryObj } from "@storybook/react-vite";
import { runeResultMessage } from "@lol-viewer/core";
import { RUNE_RESULTS, scenes } from "../fixtures.ts";
import { Harness } from "../storyHelpers.tsx";
import { Toasts } from "./Toasts.tsx";

const meta = { title: "Components/Toasts", parameters: { layout: "centered" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every message of the Runes button (Rune import, M-043), as the toast the person sees. */
export const RuneMessages: Story = {
  render: () => (
    <Harness match={scenes.idle.match} height="auto" width={380}>
      <Toasts
        toasts={Object.values(RUNE_RESULTS).map((result, i) => ({ id: i + 1, ...runeResultMessage(result) }))}
        onDismiss={() => {}}
      />
    </Harness>
  ),
};
