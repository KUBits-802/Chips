import { formatChips, toast } from "#lib/ui/index.ts";

export type ClaimCelebration = { amount: number; streak: number };

/**
 * The celebration shown when a Daily reward is claimed. Today: the gold toast.
 * HOOK for the live 3D chip flip (DESIGN.md): replace the body with the 3D scene
 * (play it, fall back to this toast under reduced motion). Callers do not change.
 */
export const celebrateClaim = ({ amount, streak }: ClaimCelebration): void => {
  toast(`+${formatChips(amount)} chips`, { tone: "gold", description: `Day ${streak} streak` });
};
