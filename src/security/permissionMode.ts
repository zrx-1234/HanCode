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
 * - super : auto-approve everything except machine-level or irreversible
 *           operations ("system" / "destructive"). Writes, unknown commands,
 *           and complex shell syntax run without asking — the hard refusal
 *           layer (deny rules, path boundaries, nested/inline execution) still
 *           blocks outright. Super mode is "don't disturb unless it can break
 *           the computer".
 */
export function applyPermissionMode<T extends PermissionDecisionLike>(decision: T, mode: PermissionMode): T {
  if (decision.action === "refuse" || mode === "normal") return decision;

  if (mode === "safe" && decision.action === "allow") {
    return { ...decision, action: "confirm", reason: `Safe mode requires confirmation: ${decision.reason}` };
  }

  if (mode === "super" && decision.action === "confirm") {
    // Only machine-level or irreversible classifications still ask; anything
    // else (write/unknown/read) is auto-approved. Path safety stays enforced
    // upstream as refusals, so auto-approved commands remain workspace-bound.
    if (decision.classification === "system" || decision.classification === "destructive") return decision;
    return { ...decision, action: "allow", reason: `Super mode auto-approved: ${decision.reason}` };
  }

  return decision;
}
