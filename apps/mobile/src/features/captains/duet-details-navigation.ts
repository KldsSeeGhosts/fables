import { createContext, use } from "react";

export const DuetDetailsLeaveContext = createContext<((then: () => void) => void) | null>(null);

export function useLeaveDuetDetails() {
  return use(DuetDetailsLeaveContext);
}
