---
name: dimension-gate
description: Use Dimension Gate (appshell) to add native packaging to an existing web app, diagnose build failures, or generate Android, iOS, desktop, HarmonyOS, and WeChat Mini Program artifacts.
---

# Dimension Gate

Ask the user for the application directory and the desired target or artifact if they have not provided them. Use the App Shell CLI from the **application directory**, not from the CLI checkout. No model API or SDK is needed. Build locally unless the user explicitly requests an upload.

## Inspect the project

1. Check `git status --short`, `node --version`, and the app's `package.json`. Find its existing build command and output directory. Node.js 22.18 or later is required.
2. Read the app's `appshell.config.json` if it exists. If there is no config, start from the [complete demo config](examples/demo/appshell.config.json) and the [config reference](docs/config.md) for the CLI version in use. Use `schemaVersion: 1` and `engine: "webview"` for an existing Web app. Preserve existing settings; don't invent identifiers, signing data, or deployment URLs. The demo's IDs and domains are placeholders.
3. Prefer the CLI already installed by the project (`npx --no-install appshell --help` for a local npm install). If it isn't installed, use the [public source checkout](https://github.com/dimension-gate/app-shell) pinned to an agreed release tag or commit SHA. Run `npm ci` there, then invoke `node /absolute/path/to/app-shell/bin/appshell.mjs` from the application directory instead of `appshell`. Don't assume the npm package or a specific version is published.

## Validate and build

```sh
appshell config
appshell doctor android
appshell build android --type debug
```

If `environments` contains one entry, omit `--env`; the CLI uses that entry without renaming it. If it contains multiple entries, confirm the desired environment with the user if unspecified and pass `--env <name>` with an existing name. Run only the command for the requested target:

| Task | Command |
| --- | --- |
| Generate a native project without compiling | `appshell prebuild android` (replace `android` with the requested target) |
| Build for the iOS Simulator on macOS | `appshell build ios --type debug --simulator` |
| Build a local desktop debug app | `appshell build desktop --type debug` |
| Build an unsigned HarmonyOS debug HAP | `appshell build harmony --type debug` |
| Generate a WeChat Mini Program project ZIP | `appshell build miniprogram` (no `--type`) |
| Package a Web update | `appshell webbundle android` or `appshell webbundle desktop` |

Normal builds require a clean Git commit. If files are uncommitted, report them and ask how to proceed rather than committing or discarding them. Use `--allow-dirty` only with the user's approval for local debug or project generation, never for a Web update or release.

Generated projects go under `.appshell/<platform>/`. Archives and installers go under `.appshell/out/`; some debug targets return an unpacked app. Report the actual path printed by the CLI. A Mini Program ZIP is a project archive, not an installable `wxapkg`: its `<web-view>` points at an existing HTTPS site.

## When a build fails

Start with the first CLI error. Check the matching [platform guide](README.md#文档) or `appshell doctor <platform>` (Android, iOS, HarmonyOS, or Mini Program). If the toolchain is unavailable, report the missing prerequisite and stop short of claiming a build succeeded. For a low-dependency smoke test, run the Mini Program build from the committed `examples/demo` directory as shown in the [README](README.md#快速开始).

Never open or print signing keys or tokens. Let the CLI read credentials directly when needed for an authorized action. Do not run `publish`, install an app on a device, or send artifacts to an external service unless the user asks. The public CLI only uploads to TestFlight and WeChat; see the [publication notes](README.md#应用发布) for credentials and dry-run behavior.
