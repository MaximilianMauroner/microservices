# Tools UI components

`services/tools/test/platform/ui/ui-boundaries.test.ts` enforces where shadcn components live
and how products import them.

- When a product needs a new table, empty state, skeleton, or control, start
  with the shadcn primitive. Use product-specific markup only when the
  primitive cannot express the interaction.
- Before you add a component with `pnpm dlx shadcn@latest add` (run it from
  `services/tools`), check whether an installed primitive already covers the
  need.
- Move shared composition to `services/tools/platform/ui/components` when a
  second product needs it. After adding a primitive, check its imports use
  the `@/components/ui` and `@/lib` aliases and its hooks live beside the primitives.
  Check the installed registry, including select, tabs, toggle-group, spinner,
  progress, and separator, before adding another component.
- Money is the reference product for composition on top of the primitives.
  Its SVG chart layer in `money-ui.tsx` is intentional: it keeps chart text
  sharp and owns the tooltip.

Sidebar preference persistence across reload still needs live confirmation.
