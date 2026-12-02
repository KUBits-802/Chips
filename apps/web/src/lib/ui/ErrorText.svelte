<script lang="ts">
  /** Inline red error beside a field or action. Pass the server's domain message, never a generic one. */
  let { message }: { message: string | null | undefined } = $props();
</script>

{#if message}<p role="alert" class="text-sm text-red">{message}</p>{/if}
