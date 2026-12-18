# Agentic Decisions

Журнал решений для работы с агентами: что было выбрано и на чём выбор основан. Название временное.

- `decisions-kit/` — утилита `decisions.mjs` (Node 18+, без зависимостей) и шаблоны правил, которые она ставит в проект. Правила для агента только на английском: они одни на всех. Язык, на котором агент пишет записи, задаётся в проекте (`decisions/config.json`), а названия полей и типов на этом языке утилита подставляет в раздел «Language of the log».
- `decisions-app/` — приложение для Mac на SwiftUI. Сборка: `decisions-app/build.sh`, результат в `decisions-app/dist/Decisions.app`. Утилита и шаблоны копируются внутрь приложения при сборке. Строки интерфейса пишутся парами: `tr("по-русски", "in English")`.
- `decisions/` — журнал самого проекта. `decisions/.tool/decisions.mjs` здесь не копия, а ссылка на `decisions-kit/decisions.mjs`.
- `demo/` — учебный проект со своей историей git, в репозиторий не входит.

После правки `decisions-kit/templates/` обнови правила самого проекта: `node decisions-kit/decisions.mjs init . --force`. Если поменялись правила или команды, на которые они ссылаются, увеличь `VERSION` в `decisions.mjs` и допиши в `CHANGES` строку о том, что нового: по версии приложение находит проекты со старыми инструкциями и показывает эту строку рядом с кнопкой обновления.

<!-- decisions:begin -->
## Decision log

`decisions/` holds the project's decision log: what was chosen and what the choice is based on. The rules are in `decisions/README.md`; read them before your first code change in a session.

At the start of a session, run `node decisions/.tool/decisions.mjs todo`. If the person asked to redo any decisions, tell them about these before you start on the task and ask what to do.

In short: when you choose between options and the person would not have guessed your choice from the task, add an entry in Russian to the task file in `decisions/` right away. Do it at the moment of choice and in the same commit as the code. If there was nothing to choose from, write nothing.
<!-- decisions:end -->
