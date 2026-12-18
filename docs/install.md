# Set up Agentic Decisions in this project

These instructions are for you, the coding agent. The person asked you to set up Agentic Decisions: a decision log you keep in git while you work, so they can read the choices you made instead of the whole diff. Do these steps in order.

1. **Check the repository.** Run `git rev-parse --show-toplevel`. If the folder is not inside a git repository, stop and tell the person: the log lives in git history, so it needs a repository first.

2. **Ask one question.** Ask the person which language the log should be written in: English or Russian. English is the default. Your own rules stay in English either way; this only sets the language of the entries.

3. **Install and commit.** From the repository root, run:

   ```sh
   npx github:kirill-dev-pro/agentic-decisions init . --journal en --commit-rules
   ```

   Use `--journal ru` for a Russian log. It needs Node 18 or later and nothing else. The command writes `decisions/README.md` (your rules), `decisions/EDITOR.md` (a checklist for a review before merging), `decisions/config.json` (the log language) and `decisions/.tool/decisions.mjs` (a small checking tool), adds a short block pointing to the rules to `AGENTS.md` and `CLAUDE.md`, and commits only those files in a separate commit. Other uncommitted work in the project is left alone.

   If `npx` cannot fetch from GitHub, clone https://github.com/kirill-dev-pro/agentic-decisions and run `node <clone>/decisions-kit/decisions.mjs init <project> --journal en --commit-rules` instead.

4. **Start following the rules.** Read `decisions/README.md` now and follow it from this point on, in this session and in every next one. At the start of each session, run `node decisions/.tool/decisions.mjs todo` and handle any decisions the person asked you to redo before you start on the task.

5. **Tell the person, briefly.** Say that the log is installed and committed; that from now on you will write down every choice they wouldn't have guessed from the task, with what you picked instead of what and why; and that they can read the log, agree with an entry or ask for a redo in the free Mac app: https://github.com/kirill-dev-pro/agentic-decisions/releases/latest/download/Decisions.zip. More at https://kirill-dev-pro.github.io/agentic-decisions/.
