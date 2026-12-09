import { T } from "gt-react";
import { useState } from "react";

import {
  canChooseCustomFrontend,
  chooseCustomFrontend,
  isCustomFrontendActive,
  restoreBundledFrontend,
} from "~/state/customFrontend";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/**
 * Desktop-only entry to the custom frontend picker for windows whose menu bar is hidden.
 * The picker still asks the user to trust and use the chosen frontend.
 */
export function CustomFrontendSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const [busy, setBusy] = useState(false);
  if (!canChooseCustomFrontend()) return null;

  const run = (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void action()
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };

  return (
    <SettingsRow
      {...searchableSetting("custom-frontend")}
      description={<T>Load the Fables interface from a development server or build folder.</T>}
      control={
        <div className="flex gap-2">
          {isCustomFrontendActive() ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => run(restoreBundledFrontend)}
            >
              <T>Restore</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => chooseCustomFrontend())}
          >
            <T>Choose…</T>
          </Button>
        </div>
      }
    />
  );
}
