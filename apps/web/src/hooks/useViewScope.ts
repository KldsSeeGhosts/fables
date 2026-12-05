import { useLayoutEffect, useRef, useState } from "react";

export function useViewScope(key: string) {
  const [scope, setScope] = useState(() => ({ key }));
  if (scope.key !== key) setScope({ key });
  const committed = useRef<typeof scope | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Disarm async callbacks when their view is replaced or unmounted.
  useLayoutEffect(() => {
    committed.current = scope;
    return () => {
      committed.current = null;
    };
  }, [scope]);
  return { scope, isCurrent: () => committed.current === scope };
}
