# Tools UI components

`services/tools/test/platform/ui/ui-boundaries.test.ts` enforces where shadcn components live
and how products import them.

- When a product needs a new table, empty state, skeleton, or control, start
  with the shadcn primitive. Use product-specific markup only when the
  primitive cannot express the interaction.
- Before you add a component with `pnpm dlx shadcn@latest add` (run it from
  `services/tools`), check whether an installed primitive already covers the
  need.
- Money is the reference product for composition on top of the primitives.
  Its SVG chart layer in `money-ui.tsx` is intentional: it keeps chart text
  sharp and owns the tooltip.
