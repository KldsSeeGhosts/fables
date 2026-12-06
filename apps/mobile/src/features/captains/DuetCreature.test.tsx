import { duetAvatar, DUET_EMBLEM_ORDER } from "@t3tools/client-runtime/state/captain-palette";
import { CHORUS_EMBLEM_SVG, DUET_EMBLEM_SVG } from "@t3tools/client-runtime/state/night-sky";
import { CaptainId } from "@t3tools/contracts";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { DuetCreature } from "./DuetCreature";

vi.mock("react-native", () => ({
  View: ({ children, style }: { children?: ReactNode; style?: { opacity?: number } }) =>
    createElement("div", { "data-opacity": style?.opacity }, children),
}));
vi.mock("react-native-svg", () => ({
  SvgXml: ({ xml, width }: { xml: string; width: number }) =>
    createElement("svg-xml", { "data-xml": xml, "data-size": width }),
}));

const markup = (node: ReactNode) => renderToStaticMarkup(node);
const attr = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

it("draws every emblem from its static art", () => {
  for (const emblem of DUET_EMBLEM_ORDER) {
    const html = markup(
      <DuetCreature
        captain={{ id: CaptainId.make(emblem), avatar: duetAvatar(emblem) }}
        size={28}
      />,
    );
    expect(html).toContain(attr(DUET_EMBLEM_SVG[emblem]));
    expect(html).toContain('data-size="28"');
  }
});

it("draws Chorus as the night sky and greys it offline", () => {
  const html = markup(
    <DuetCreature
      captain={{
        id: CaptainId.make("chorus"),
        kind: "chorus",
        avatar: { preset: "circle", color: "orange" },
      }}
      size={56}
      state="offline"
    />,
  );
  expect(html).toContain(attr(CHORUS_EMBLEM_SVG.slice(0, CHORUS_EMBLEM_SVG.indexOf("#2c2459"))));
  expect(html).not.toContain("#2c2459");
  expect(html).toContain("#2a2a2a");
  expect(html).toContain('data-opacity="0.55"');
});
