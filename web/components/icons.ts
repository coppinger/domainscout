/**
 * The app's icon set: Nucleo UI, outline, 18px.
 *
 * Every icon in the app comes through here, under a name that says what it is
 * for rather than what Nucleo calls it. Two reasons this indirection earns its
 * keep:
 *
 *  - **Deep imports, not the barrel.** `nucleo-ui-outline-18`'s root index
 *    re-exports ~3,400 components (82MB of dist). Importing from
 *    `nucleo-ui-outline-18/components/<Name>` pulls in exactly one file, so a
 *    bundler that fails to tree-shake the barrel can't quietly cost us the
 *    whole set. Keep new entries in this style.
 *  - **One place to swap.** Style (outline/fill) and size (12/18/24/32) are
 *    each a separate npm package; changing either is an edit to this file, not
 *    a sweep across every component.
 *
 * The packages are private and licensed: `NUCLEO_LICENSE_KEY` must be in the
 * environment for `npm install` to resolve them (the package runs a preinstall
 * account check), which includes CI and the Vercel project.
 *
 * Nucleo draws on an 18x18 viewBox at `strokeWidth` 1.5 — the same
 * stroke-to-box ratio lucide used at 24/2.0 — and sets width/height as
 * attributes, so the existing `size-4` / `[&_svg]:size-4` classes still win.
 */

export { IconArrowDownOutline18 as ArrowDownIcon } from "nucleo-ui-outline-18/components/IconArrowDownOutline18";
export { IconArrowUpOutline18 as ArrowUpIcon } from "nucleo-ui-outline-18/components/IconArrowUpOutline18";
export { IconArrowUpRightOutline18 as ArrowUpRightIcon } from "nucleo-ui-outline-18/components/IconArrowUpRightOutline18";
export { IconCheckOutline18 as CheckIcon } from "nucleo-ui-outline-18/components/IconCheckOutline18";
export { IconChevronDownOutline18 as ChevronDownIcon } from "nucleo-ui-outline-18/components/IconChevronDownOutline18";
export { IconChevronLeftOutline18 as ChevronLeftIcon } from "nucleo-ui-outline-18/components/IconChevronLeftOutline18";
export { IconChevronRightOutline18 as ChevronRightIcon } from "nucleo-ui-outline-18/components/IconChevronRightOutline18";
export { IconChevronUpOutline18 as ChevronUpIcon } from "nucleo-ui-outline-18/components/IconChevronUpOutline18";
export { IconCircleInfoOutline18 as InfoIcon } from "nucleo-ui-outline-18/components/IconCircleInfoOutline18";
export { IconCirclePlusOutline18 as PlusCircleIcon } from "nucleo-ui-outline-18/components/IconCirclePlusOutline18";
export { IconGearOutline18 as SettingsIcon } from "nucleo-ui-outline-18/components/IconGearOutline18";
export { IconMagnifierOutline18 as SearchIcon } from "nucleo-ui-outline-18/components/IconMagnifierOutline18";
export { IconMoonOutline18 as MoonIcon } from "nucleo-ui-outline-18/components/IconMoonOutline18";
export { IconPencilOutline18 as PencilIcon } from "nucleo-ui-outline-18/components/IconPencilOutline18";
export { IconSunOutline18 as SunIcon } from "nucleo-ui-outline-18/components/IconSunOutline18";
export { IconXmarkOutline18 as XIcon } from "nucleo-ui-outline-18/components/IconXmarkOutline18";

// Nucleo names these by what they do rather than by their glyph. The mapping is
// deliberate, not the nearest string match:
//   - "…ToLine" is a chevron against a bar — first/last page, which is what the
//     doubled chevron was standing in for.
//   - "ChevronExpandY" is a chevron up stacked on a chevron down: the neutral
//     "this column is sortable" affordance.
//   - "Loader" fades eight spokes around the circle, all in currentColor, so it
//     reads correctly in both themes under `animate-spin`. (Nucleo's `Loader2`
//     is the smoother arc but bakes in a `#000` gradient — invisible in dark
//     mode — so it is not the one to reach for.)
export { IconChevronLeftToLineOutline18 as ChevronsLeftIcon } from "nucleo-ui-outline-18/components/IconChevronLeftToLineOutline18";
export { IconChevronRightToLineOutline18 as ChevronsRightIcon } from "nucleo-ui-outline-18/components/IconChevronRightToLineOutline18";
export { IconChevronExpandYOutline18 as ChevronsUpDownIcon } from "nucleo-ui-outline-18/components/IconChevronExpandYOutline18";
export { IconLoaderOutline18 as SpinnerIcon } from "nucleo-ui-outline-18/components/IconLoaderOutline18";
