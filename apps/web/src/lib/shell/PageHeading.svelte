<script lang="ts">
  /** Page title in the display font. Every page starts with one. */
  let { title }: { title: string } = $props();
</script>

<h1 class="mb-4 font-display text-4xl tracking-wide">{title}</h1>
