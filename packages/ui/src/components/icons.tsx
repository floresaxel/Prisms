/**
 * Shared SVG icon set (web redesign W0). A single hidden <symbol> sprite is
 * mounted once by the app shell via <IconSprite/>; <Ic name="check" /> then
 * references a symbol by id through <use>. Icons are 24×24, stroke-based, and
 * inherit `currentColor` — colour and (via the `px-ic` class or `size`) sizing
 * come from the caller. Ported verbatim from docs/mockups/web-layout-redesign.html.
 */
import type { CSSProperties } from 'react';

export type IconName =
  | 'prism' | 'sun' | 'cal' | 'repeat' | 'book' | 'inbox' | 'bell' | 'layers'
  | 'chart' | 'zap' | 'sliders' | 'search' | 'plus' | 'clock' | 'lock' | 'check'
  | 'x' | 'chevd' | 'chevl' | 'chevr' | 'play' | 'stop' | 'down' | 'up' | 'info'
  | 'alert' | 'flame' | 'trash' | 'cols' | 'gantt' | 'net' | 'scale' | 'list' | 'pen'
  | 'dots' | 'route' | 'note' | 'tasklist' | 'eye' | 'lockbody' | 'lockshackle' | 'pin' | 'needle'
  | 'pentagon' | 'pinned'
  | 'order' | 'mindmap' | 'outline' | 'flow' | 'freeflow' | 'notebook' | 'coffee' | 'web'
  | 'grid' | 'scatter' | 'link' | 'ext' | 'flag' | 'tag'
  | 'zin' | 'zout' | 'fit' | 'minimap' | 'panel' | 'target' | 'chain' | 'unfold' | 'archive' | 'swap'
  | 'filter' | 'ladder' | 'wand' | 'trend' | 'decision' | 'expand'
  | 'partly' | 'cloud' | 'rain' | 'snow' | 'wind' | 'place' | 'minus' | 'foldl' | 'foldr' | 'out' | 'ban';

/** Mount once, high in the tree (the app shell). Renders no visible output. */
export function IconSprite() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" style={{ display: 'none' }} aria-hidden="true">
      <symbol id="i-prism" viewBox="0 0 24 24"><path d="M12 3 3 20h18Z" /><path d="M12 3v17" /></symbol>
      <symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></symbol>
      {/* the weather on My Day; `sun` above is its clear sky */}
      <symbol id="i-partly" viewBox="0 0 24 24"><path d="M12 3v1.5M5.6 5.6l1.1 1.1M3 12h1.5M18.4 5.6l-1.1 1.1" /><path d="M8.2 11.6a4 4 0 1 1 7.3-2.3" /><path d="M9 20.5h8a3.8 3.8 0 0 0 .5-7.55A5.4 5.4 0 0 0 7.2 14.3 3.15 3.15 0 0 0 9 20.5Z" /></symbol>
      <symbol id="i-cloud" viewBox="0 0 24 24"><path d="M7.5 19h9.6a4.4 4.4 0 0 0 .7-8.75A6.3 6.3 0 0 0 5.7 11.9 3.65 3.65 0 0 0 7.5 19Z" /></symbol>
      <symbol id="i-rain" viewBox="0 0 24 24"><path d="M7.5 15h9.6a4.1 4.1 0 0 0 .7-8.15A6.1 6.1 0 0 0 6 8.4 3.4 3.4 0 0 0 7.5 15Z" /><path d="m8.5 18-1 3M12.7 18l-1 3M16.9 18l-1 3" /></symbol>
      <symbol id="i-snow" viewBox="0 0 24 24"><path d="M7.5 15h9.6a4.1 4.1 0 0 0 .7-8.15A6.1 6.1 0 0 0 6 8.4 3.4 3.4 0 0 0 7.5 15Z" /><path d="M8 18.5h.01M12 18.5h.01M16 18.5h.01M10 21.5h.01M14 21.5h.01" /></symbol>
      <symbol id="i-wind" viewBox="0 0 24 24"><path d="M3 9h11a2.8 2.8 0 1 0-2.7-3.6" /><path d="M3 13h15.4a2.7 2.7 0 1 1-2.6 3.5" /><path d="M3 17h7.5a2.2 2.2 0 1 1-2.1 2.9" /></symbol>
      <symbol id="i-place" viewBox="0 0 24 24"><path d="M12 21.5s7-6.1 7-11.6a7 7 0 1 0-14 0c0 5.5 7 11.6 7 11.6Z" /><circle cx="12" cy="9.8" r="2.5" /></symbol>
      <symbol id="i-minus" viewBox="0 0 24 24"><path d="M5 12h14" /></symbol>
      <symbol id="i-ban" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="m5.7 5.7 12.6 12.6" /></symbol>
      {/* a side of the page folding away, and out to a page of its own */}
      <symbol id="i-foldl" viewBox="0 0 24 24"><path d="m12 6-6 6 6 6M19 6l-6 6 6 6" /></symbol>
      <symbol id="i-foldr" viewBox="0 0 24 24"><path d="m12 6 6 6-6 6M5 6l6 6-6 6" /></symbol>
      <symbol id="i-out" viewBox="0 0 24 24"><path d="M8 6h10v10M18 6 6.5 17.5" /></symbol>
      <symbol id="i-cal" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></symbol>
      <symbol id="i-repeat" viewBox="0 0 24 24"><path d="M17 2l4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="M7 22l-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></symbol>
      <symbol id="i-book" viewBox="0 0 24 24"><path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z" /><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z" /></symbol>
      <symbol id="i-inbox" viewBox="0 0 24 24"><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1Z" /></symbol>
      <symbol id="i-bell" viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></symbol>
      <symbol id="i-layers" viewBox="0 0 24 24"><path d="m12 2-10 5 10 5 10-5Z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></symbol>
      <symbol id="i-chart" viewBox="0 0 24 24"><path d="M3 3v18h18" /><path d="M7 16v-5M12 16V8M17 16v-3" /></symbol>
      <symbol id="i-zap" viewBox="0 0 24 24"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" /></symbol>
      <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M3 6h9M18 6h3M3 12h3M12 12h9M3 18h9M18 18h3" /><circle cx="15.5" cy="6" r="2.2" /><circle cx="9.5" cy="12" r="2.2" /><circle cx="15.5" cy="18" r="2.2" /></symbol>
      <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></symbol>
      <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></symbol>
      <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></symbol>
      {/* What stops a padlock reading as a ring is the LEG length, not the width
          of the arch: the original had legs (4) exactly equal to the arch radius
          (4), so at a 14px render it was a semicircle sitting on almost nothing.
          The legs are 5 now against that same radius 4 — the arch keeps its
          original width, only the legs grew. */}
      <symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V6a4 4 0 0 1 8 0v5" /></symbol>
      {/* i-lock split into its two moving parts, for a padlock that ANIMATES open
          and shut (the journal note's lock). Same geometry as i-lock above, so the
          assembled pair is pixel-identical to it in the closed state — only now
          the shackle can pivot on its own. Drawn apart rather than as a second
          whole icon because a shackle that swings is one lock moving, where
          cross-fading two icons is two pictures trading places. */}
      <symbol id="i-lockbody" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2" /></symbol>
      {/* `non-scaling-stroke` is what makes the shackle a ROD rather than a strip
          of paper: it is the one part that gets squashed as the lock turns, and
          without this its stroke narrows with it — legs thinning to nothing at
          edge-on, where a real rod's silhouette would not change at all. The
          stroke is exempted from the transform, so only the geometry foreshortens.
          Its width then reads in screen units, so the caller must state one; see
          `--px-lock-size` in theme.css. */}
      <symbol id="i-lockshackle" viewBox="0 0 24 24"><path d="M8 11V6a4 4 0 0 1 8 0v5" vectorEffect="non-scaling-stroke" /></symbol>
      <symbol id="i-check" viewBox="0 0 24 24"><path d="m4 12 5 5L20 7" /></symbol>
      <symbol id="i-x" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></symbol>
      <symbol id="i-chevd" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></symbol>
      <symbol id="i-chevl" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></symbol>
      <symbol id="i-chevr" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6" /></symbol>
      {/* solid, not outlined: the one icon in the set that is filled (Clock in) */}
      <symbol id="i-play" viewBox="0 0 24 24"><path d="M7 5v14l12-7Z" fill="currentColor" /></symbol>
      {/* solid, like play: the Clock out square */}
      <symbol id="i-stop" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></symbol>
      <symbol id="i-down" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" /></symbol>
      <symbol id="i-up" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m17 8-5-5-5 5" /><path d="M12 3v12" /></symbol>
      <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><path d="M12 8v.01M12 12v4" /></symbol>
      <symbol id="i-alert" viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17v.01" /></symbol>
      <symbol id="i-flame" viewBox="0 0 24 24"><path d="M12 3c1.5 3.5 5 4.5 6 8 .8 2.8-.5 8-6 8s-6.8-5.2-6-8c1-3.5 4.5-4.5 6-8z" /></symbol>
      <symbol id="i-trash" viewBox="0 0 24 24"><path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /></symbol>
      <symbol id="i-cols" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18M15 3v12" /></symbol>
      <symbol id="i-gantt" viewBox="0 0 24 24"><path d="M4 6h9M10 12h10M4 18h6" strokeWidth={3} /></symbol>
      <symbol id="i-net" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></symbol>
      <symbol id="i-scale" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r=".5" /></symbol>
      <symbol id="i-list" viewBox="0 0 24 24"><path d="M9 6h12M9 12h12M9 18h12" /><circle cx="4" cy="6" r="1.2" /><circle cx="4" cy="12" r="1.2" /><circle cx="4" cy="18" r="1.2" /></symbol>
      <symbol id="i-pen" viewBox="0 0 24 24"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></symbol>
      <symbol id="i-dots" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="12" cy="19" r="1.4" /></symbol>
      <symbol id="i-route" viewBox="0 0 24 24"><circle cx="6" cy="19" r="3" /><circle cx="18" cy="5" r="3" /><path d="M9 19h5a4 4 0 0 0 0-8h-4a4 4 0 0 1 0-8h5" /></symbol>
      {/* a pushpin seen head-on: cap, tapering body, needle. Drawn upright so it
          reads the same pressed or not — the sidebar's "keep this open". */}
      <symbol id="i-pin" viewBox="0 0 24 24"><path d="M9 3h6" /><path d="M10 3v6l-3 4h10l-3-4V3" /><path d="M12 13v8" /></symbol>
      {/* a map needle: a round head on a thin needle. A place (a task's location);
          the pushpin above is for pinning things. */}
      <symbol id="i-needle" viewBox="0 0 24 24"><circle cx="12" cy="7.5" r="4.5" /><path d="M12 12v9.5" /></symbol>
      {/* rounded regular pentagon (Threshold brand geometry): outline by default, solid with .px-ic--solid.
          The Vision nav item's icon. */}
      <symbol id="i-pentagon" viewBox="0 0 24 24"><path d="M 13.41 4.12 L 19.62 8.64 A 2.4 2.4 0 0 1 20.50 11.32 L 18.12 18.63 A 2.4 2.4 0 0 1 15.84 20.29 L 8.16 20.29 A 2.4 2.4 0 0 1 5.88 18.63 L 3.50 11.32 A 2.4 2.4 0 0 1 4.38 8.64 L 10.59 4.12 A 2.4 2.4 0 0 1 13.41 4.12 Z" /></symbol>
      {/* a task's universal pin: the same rounded pentagon as an outline, with a
          small solid core — the core is that path scaled about the pentagon's
          centre (12, 12.6), so its corners stay rounded in proportion. */}
      <symbol id="i-pinned" viewBox="0 0 24 24"><path strokeWidth={2.2} d="M 13.41 4.12 L 19.62 8.64 A 2.4 2.4 0 0 1 20.50 11.32 L 18.12 18.63 A 2.4 2.4 0 0 1 15.84 20.29 L 8.16 20.29 A 2.4 2.4 0 0 1 5.88 18.63 L 3.50 11.32 A 2.4 2.4 0 0 1 4.38 8.64 L 10.59 4.12 A 2.4 2.4 0 0 1 13.41 4.12 Z" /><path fill="currentColor" stroke="none" transform="translate(12 12.6) scale(0.46) translate(-12 -12.6)" d="M 13.41 4.12 L 19.62 8.64 A 2.4 2.4 0 0 1 20.50 11.32 L 18.12 18.63 A 2.4 2.4 0 0 1 15.84 20.29 L 8.16 20.29 A 2.4 2.4 0 0 1 5.88 18.63 L 3.50 11.32 A 2.4 2.4 0 0 1 4.38 8.64 L 10.59 4.12 A 2.4 2.4 0 0 1 13.41 4.12 Z" /></symbol>
      {/* a page with two lines of writing — legible down to ~11px, where a
          book/journal glyph turns to mush. */}
      <symbol id="i-note" viewBox="0 0 24 24"><path d="M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></symbol>
      {/* checked box — the journal toolbar's "Task list". A drawn icon, not the
          ☑ character (U+2611): Inter has no glyph for it, so the font stack fell
          through to Segoe UI Emoji and rendered a COLOUR emoji that ignores
          `color` — the one non-monochrome mark in the editor chrome. */}
      {/* a spiral notebook: cover, spine rule, ring stubs on the left, two text lines */}
      <symbol id="i-notebook" viewBox="0 0 24 24"><rect x="6" y="3" width="14" height="18" rx="2" /><path d="M10 3v18" /><path d="M3 8h4M3 12h4M3 16h4" /><path d="M13 9h4M13 13h4" /></symbol>
      {/* a cup with a handle and two wisps of steam — the break. Drawn, not the ☕
          character: that is a colour emoji that ignores `color`. */}
      <symbol id="i-coffee" viewBox="0 0 24 24"><path d="M4 10h13v6a4.5 4.5 0 0 1-4.5 4.5h-4A4.5 4.5 0 0 1 4 16Z" /><path d="M17 12h1.3a2.7 2.7 0 0 1 0 5.4H17" /><path d="M8 3.5v2.5M12 3.5v2.5" /></symbol>
      <symbol id="i-tasklist" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="m9 12 2 2 4-4" /></symbol>
      {/* what you are looking towards (the Vision nav item wears `pentagon` now, the app's shape) */}
      <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" /></symbol>
      {/* Plan › Roadmap's views: one box feeding two (what has to happen first),
          a centre with branches both ways, and a tree indented under a line. */}
      <symbol id="i-order" viewBox="0 0 24 24"><rect x="2" y="9" width="6" height="6" rx="1.5" /><rect x="16" y="3" width="6" height="6" rx="1.5" /><rect x="16" y="15" width="6" height="6" rx="1.5" /><path d="M8 12h3a2 2 0 0 0 2-2V8a2 2 0 0 1 2-2h1M11 12a2 2 0 0 1 2 2v2a2 2 0 0 0 2 2h1" /></symbol>
      <symbol id="i-mindmap" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.6" /><circle cx="4" cy="6" r="1.8" /><circle cx="20" cy="6" r="1.8" /><circle cx="4" cy="18" r="1.8" /><circle cx="20" cy="18" r="1.8" /><path d="M5.6 7 9.8 10.5M18.4 7 14.2 10.5M5.6 17l4.2-3.5M18.4 17l-4.2-3.5" /></symbol>
      <symbol id="i-outline" viewBox="0 0 24 24"><path d="M4 5h16M9 12h11M14 19h6M4 5v7h5M9 12v7h5" /></symbol>
      {/* Plan › Roadmap › Flow: rows of steps running into a door (the vision);
          free flow: two loose cards and the link between them. */}
      <symbol id="i-flow" viewBox="0 0 24 24"><rect x="2" y="4" width="5" height="5" rx="1.2" /><rect x="9" y="4" width="5" height="5" rx="1.2" /><rect x="9" y="15" width="5" height="5" rx="1.2" /><path d="M7 6.5h2M14 17.5h2.5M18 20V8l2.5-2L23 8v12" /></symbol>
      <symbol id="i-freeflow" viewBox="0 0 24 24"><rect x="3" y="4" width="7" height="5" rx="1.5" /><rect x="13" y="14" width="8" height="5" rx="1.5" /><path d="M10 6.5c4 0 3 10 3 10" /></symbol>
      <symbol id="i-web" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.2" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="3" r="1.4" /><circle cx="20" cy="16.5" r="1.4" /><circle cx="4" cy="16.5" r="1.4" /><path d="M12 9.8V4.4M13.9 13.1l4.9 2.7M10.1 13.1l-4.9 2.7" /></symbol>
      {/* Plan › Projects: Gallery grid, 2D Landscape field, links, milestones, tags. */}
      <symbol id="i-grid" viewBox="0 0 24 24"><rect x="3" y="3" width="7.5" height="7.5" rx="1.8" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8" /></symbol>
      <symbol id="i-scatter" viewBox="0 0 24 24"><path d="M4 4v16h16" /><circle cx="9.5" cy="14.5" r="2" /><circle cx="15" cy="9" r="2.5" /><circle cx="18" cy="15.5" r="1.5" /><circle cx="9" cy="8.5" r="1.4" /></symbol>
      <symbol id="i-link" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l2.5-2.5a5 5 0 0 0-7.1-7.1L11.5 5.3" /><path d="M14 11a5 5 0 0 0-7.5-.5L4 13a5 5 0 0 0 7.1 7.1l1.4-1.4" /></symbol>
      <symbol id="i-ext" viewBox="0 0 24 24"><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></symbol>
      <symbol id="i-expand" viewBox="0 0 24 24"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /></symbol>
      {/* a decision: a diamond with a question in it, as a flowchart draws one */}
      <symbol id="i-decision" viewBox="0 0 24 24"><path d="M12 2.5 21.5 12 12 21.5 2.5 12Z" /><path d="M10 9.6a2 2 0 1 1 2.6 1.9c-.4.2-.6.5-.6.9v.5" /><path d="M12 15.6v.1" /></symbol>
      <symbol id="i-flag" viewBox="0 0 24 24"><path d="M5 3v18" /><path d="M5 4h11l-2.5 4.5L16 13H5" /></symbol>
      <symbol id="i-tag" viewBox="0 0 24 24"><path d="M12.6 2.6H5a2 2 0 0 0-2 2v7.6a2 2 0 0 0 .6 1.4l7.8 7.8a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8L12.6 2.6Z" /><circle cx="7.5" cy="7.5" r="1.2" /></symbol>
      {/* Plan › Roadmap's canvas islands: zoom, fit, the minimap, the details sheet,
          an outcome, the longest chain, and opening every card. */}
      <symbol id="i-zin" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3M11 8v6M8 11h6" /></symbol>
      <symbol id="i-zout" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3M8 11h6" /></symbol>
      <symbol id="i-fit" viewBox="0 0 24 24"><path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M20 9V5.5A1.5 1.5 0 0 0 18.5 4H15M4 15v3.5A1.5 1.5 0 0 0 5.5 20H9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15" /></symbol>
      <symbol id="i-minimap" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" /><rect x="11" y="10" width="7" height="6" rx="1" /></symbol>
      <symbol id="i-panel" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M15 4v16" /></symbol>
      <symbol id="i-target" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4.5" /></symbol>
      <symbol id="i-chain" viewBox="0 0 24 24"><circle cx="5" cy="17" r="2" /><circle cx="12" cy="9" r="2" /><circle cx="19" cy="15" r="2" /><path d="M6.4 15.5 10.6 10.5M13.6 10.3l4 3.3" /></symbol>
      <symbol id="i-unfold" viewBox="0 0 24 24"><path d="M12 3v6M9 6l3 3 3-3M12 21v-6M9 18l3-3 3 3M4 12h16" /></symbol>
      <symbol id="i-archive" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12h4" /></symbol>
      <symbol id="i-swap" viewBox="0 0 24 24"><path d="m16 3 4 4-4 4" /><path d="M20 7H4" /><path d="m8 21-4-4 4-4" /><path d="M4 17h16" /></symbol>
      <symbol id="i-filter" viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4" /></symbol>
      <symbol id="i-ladder" viewBox="0 0 24 24"><path d="M7 2v20M17 2v20M7 6h10M7 11h10M7 16h10" /></symbol>
      <symbol id="i-wand" viewBox="0 0 24 24"><path d="m4 20 11-11" /><path d="m13 7 2-2 2 2-2 2" /><path d="M19 3v2M18 4h2M20 11v2M19 12h2M9 3v2M8 4h2" /></symbol>
      <symbol id="i-trend" viewBox="0 0 24 24"><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></symbol>
    </svg>
  );
}

export interface IcProps {
  name: IconName;
  /** Overrides the default `px-ic` sizing class when set. */
  className?: string;
  /** Square px size; wins over the class via inline style. */
  size?: number;
  style?: CSSProperties;
  /** When provided, the icon is exposed to assistive tech with this label. */
  title?: string;
}

export function Ic({ name, className, size, style, title }: IcProps) {
  const sized: CSSProperties | undefined = size != null ? { width: size, height: size } : undefined;
  return (
    <svg
      className={className ?? 'px-ic'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      style={sized || style ? { ...sized, ...style } : undefined}
    >
      {title ? <title>{title}</title> : null}
      <use href={`#i-${name}`} />
    </svg>
  );
}
