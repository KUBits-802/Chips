<script lang="ts">
  import { Tabs } from "bits-ui";
  import type { Snippet } from "svelte";

  /** In-page tabs (not the app navigation). `panel` renders the body for the active value. */
  let {
    tabs,
    value = $bindable(),
    panel,
  }: {
    tabs: ReadonlyArray<{ value: string; label: string }>;
    value: string;
    panel: Snippet<[string]>;
  } = $props();
</script>

<Tabs.Root bind:value>
  <Tabs.List class="flex gap-1 overflow-x-auto border-b border-border">
    {#each tabs as tab (tab.value)}
      <Tabs.Trigger
        value={tab.value}
        class="min-h-11 whitespace-nowrap border-b-2 border-transparent px-4 text-sm font-semibold text-muted data-[state=active]:border-felt data-[state=active]:text-text"
      >
        {tab.label}
      </Tabs.Trigger>
    {/each}
  </Tabs.List>
  {#each tabs as tab (tab.value)}
    <Tabs.Content value={tab.value} class="pt-4">{@render panel(tab.value)}</Tabs.Content>
  {/each}
</Tabs.Root>
