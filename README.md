<img src="decisions-app/icon.png" width="96" alt="">

# Agentic Decisions

A decision log for working with coding agents. While it writes code, the agent records every choice a person wouldn't have guessed from the task: what was chosen, instead of what, and what the choice is based on. The project owner reads the log instead of the diff and sees right away which decisions the agent made on its own, without comparing options or asking anyone.

The name is a working title. Site: https://kirill-dev-pro.github.io/agentic-decisions/

![The Mac app: a task with one decision worth a look, one marked for redo, and one for the record](decisions-app/screenshot.png)

## How it works

The log is a `decisions/` folder in the project's repository, one markdown file per task. An entry looks like this:

```md
## Job queue on SQLite, not on Redis
instead: Redis
basis: agent's decision — SQLite was already in the project, didn't compare with Redis
```

The basis has one of five types:

| Type | Meaning |
|---|---|
| agent's decision | the agent chose without comparing options or asking. Read these first |
| tested by agent | the agent ran the other option, and it didn't work |
| external constraint | the other option is impossible: existing code, documentation or an external service rules it out |
| developer's decision | the person working with the agent said so; the basis quotes them |
| team's decision | someone else decided; the basis says who said it, when and where |

The agent's rules live in the project's `decisions/README.md`, and a short block in `AGENTS.md` and `CLAUDE.md` tells the agent to read them. The agent writes an entry at the moment of choice and commits it together with the code. If there was nothing to choose, it writes nothing.

## Marks: agree or redo

A person can answer any entry with a mark: **agree**, or **redo** with a comment saying what to change. A mark is a line under the entry, committed right away:

```md
mark: redo — Kirill, 2026-12-18: "keep reminders on disk"
```

At the start of each session the agent runs `node decisions/.tool/decisions.mjs todo`, which lists the decisions marked for redo that nothing has replaced yet. Before starting its task, the agent tells the person about them and asks what to do: redo now, postpone, or keep as is. Once the agent writes a new entry that supersedes the old one, the mark closes by itself.

## Install into a project

Requires Node 18 or later. No dependencies. In the project folder:

```sh
npx github:kirill-dev-pro/agentic-decisions init
```

Or ask Claude Code: "Read https://kirill-dev-pro.github.io/agentic-decisions/install.md and set up Agentic Decisions in this project."

From a clone, the same is `node decisions-kit/decisions.mjs init /path/to/project`.

This puts the rules into `decisions/README.md`, review instructions into `decisions/EDITOR.md`, the log language into `decisions/config.json` and a copy of the tool into `decisions/.tool/`, and adds a block pointing to the rules to `AGENTS.md` and `CLAUDE.md`. Add `--journal ru` to keep the log in Russian. Running it again with `--force` updates the rules and the tool and leaves log entries alone. With `--commit-rules` the change is committed on its own, without touching other uncommitted work.

Then, inside the project:

```sh
node decisions/.tool/decisions.mjs show --open   # decisions on the current branch or in the last commit
node decisions/.tool/decisions.mjs log --open    # the whole log
node decisions/.tool/decisions.mjs check         # check the entry format
node decisions/.tool/decisions.mjs todo          # decisions marked for redo
node decisions/.tool/decisions.mjs mark decisions/2026-12-18-task.md:5 agree
```

`check` also lists changes that often hide an unrecorded decision: new dependencies, data schema changes, environment settings, deployment, deleted files.

Before merging, you can open a new agent session and say "Follow decisions/EDITOR.md". An agent without the task's context strikes out unnecessary entries and adds missing ones.

## Mac app

**[Download Decisions for Mac](https://github.com/kirill-dev-pro/agentic-decisions/releases/latest/download/Decisions.zip)**: macOS 13 or later, signed with a Developer ID and notarized by Apple. Unzip it and move it to Applications.

`decisions-app/` is a SwiftUI app that shows the logs of several projects: tasks, branches not merged yet, and decisions grouped into "Worth a look", "Waiting for the agent" and "For the record". Each entry has **Agree** and **Redo…** buttons.

Each project has its own page in Settings (⌘,): the log language, the state of the agent instructions, and the files the rules block lives in. A new version of the app can bring new agent instructions. Projects that still have the old ones get a badge in the sidebar and a banner listing what's new, with an **Update** button. Installing the log, updating the instructions and changing the log language are committed right away, in a separate commit that holds only the log rules and the rules block; other uncommitted changes in the project are left alone.

The app updates itself. It asks the GitHub API for the latest release when it starts, at most every six hours (you can turn this off in Settings), shows **New version** at the bottom of the sidebar, and installs it in one click: it downloads `Decisions.zip`, checks that it is signed by the same developer, replaces itself and restarts.

To build it yourself you need the Xcode Command Line Tools:

```sh
decisions-app/build.sh
open decisions-app/dist/Decisions.app
```

The tool and the rule templates are copied into the app at build time, so the app can also install the log into a new project. `decisions-app/release.sh` builds a release: signed with a Developer ID, notarized, as `dist/release/Decisions.zip` for the GitHub release.

## Browser extension

`decisions-extension/` adds a **Decisions** tab to GitHub pull requests in Chrome and other Chromium browsers. It shows what `show` shows for a branch: the entries the pull request adds or edits, grouped into "Worth a look", "Waiting for the agent" and "For the record", the changes that often hide an unrecorded choice (a new dependency, a new environment setting, a schema change), and issues with the entries. Each entry links to its line in "Files changed".

The tab appears only in repositories that keep a log in `decisions/`. The extension reads the pull request the way you see it: it takes the diff from `github.com/<owner>/<repo>/pull/<n>.diff` and the files of the branch from `github.com/<owner>/<repo>/raw/<commit>/<path>` with your GitHub session, so private repositories work without a token. Nothing is sent anywhere else. The tab is read-only for now: marks are still put in the app or in the file.

It isn't in the Chrome Web Store yet, so load it from a folder:

1. Clone the repository, or download [the archive of `main`](https://github.com/kirill-dev-pro/agentic-decisions/archive/refs/heads/main.zip) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** in the top right corner.
3. Click **Load unpacked** and choose the `decisions-extension` folder.

Open a pull request in a repository that keeps a log: the **Decisions** tab is next to **Files changed**. Chrome runs the extension from that folder, so don't move or delete it.

To pick up a new version, update the folder (`git pull`, or unzip a fresh archive over it), click the reload arrow on the extension's card in `chrome://extensions` and reload the GitHub tab. If the tab misbehaves, the card's **Errors** button lists what went wrong, and **Inspect views: service worker** opens the console of the part that reads GitHub.

`decisions-extension/pack.sh` builds `dist/Decisions-for-GitHub.zip` for the store. The extension keeps its own copy of the log parser, because the tool has to stay a single file that is copied into projects; `node decisions-extension/test/parity.mjs` checks that both see the same decisions on every commit of this repository's log.

## Languages

English is the primary language, Russian is supported as the second one.

- **Agent rules are always in English.** They are the same for every project, whatever language people speak.
- **The log language is a project setting.** It is the language the agent writes entries in and people put marks in. It is stored in `decisions/config.json`, set on install (`init --journal ru`, English by default; the app uses its interface language) and kept when the rules are updated. The rules get a "Language of the log" section with the field and type names in that language. In the app, change it in the project's settings.
- **The app follows the system language**, and you can switch it in Settings. The tool's messages follow the log language, or `--lang en|ru`.

This project keeps its own log in [`decisions/`](decisions/), in Russian.

## License

[MIT](LICENSE)
