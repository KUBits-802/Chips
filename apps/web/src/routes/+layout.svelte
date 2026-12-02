<script lang="ts">
  let { children } = $props();
</script>

<main>{@render children()}</main>

<style>
  :global(body) {
    margin: 0;
    font-family: system-ui, sans-serif;
    background: #111;
    color: #eee;
  }
  main {
    max-width: 28rem;
    margin: 0 auto;
    padding: 1.5rem 1rem;
  }
  :global(input, button) {
    font: inherit;
    padding: 0.75rem;
    border-radius: 0.5rem;
    border: 1px solid #444;
    background: #222;
    color: inherit;
    width: 100%;
    box-sizing: border-box;
  }
  :global(button) {
    background: #2d6cdf;
    border: 0;
    cursor: pointer;
  }
  :global(label) {
    display: block;
    margin-bottom: 1rem;
  }
  :global(.error) {
    color: #ff7b7b;
  }
</style>
