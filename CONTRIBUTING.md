# Contributing to Kala

Thanks for helping out! This guide covers how to set up the project, make a
change, open a pull request, and cut a release.

## Ground rules

Kala's promise is **accuracy and privacy**. Changes that break either one will
not be merged:

- **No network requests.** No telemetry, analytics, remote fonts or remote
  config. Everything stays in the browser.
- **No new permissions** without a clear reason. Explain the reason in the pull
  request and add it to the permissions table in the README.
- **Durations come from timestamps.** The service worker can be killed at any
  moment, so never use `setInterval` counters in it. See
  [How it works](README.md#how-it-works) in the README.
- **Keep dependencies few.** Discuss any new runtime dependency in an issue
  first.

## Development setup

You need [Git](https://git-scm.com), [Bun](https://bun.com) 1.4 or later, and
a Chromium browser (version 110 or later).

```bash
git clone https://github.com/syeraalfrdzi/kala.git
cd kala
bun install
bun run build
```

Load the `dist/` folder as an unpacked extension, as described in
[Getting started](README.md#4-load-it-into-the-browser). After each change,
run `bun run build` again and click reload on the Kala card in the extensions
page.

### Project layout

| Path                                      | What lives there                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/background/`                         | Service worker: all tracking, limits and blocking logic                                                        |
| `src/content/`                            | Content script that reports media playback                                                                     |
| `src/lib/`                                | Pure logic, storage and shared types: time, URLs, IndexedDB, pomodoro, block sets, categories, worker messages |
| `src/popup/`, `src/dashboard/`, `src/ui/` | React UI                                                                                                       |
| `public/`                                 | Manifest, block page and icons, copied as-is into `dist/`                                                      |
| `test/`                                   | Test suites                                                                                                    |

## Making a change

1. Open an issue first for anything bigger than a small fix, so the approach
   can be agreed on before you write code.
2. Fork the repository and create a branch from `main`:

   ```bash
   git checkout -b fix/short-description
   ```

   Branch prefixes match the commit types: `feat/`, `fix/`, `docs/`, `chore/`
   and so on.

3. Follow the style of the surrounding code: strict TypeScript, ES modules
   and functional React components. Formatting is handled by Bun's built-in
   formatter (`bun run format`, configured in `bunfig.toml`), so do not format
   by hand or add another formatter. Avoid `any`, and reuse the shared types
   in `src/lib/` (for example `Settings`, `DayRow`, `BlockSet`, and the
   worker messages in `src/lib/messages.ts`) instead of redefining them. For colors, spacing and radii, prefer the design tokens in
   `src/ui/tokens.css` over new hard-coded values.
4. Add or update tests for any behavior you change.
5. Make sure everything passes:

   ```bash
   bun install --frozen-lockfile
   bun run format:check
   bun run typecheck
   bun run test
   bun run build
   ```

   Use `bun run test`, not `bun test`. The suites are plain scripts, each run in
   its own process because the fake Chrome API (`test/fake-chrome.ts`) is global,
   and Bun's built-in test runner cannot run them.

### Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org):

```
<type>(<optional scope>): <short summary in the imperative mood>
```

| Type       | Use it for                                                |
| ---------- | --------------------------------------------------------- |
| `feat`     | A new user-facing feature                                 |
| `fix`      | A bug fix                                                 |
| `docs`     | Documentation only                                        |
| `style`    | CSS or formatting, with no change in behavior             |
| `refactor` | A code change that neither fixes a bug nor adds a feature |
| `test`     | Adding or updating tests                                  |
| `build`    | Build tooling, dependencies, `package.json`               |
| `ci`       | GitHub Actions workflows                                  |
| `chore`    | Anything else (license, repository housekeeping)          |

Common scopes are `background`, `content`, `lib`, `popup`, `dashboard`, `ui`,
`block` and `icons`. Examples:

```
feat(dashboard): add weekly comparison chart
fix(background): stop the clock when the screen locks
```

### Pull requests

- Target the `main` branch.
- Give the pull request a Conventional Commit style title, explain **what**
  changed and **why**, and list how you tested it.
- Include a screenshot for UI changes.
- CI runs install, format check, type check, tests and build on every pull request. It must be green
  before the pull request is merged.
- If you change the dependencies, commit the updated `bun.lock`.

## Releasing

This section is for maintainers. Versions follow
[Semantic Versioning](https://semver.org). A release is created by pushing a
tag of the form `vX.Y.Z`:

1. Bump `version` to the same value in both `package.json` and
   `public/manifest.json`, then merge that change into `main`.
2. Tag the merge commit on `main` and push the tag:

   ```bash
   git checkout main && git pull
   git tag -a v1.0.0 -m "Kala v1.0.0"
   git push origin v1.0.0
   ```

The [release workflow](.github/workflows/release.yml) then:

1. checks that the tag matches both version fields,
2. runs the tests and builds the extension,
3. publishes a GitHub Release with `kala-vX.Y.Z.zip` and generated release
   notes.

If the versions do not match, the workflow fails and no release is created.
To retry, fix the versions, then delete the tag and push it again:

```bash
git tag -d v1.0.0 && git push origin :refs/tags/v1.0.0
```

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
