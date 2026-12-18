// Отчёт о решениях pull request: то же, что показывает decisions.mjs show для ветки,
// только из диффа GitHub. readHead(path) читает файл в последнем коммите ветки и
// возвращает null, если файла нет.
(function (root) {
  'use strict';

  const J = root.DecisionsJournal ?? (typeof require === 'function' ? require('./journal.js') : null);
  const D = root.DecisionsDiff ?? (typeof require === 'function' ? require('./diff.js') : null);

  const DIR = 'decisions';
  const inJournal = (p) => Boolean(p) && p.startsWith(`${DIR}/`);
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Обе стороны файла: до изменений (у старого пути) и после (у нового).
  async function sides(f, readHead) {
    if (f.binary) return { before: null, after: null };
    if (f.status === 'A') return { before: null, after: D.addedText(f.hunks) };
    if (f.status === 'D') return { before: D.removedText(f.hunks), after: null };
    const after = await readHead(f.path);
    if (after === null) throw new D.StaleError(`${f.path} is missing in the branch`);
    return { before: f.hunks.length ? D.reverseApply(after, f.hunks) : after, after };
  }

  const recordJson = (r) => ({
    file: r.file,
    line: r.line,
    heading: r.heading,
    instead: r.instead,
    basisType: r.basisType ?? 'none',
    basisLabel: J.basisLabel(r.basisType),
    basisText: r.basisType ? r.basisText : r.basis,
    supersedes: r.supersedes,
    supersededBy: r.supersededBy ?? null,
    extra: r.extra,
    changed: Boolean(r.changed),
    marks: (r.marks ?? []).map((m) => ({ type: m.type ?? 'unknown', label: m.type ? J.markLabel(m.type) : '', who: m.who, date: m.date, comment: m.comment, raw: m.raw })),
    review: r.review ?? null,
    redoOpen: Boolean(r.redoOpen),
    group: J.reviewGroup(r),
  });

  async function build({ diffText, readHead, lang }) {
    J.setLang(lang);
    const files = D.parseDiff(diffText);

    // Журнал. Переименованный файл журнала, как в утилите, — удаление старого и новый файл.
    const journalFiles = files.filter((f) => (inJournal(f.path) && J.isTaskFile(f.path)) || (inJournal(f.oldPath) && J.isTaskFile(f.oldPath)));
    const beforeDocs = [];
    const afterDocs = [];
    for (const f of journalFiles) {
      const { before, after } = await sides(f, readHead);
      const oldPath = f.oldPath ?? f.path;
      if (before !== null && inJournal(oldPath) && J.isTaskFile(oldPath)) beforeDocs.push(J.parseFile(before, oldPath));
      if (after !== null && inJournal(f.path) && J.isTaskFile(f.path)) afterDocs.push(J.parseFile(after, f.path));
    }
    const byFile = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
    const beforeJournal = new Map(beforeDocs.sort(byFile).map((d) => [d.file, d]));
    const afterJournal = new Map(afterDocs.sort(byFile).map((d) => [d.file, d]));

    const delta = J.journalDelta(beforeJournal, afterJournal);
    for (const r of delta.changed) r.changed = true;
    const fresh = [...delta.added, ...delta.changed];
    // Замены ищем среди записей изменённых файлов: весь журнал ради этого не читаем.
    J.linkSupersedes([...afterJournal.values()].flatMap((d) => d.records));

    const issues = [...J.lintRecords(fresh, afterJournal), ...J.deltaIssues(delta)];
    const tasks = J.groupByTask(fresh, afterJournal);
    for (const task of tasks) task.records.sort(J.byAttention);

    // Код: всё вне журнала, кроме lock-файлов.
    const code = files.filter((f) => !inJournal(f.path) && !(f.oldPath && inJournal(f.oldPath)) && !J.IGNORED.test(f.path));
    const added = [];
    const context = [];
    for (const f of code) {
      for (const h of f.hunks) {
        for (const l of h.lines) {
          if (l[0] === '+') added.push({ file: f.path, text: l.slice(1) });
          else if (l[0] === '-' || l[0] === ' ') context.push(l.slice(1));
        }
      }
    }

    const packages = new Map();
    for (const f of code) {
      if (f.status === 'D' || !/(^|\/)package\.json$/.test(f.path)) continue;
      const pair = await sides(f, readHead);
      packages.set(f.path, pair);
    }

    // Утилита ищет имя настройки по всему коду до изменений. Здесь всего кода нет:
    // смотрим строки вокруг изменений и примеры .env в корне проекта.
    const envNames = J.envCandidates(added);
    let envKnown = '';
    if (envNames.size) {
      const examples = [];
      for (const name of J.ENV_EXAMPLE_FILES) {
        const f = files.find((x) => x.path === name || x.oldPath === name);
        if (f) {
          if (f.status !== 'A') examples.push((await sides(f, readHead)).before ?? '');
        } else {
          examples.push((await readHead(name)) ?? '');
        }
      }
      envKnown = `${context.join('\n')}\n${examples.join('\n')}`;
    }
    const envExisted = (name) => new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(name)}($|[^A-Za-z0-9_])`).test(envKnown);

    const triggers = J.findTriggers({ files: code, added, packages, envNames, envExisted, records: fresh });

    const insertions = code.reduce((n, f) => n + f.insertions, 0);
    const deletions = code.reduce((n, f) => n + f.deletions, 0);

    return {
      dir: DIR,
      journalTouched: journalFiles.length > 0 || files.some((f) => inJournal(f.path)),
      tasks: tasks.map((task) => ({ file: task.file, title: task.title, statement: task.statement, records: task.records.map(recordJson) })),
      triggers: triggers.map((tr) => ({ text: tr.text, location: tr.where, mentionedIn: tr.mentionedIn })),
      issues,
      stats: { files: code.length, insertions, deletions },
    };
  }

  const api = { build, DIR };
  root.DecisionsReport = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
