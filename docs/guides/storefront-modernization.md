# Storefront modernization

## Baseline and priorities

The starting point is `review/staging-clean` at `13afa4a`. The storefront already has a distinct visual system: warm off-white, deep navy, Inter, restrained blue, and real product imagery. This work evolves it rather than introducing another component library.

| Surface | Baseline issue | First change |
| --- | --- | --- |
| Shared header | Full-width blur with hardcoded neutral and blue states; crowded at tablet widths. | A bounded glass surface with an opaque fallback, a wider desktop breakpoint, and a keyboard-friendly mobile disclosure. |
| Homepage | Four similarly styled product carousels competing for attention, plus a category carousel and rotating hero. | One stable hero, a collection grid, then one concise set of products. The catalogue remains the way to view the full range. |
| Custom printing | Small progress labels and a placeholder above upload on phones. | Readable status tokens and the upload control first. Reuse the separate STL viewer work rather than writing a second viewer. |

The custom print form has four steps in this branch: upload, requirements, contact, and review. No change to that flow, file formats, or quote logic is planned here.

## Design foundations

- Use the existing [brand and state tokens](../../src/app/globals.css). New shared CSS is scoped to the storefront so admin surfaces do not change by accident.
- Use translucent material only for navigation and controls floating over imagery, with an opaque default. Forms, product details, and checkout content need predictable contrast.
- Build hierarchy with spacing and type before adding textures or motion. Reserve the strongest contrast for the two true starting points: browse products and request a custom print.
- Give primary touch controls at least 44 CSS pixels where layout permits. Put labels before decoration, keep focus visible, and respect reduced motion.
- Use an existing first-party image as the hero. Add interactive 3D only where the shopper can act on it; load it on demand with a static fallback.
- Treat quotes, stock, reviews, and delivery claims as business data. Never introduce illustrative claims as if they were verified.

## Review stages

1. Establish a browser baseline and capture design decisions on the feature branch.
2. Refine shared navigation, then the home discovery flow, in separate commits.
3. Improve the custom print upload and progress states without changing the flow.
4. Evaluate 3D product previews with approved assets, merge the separate STL viewer only through its own review, and broaden polish to shop, cart, checkout, and admin after the storefront direction is reviewed.

This PR covers the first storefront slice, not a finished replacement of every route. Review at phone, tablet, and desktop widths; exercise keyboard and reduced-motion paths. Before calling this launch-ready, run accessibility review and production-like performance checks (LCP ≤ 2.5s, CLS ≤ 0.1, INP ≤ 200ms at the 75th percentile when field data is available). Local development measurements are not evidence that these targets were met.

## Browser audit

The baseline was rendered in Chromium with the local mock catalogue at 320, 390, 768, and 1440 CSS pixels. The home page had four independent product autoplay controls. The upload preview preceded the picker on small screens, and the custom-print route had no level-one heading. The shop overflowed the 320px viewport by 39px; it did not overflow at the other sampled widths. These were browser layout observations, not hosted staging or performance measurements.
