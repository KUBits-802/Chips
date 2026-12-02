<script lang="ts">
  import { Amount, Avatar } from "#lib/ui/index.ts";
  import StatusBadge from "./StatusBadge.svelte";
  import { dueText, headline, roleIn, type LoanView } from "./status.ts";

  let { loan, me }: { loan: LoanView; me: string | undefined } = $props();

  const role = $derived(roleIn(loan, me));
  const other = $derived(role === "borrower" ? loan.lender : loan.borrower);
  // While it is live show what is still owed; before and after, the total.
  const live = $derived(loan.status === "active");
</script>

<a
  href={`/loans/${loan.id}`}
  data-testid="loan-row"
  class="flex min-h-11 items-center gap-3 rounded-card border bg-surface p-4 hover:bg-surface-2 {loan.overdue ? 'border-red' : 'border-border'}"
>
  <Avatar name={other} />
  <div class="min-w-0 flex-1">
    <p class="truncate font-semibold">{headline(loan, me)}</p>
    <p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
      <StatusBadge status={loan.displayStatus} />
      <span>{dueText(loan)}</span>
    </p>
  </div>
  <div class="text-right">
    <Amount value={live ? loan.remaining : loan.totalOwed} size="lg" />
    <p class="text-xs text-muted">{live ? "remaining" : "total owed"}</p>
  </div>
</a>
