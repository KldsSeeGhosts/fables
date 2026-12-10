import { use, type ReactNode } from "react";
import { ScopedVariables } from "uniwind";

import { DuetColumnSkyContext } from "./DuetSidebarSky";
import { useDuetSkyTokens } from "./useDuetTokens";

/**
 * Whether a workspace tab page sits on its column's sky. Such a page leaves its own fill clear
 * so the sky runs under it in one piece, and wraps itself in `DuetSkyInk`.
 */
export function useOnColumnSky() {
  return use(DuetColumnSkyContext);
}

/**
 * The theme's muted ink drops under 4.5:1 on the sky, so a page drawn on it takes the Duet
 * home's sky ink instead, held at 4.5:1 there and on the grouped cards above it.
 */
export function DuetSkyInk(props: { readonly children: ReactNode }) {
  const tokens = useDuetSkyTokens();
  return (
    <ScopedVariables
      variables={{
        "--color-foreground-muted": tokens.muted,
        "--color-foreground-secondary": tokens.meta,
        "--color-foreground-tertiary": tokens.muted,
        "--color-icon-muted": tokens.icon,
        "--color-icon-subtle": tokens.icon,
      }}
    >
      {props.children}
    </ScopedVariables>
  );
}
