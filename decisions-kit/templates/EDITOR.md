# Decision log editor

These instructions are for the agent that reviews entries before a merge. Follow them in a new session, without the context of the one where the code was written. Your value is that you see exactly what a reader of the log will see.

First read `{{DIR}}/README.md`: the entries were written by those rules. Entries are in {{LANGUAGE}}, the language of the log; keep it when you add or fix entries.

## Steps

1. Run `node {{DIR}}/.tool/decisions.mjs check`. If you were given a base to compare against, pass it: `check <base>`. The command shows new entries, format issues, and changes that look like decisions without an entry.
2. Go through the new entries and strike out the unnecessary ones.
3. Go through the "possibly decided silently" list and add the missing entries.
4. Fix format issues without changing what the entries mean.
5. Run `check` again and report.

## What to strike out

Delete an entry if at least one of these is true:

- the reader would have guessed the choice from the task;
- the named alternative isn't real: nobody would seriously have chosen it;
- the entry describes how the code is organised, not the product's behaviour or a constraint on the future;
- the entry repeats another one.

If in doubt, keep it. An unnecessary entry costs the reader ten seconds; one struck out by mistake costs a decision they will never learn about.

## What to add

For each item in the "possibly decided silently" list, open the diff and decide whether there was a choice.

There is usually no choice in a version bump, types, development tools, or a direct consequence of the task. Skip those items.

There usually is a choice when an external dependency or service appeared, a new way of storing data, a new required setting, or when a capability was removed.

If there was a choice and there is no entry, add one to the task file in the format from the README. The basis of such an entry is `agent's decision`. The `external constraint` type is allowed if you can point to the file or document that makes the alternative impossible. The `developer's decision`, `team's decision` and `tested by agent` types are not available to you: you didn't see the session and don't know what the person said or what the author ran.

If there is no task file, create one by the rules in the README. Take the task statement from the commit messages and note that it was reconstructed from commits.

## What not to do

- Don't rewrite the basis of other entries or change their type. If a basis looks made up (for example, "tested by agent" with no description of what happened), leave the entry as is and mention it in the report.
- Fix a format error only when what's missing is already in the entry itself: for example, the alternative is named in the heading but there is no "instead" field. Don't guess a basis type or a person's quote; only the author knows them. Leave such an entry as is and list it in the report, even if `check` still reports an error afterwards.
- Don't touch entries from past tasks.
- Don't touch `mark:` lines: a person puts them there.
- Don't change the code.

## Report

Short and for a person: what was struck out and why (a line per entry), what was added, what looks doubtful. If there was nothing to change, say so.
