# Decision log

This directory records the decisions made in the project and what they are based on. It is read by people who don't read the code: the project owner during review, and anyone who needs to get into the context quickly. From the log they should understand what was chosen and what backs that choice, without opening the diff.

The log only grows. A new task adds entries. Entries from past tasks are never edited or deleted, while the current task's file can be edited until the task is merged. There is one exception: a person can put a mark under any entry, see below.

## Language of the log

This log is kept in Russian. Write the task statement, entry headings and field values in Russian, whatever language these rules are in. The language is set in `decisions/config.json`.

Field names, basis types and marks are written in Russian too. The rules below use the English names; in the log, use these:

| In these rules | In the log |
|---|---|
| `Task:` | `Постановка:` |
| `instead:` | `вместо:` |
| `basis:` | `основание:` |
| `supersedes:` | `заменяет:` |
| `mark:` | `отметка:` |
| `agent's decision` | `агент решил сам` |
| `tested by agent` | `проверено агентом` |
| `external constraint` | `внешнее ограничение` |
| `team's decision` | `решено командой` |
| `developer's decision` | `решено разработчиком` |
| `agree` | `согласен` |
| `redo` | `переделать` |

Older entries may use earlier type names (`по умолчанию`, `пробовал`, `ограничение`, `сказал человек`). Don't fix them; write new entries with the names above.

## What counts as a decision

A decision is a choice that passes both checks:

1. There was an alternative, and you can name it. If you can't fill in "instead", it is not a decision.
2. The reader would not have guessed the choice from the task. If the person asked to "add CSV export", there is no need to record that an export button appeared. Record only what could have gone differently.

Most tasks have no decisions, and that is fine: a bug fix, a layout tweak, the obvious implementation of an obvious request. Then write nothing and create no file. An entry written "just in case" is worse than nothing: it teaches the reader to skim the log.

Write about what changes the product's behaviour or constrains future work: what the user will see, where the data lives, what the project now depends on, what has become impossible. Don't write about how the code is organised: names, file layout, the choice of a loop or a hook.

## When to write

At the moment of choice, before you move on, and in the same commit as the code that implements the choice. Don't leave it until the end of the task: by then the real reason is forgotten, and a plausible explanation takes its place.

## Where to write

One file per task: `decisions/YYYY-MM-DD-short-name.md`. Create it with the first decision and add to it as you go.

```md
# Email reminders

Task: "I want a note to be able to remind me by email at a set time"

## The reminder is sent once, not repeated until read
instead: repeat every hour until the note is opened
basis: developer's decision — "one email is enough, don't spam"
```

The first line is the task's name. "Task" is what the person asked for, in their words where possible. The entries follow.

## Entry format

- The `##` heading is the choice itself, in one sentence of the form "X, not Y". It must make sense to someone who doesn't know the code.
- `instead:` — the alternative that was rejected.
- `basis:` — one of five types, and what backs it.
- `supersedes:` — optional. If the entry overrides an earlier one, give that entry's heading. Leave the old entry itself untouched.

An entry is a heading and two or three lines. A task has no more than three entries. If you have more, keep the ones that are most expensive to undo.

## Basis

The "basis" field doesn't prove that the choice is good. It shows what the choice rests on. There are five types:

| Type | When | What to write after the dash |
|---|---|---|
| `developer's decision` | the choice was made by the person you are working with in this session: in the task, in a correction or in an answer to your question | their words in quotes |
| `team's decision` | the choice was made by someone else, and you have a source: a call, a chat, a document | who said it, when and where, a link if there is one, and their words in quotes |
| `tested by agent` | you ran the alternative and it didn't work | what exactly happened |
| `external constraint` | the alternative is impossible: existing code, documentation or an external service rules it out | the file, link or name of the constraint |
| `agent's decision` | you chose without comparing and without asking: the first thing that worked, the familiar thing, what the project already had | how it actually was, for example "didn't compare with Redis" |

"Agent's decision" is a complete and honest answer. These are the entries a person reads first, because the choice was made without them and without a check. Don't turn such an entry into another type by inventing a justification. If you didn't run the alternative, it is not "tested by agent". If the alternative is possible but you didn't consider it or couldn't check it, it is not an "external constraint". If the person didn't say it, it is not a "developer's decision".

Use "team's decision" only when you know who said it and when. If the developer retold someone else's decision without a source, it is a "developer's decision" with the developer's words.

If the choice is expensive and the basis comes out as "agent's decision", consider asking the person. Their answer becomes a "developer's decision" basis.

## Examples

Write:

```md
## Drafts are stored only on the device, not on the server
instead: autosave to the server
basis: developer's decision — "I don't want unfinished stuff to end up shared"

## Card payments only, not card and invoice
instead: add invoice payment for companies
basis: team's decision — Maria on the call on 2026-03-12, docs/meetings/2026-03-12.md: "we issue invoices by hand for now, not in the product"

## Job queue on SQLite, not on Redis
instead: Redis
basis: agent's decision — SQLite was already in the project, didn't compare with Redis

## Reminder time is stored in UTC, not in the user's time zone
instead: the user's local time
basis: tested by agent — with local time, the reminder came an hour late after the clocks changed

## Export returns at most 10,000 rows, not the whole table
instead: export without a limit
basis: external constraint — the platform's 6 MB response limit, see docs/limits.md
```

Don't write:

- "The component was moved to a separate file." That is how the code is organised; the reader can't see it.
- "An export button was added." It follows directly from the task.
- "The request is made with fetch." Nobody would seriously choose otherwise.
- "Fixed the empty list bug." That is a fix, not a choice.
- "Tests were added for the new function." Nobody expected "no tests" here.

## Marks from a person

A person reads the log and can respond to an entry with a mark: `agree`, or `redo` with a comment. A mark is a line under the entry:

```md
mark: redo — Kirill, 2026-12-18: "store reminders on disk"
```

Marks are put by a person, usually from the app, and are committed right away. Don't add or remove them yourself, except for "keep as is" below.

At the start of a session, run `node decisions/.tool/decisions.mjs todo`. It shows the decisions the person asked to redo that nothing has superseded yet. If there are any, before you start on the task, tell the person about them and ask what to do:

- **Redo now.** Make the change and add a new entry to the current task file with a `supersedes:` field and a `developer's decision` basis quoting their words. Leave the old entry untouched: the mark closes by itself once there is a replacement.
- **Postpone.** Change nothing; next session the command will show the mark again.
- **Keep as is.** Run `node decisions/.tool/decisions.mjs mark <file>:<line> agree`: it adds an "agree" mark and commits it.

A decision marked "agree" has been confirmed by the person. Don't change it without asking them.

## Check

`node decisions/.tool/decisions.mjs check` checks the format of new entries.

The command also lists changes that often hide an unrecorded decision: new dependencies, data schema changes, new environment settings, deployment changes, deleted files. This is a list of questions, not errors. If a change hides a choice that isn't in the log, add an entry. If the change follows from a decision already recorded, or there was no choice in it, do nothing. Don't put dependency or setting names into entries just to make an item disappear from the list.
