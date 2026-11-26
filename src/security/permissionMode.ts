import type { PermissionMode } from "../agent/types";

export type PermissionDecisionLike = {
  action: "allow" | "confirm" | "refuse";
  reason: string;
  classification?: string;
  warning?: string;
};

/**
 * Apply the user's permission mode to a policy decision.
 *
 * - safe  : even "allow" decisions become "confirm"
 * - normal: pass through unchanged
 * - super : auto-approve only workspace-scoped "write" confirmations (builds,
 *           installs, local file mutations). Commands classified as "system"
 *           (machine-wide/irreversible), "destructive", or "unknown" always
 *           require explicit user confirmation, even in super mode.
 */
export function applyPermissionMode<T extends PermissionDecisionLike>(decision: T, mode: PermissionMode): T {
  if (decision.action === "refuse" || mode === "normal") return decision;

  if (mode === "safe" && decision.action === "allow") {
    return { ...decision, action: "confirm", reason: `Safe mode requires confirmation: ${decision.reason}` };
  }

  if (mode === "super" && decision.action === "confirm") {
    // Only provably read-only or workspace-scoped writes are auto-approved;
    // anything system-level, destructive, or unrecognised stays behind
    // confirmation.
    if (decision.classification !== "write" && decision.classification !== "read") return decision;
    return { ...decision, action: "allow", reason: `Super mode auto-approved: ${decision.reason}` };
  }

  return decision;
}
