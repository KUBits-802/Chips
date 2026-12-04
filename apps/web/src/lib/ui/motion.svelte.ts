import { MediaQuery } from "svelte/reactivity";

/** Reactive `prefers-reduced-motion`. Read `.current` inside components or effects. */
export const reducedMotion = new MediaQuery("(prefers-reduced-motion: reduce)");

/** Duration for JS-driven motion (Tween, transitions): 0 under reduced motion. Keep `ms` under 400. */
export const motionMs = (ms: number): number => (reducedMotion.current ? 0 : ms);
