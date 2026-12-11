# GridWatch for Mac

The web app (`apps/web`) in a small Electron shell. The main process:

- sends the app's requests straight to `api.pionex.com`, after the same allowlist check
  (`packages/core/src/pionex/allowlist.ts`); any other URL or endpoint is refused;
- keeps the API key encrypted with the macOS Keychain (`safeStorage`), in the app's data folder;
- asks for Touch ID before pause or resume (falls back to the app's passphrase sheet);
- shows alerts as macOS notifications, and keeps watching while the window is closed (quit with ⌘Q).

The page runs sandboxed with context isolation; it only gets the bridge in `src/preload.ts`, and the
main process only answers calls from GridWatch's own page (`app://gridwatch`).

Build: `pnpm --filter @gridwatch/desktop build`, then on a Mac `pnpm exec electron-builder --mac`.
GitHub Actions builds the `.dmg` (ad-hoc signed, not notarized) for every push and adds it to releases.
