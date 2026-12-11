/** Server integration status. Carries variable NAMES and states only, never values. */
export type IntegrationState = "connected" | "not_configured" | "failed" | "untested";

export interface IntegrationDto {
  id: string;
  name: string;
  /** What stops working without it. */
  usedFor: string;
  state: IntegrationState;
  /** Why it failed, or what to know. Never contains a key. */
  detail: string | null;
  variables: { name: string; set: boolean; optional: boolean }[];
  /** Where to get the missing values. */
  help: string;
  /** False when the provider has no free, side-effect-free check. */
  testable: boolean;
  checkedAt: string | null;
}
