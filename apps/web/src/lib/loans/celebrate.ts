import { formatChips, toast } from "#lib/ui/index.ts";

/**
 * The celebration when a loan contract is fully repaid (DESIGN.md: gold treatment). Today: the gold toast.
 * HOOK for the 3D scene, same as `celebrateClaim`: replace the body, callers do not change.
 */
export const celebrateRepaid = ({ lender, totalOwed }: { lender: string; totalOwed: number }): void => {
  toast("Loan fully repaid", { tone: "gold", description: `${formatChips(totalOwed)} chips back to ${lender}. The debt is closed.` });
};
