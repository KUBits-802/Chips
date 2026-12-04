<script lang="ts">
  import "../app.css";
  import { Toaster } from "#lib/ui/index.ts";

  let { children } = $props();
</script>

{@render children()}
<Toaster />
