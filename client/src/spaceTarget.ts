// Which device target the host opened this page for. Hosts pass it in the
// URL fragment, beside `hatch_theme`:
//
//   #hatch_target=tv                      the app, adjusted for a TV
//   #hatch_target=charm                   the app, adjusted for a Muse Charm
//
// No value means the ordinary responsive app on a phone or desktop, which the
// app's breakpoints already handle.
//
// `main.tsx` imports this module before rendering, so the value is also on
// <html> as `data-hatch-target` for CSS, e.g. a Tailwind variant in your
// stylesheet:
//
//   @custom-variant tv (&:where([data-hatch-target="tv"], [data-hatch-target="tv"] *));
//   @custom-variant charm (&:where([data-hatch-target="charm"], [data-hatch-target="charm"] *));

export type SpaceTarget = "tv" | "charm" | "display_glasses";

const params = new URLSearchParams(window.location.hash.slice(1));

const SPACE_TARGETS: readonly SpaceTarget[] = ["tv", "charm", "display_glasses"];
const hostTarget = params.get("hatch_target");

export const spaceTarget: SpaceTarget | null = SPACE_TARGETS.find((target) => target === hostTarget) ?? null;

if (spaceTarget) document.documentElement.dataset.hatchTarget = spaceTarget;
