<script lang="ts">
  import { cn } from "#lib/ui/index.ts";
  import { statusLabel, type LoanView } from "./status.ts";

  /** `overdue` is the only red one (DESIGN.md: red = overdue); every other state is neutral text on surface-2. */
  let { status }: { status: LoanView["displayStatus"] } = $props();
</script>

<span
  data-testid="loan-status"
  data-status={status}
  class={cn(
    "inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold",
    status === "overdue" ? "bg-red text-text" : "border border-border bg-surface-2 text-text",
  )}
>
  {statusLabel(status)}
</span>
