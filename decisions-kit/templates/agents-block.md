<!-- decisions:begin -->
## Decision log

`{{DIR}}/` holds the project's decision log: what was chosen and what the choice is based on. The rules are in `{{DIR}}/README.md`; read them before your first code change in a session.

At the start of a session, run `node {{DIR}}/.tool/decisions.mjs todo`. If the person asked to redo any decisions, tell them about these before you start on the task and ask what to do.

In short: when you choose between options and the person would not have guessed your choice from the task, add an entry in {{LANGUAGE}} to the task file in `{{DIR}}/` right away. Do it at the moment of choice and in the same commit as the code. If there was nothing to choose from, write nothing.
<!-- decisions:end -->
