# Repository Guidelines

## Project Structure

Hostdeck is a Windows desktop app for managing Linux servers over SSH. The React and TypeScript frontend lives in `src/`. Group screens by feature under `src/components/`, keep shared Zustand state in `src/stores/`, and call the backend through typed wrappers in `src/lib/api.ts`.

The Rust backend lives in `src-tauri/src/`. Define Tauri command handlers in `commands.rs`, register them in `lib.rs`, and put feature logic in `modules/`. Reuse the SSH and SFTP implementation in `ssh/`. Static web assets belong in `public/`, desktop icons in `src-tauri/icons/`, and documentation images in `docs/`.

## Development Commands

Use Node.js 20+ and stable Rust. Windows release CI uses the MSVC toolchain. Run these commands from the repository root.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install dependencies from the lockfile. |
| `npm run tauri:dev` | Launch the desktop app to exercise native features such as SSH and file dialogs. |
| `npm run dev` | Start the Vite frontend for browser-based UI work. |
| `npm run build` | Type-check the frontend and build production assets. |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Run the Rust test suite. |
| `npm run tauri:build` | Package the desktop application. |

## Style and Naming

Follow the surrounding code. Use two-space indentation in TypeScript and four spaces in Rust. Name React components in PascalCase, TypeScript functions in camelCase, and Rust modules and commands in snake_case. Add English and Vietnamese UI text to `src/lib/translations.ts` and render it through `useT()` or `translate()`.

## Testing

Place Rust unit tests alongside their modules. Use `#[test]` for synchronous cases and `#[tokio::test]` for asynchronous cases. Name tests after observable behavior. For SSH or transfer changes, extend the mock-VPS integration test in `src-tauri/src/lib.rs`; run it alone by appending `end_to_end_vault_ssh_monitor_sftp_timemachine` to the Cargo test command above.

## Commits and Pull Requests

Use short imperative commit subjects, such as `Add bulk workspace tab actions`. Keep unrelated edits in separate commits. In a PR, describe the user-visible change and how you verified it. Link relevant issues and include a screenshot when it helps reviewers assess a UI change. The Trivy workflow fails on High or Critical dependency findings, including those without a patch.

Do not commit on main, always checkout to other branch when commit except user requires.

## Releases

Whenever required to release a new version, use `git tag` to tag the version, also ensure to update the version in the package.json, cargo.toml, tauri.conf.json in the tagged commit. So that CI wont failed itself