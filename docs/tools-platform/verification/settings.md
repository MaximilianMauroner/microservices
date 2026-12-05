# Settings

| ID | Public actions and observable result | Source and existing checks | Prerequisites and reset |
| --- | --- | --- | --- |
| C1 | Open Settings and test System, Light, and Dark. Reload and confirm the saved theme. Test Open and Icons only, Ctrl+B or ⌘B, and record whether the sidebar choice survives reload. At 390x844, open and close navigation. Check the Connect an AI app link and Sign out. Test admin-only People and Bug reports sections with admin and member accounts when available. No horizontal overflow or uncaught browser errors. | services/tools/app/routes/settings.tsx; services/tools/platform/ui/components/theme-provider.tsx; services/tools/platform/ui/components/ui/sidebar.tsx; services/tools/platform/ui/components/app-shell.tsx | A1 session and real loaded pages. Restore browser preferences and sign out. The sidebar source currently defaults to Open after reload; confirm this live before recording a product gap. |
