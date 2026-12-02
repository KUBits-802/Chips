<script lang="ts">
  import PageHeading from "#lib/shell/PageHeading.svelte";
  import { session } from "#lib/session.svelte.ts";
  import { EmptyState } from "#lib/ui/index.ts";
</script>

<PageHeading title="Home" />
<p class="mb-4 text-sm text-muted" data-testid="whoami">
  Signed in as {session.me?.username} ({session.me?.role})
</p>
<EmptyState message="Your balance and recent activity show up here." />
