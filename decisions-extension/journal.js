// Разбор журнала решений для браузера: та же логика, что в decisions-kit/decisions.mjs.
// Утилита — один файл, который копируется в каждый проект, поэтому общий модуль из неё
// не выносим. Что разбор здесь и там совпадает, проверяет test/parity.mjs.
(function (root) {
  'use strict';

  let LANG = 'en';
  const setLang = (lang) => {
    LANG = lang === 'ru' ? 'ru' : 'en';
  };
  const t = (ru, en) => (LANG === 'ru' ? ru : en);

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  const SERVICE_FILES = new Set(['README.md', 'EDITOR.md']);
  const MAX_RECORDS = 3;
  const MAX_BODY_LINES = 6;
  const MAX_HEADING = 100;

  const basename = (file) => file.slice(file.lastIndexOf('/') + 1);

  // ------------------------------------------------------------ разбор записей

  const FIELD_KEYS = new Map([
    ['вместо', 'instead'],
    ['instead of', 'instead'],
    ['instead', 'instead'],
    ['основание', 'basis'],
    ['basis', 'basis'],
    ['заменяет', 'supersedes'],
    ['supersedes', 'supersedes'],
    ['отметка', 'mark'],
    ['mark', 'mark'],
  ]);
  const STATEMENT_KEYS = new Set(['постановка', 'задача', 'task']);

  const MARK_TYPES = [
    { id: 'agree', ru: 'согласен', en: 'agree', aliases: ['согласен', 'согласна', 'agree', 'agreed'] },
    { id: 'redo', ru: 'переделать', en: 'redo', aliases: ['переделать', 'redo'] },
  ];

  function parseMark(value) {
    const low = value.toLowerCase();
    const fits = (a) => low.startsWith(a) && !/\p{L}/u.test(low[a.length] ?? '');
    const type = MARK_TYPES.find((m) => m.aliases.some(fits));
    if (!type) return { type: null, who: '', date: null, comment: '', raw: value.trim() };
    const alias = type.aliases.find(fits);
    const rest = value.slice(alias.length).replace(/^[\s—–\-:]+/, '');
    const m = /^(.*?),\s*(\d{4}-\d{2}-\d{2})\s*(?::\s*([\s\S]*))?$/.exec(rest);
    const unquote = (s) => s.trim().replace(/^[«"“„]([\s\S]*)[»"”]$/, '$1').trim();
    if (!m) return { type: type.id, who: rest.trim(), date: null, comment: '', raw: value.trim() };
    return { type: type.id, who: m[1].trim(), date: m[2], comment: unquote(m[3] ?? ''), raw: value.trim() };
  }

  // Порядок — порядок показа: сначала то, что требует больше внимания.
  const BASIS_TYPES = [
    { id: 'default', ru: 'агент решил сам', en: "agent's decision", aliases: ['агент решил сам', 'решил сам', "agent's decision", 'agent decision', 'decided by agent', 'по умолчанию', 'default'] },
    { id: 'tried', ru: 'проверено агентом', en: 'tested by agent', aliases: ['проверено агентом', 'протестировано агентом', 'tested by agent', 'verified by agent', 'пробовал', 'tried'] },
    { id: 'constraint', ru: 'внешнее ограничение', en: 'external constraint', aliases: ['внешнее ограничение', 'внешние ограничения', 'external constraint', 'ограничение', 'constraint'] },
    { id: 'team', ru: 'решено командой', en: "team's decision", aliases: ['решено командой', 'решила команда', "team's decision", 'team decision', 'decided by team'] },
    { id: 'developer', ru: 'решено разработчиком', en: "developer's decision", aliases: ['решено разработчиком', 'решил разработчик', "developer's decision", 'developer decision', 'decided by developer'] },
    { id: 'human', ru: 'решено человеком', en: 'decided by a person', aliases: ['сказал человек', 'сказал пользователь', 'human said', 'user said'] },
  ];
  const SPOKEN = new Set(['team', 'developer', 'human']);
  const BASIS_ORDER = new Map(BASIS_TYPES.map((b, i) => [b.id, i + 1]));
  const basisLabel = (id) => {
    const type = BASIS_TYPES.find((b) => b.id === id);
    return type ? type[LANG] : t('тип основания не указан', 'basis type missing');
  };
  const markLabel = (id) => MARK_TYPES.find((m) => m.id === id)?.[LANG] ?? id;

  function parseBasis(value) {
    const low = value.toLowerCase().replace(/[’`]/g, "'");
    for (const type of BASIS_TYPES) {
      for (const alias of type.aliases) {
        if (low.startsWith(alias)) {
          return { type: type.id, text: value.slice(alias.length).replace(/^[\s—–\-:,.]+/, '').trim() };
        }
      }
    }
    return { type: null, text: value.trim() };
  }

  function parseFile(text, file) {
    const doc = { file, title: null, statement: '', records: [] };
    let rec = null;
    let field = null;
    let fence = false;

    text.split(/\r?\n/).forEach((raw, index) => {
      const line = raw.trimEnd();
      if (/^\s*```/.test(line)) fence = !fence;

      if (!fence) {
        const h2 = /^##\s+(.+?)\s*#*$/.exec(line);
        if (h2) {
          rec = { file, heading: h2[1].trim(), line: index + 1, instead: '', basis: '', supersedes: '', extra: '', marks: [], bodyLines: 0 };
          doc.records.push(rec);
          field = null;
          return;
        }
        const h1 = /^#\s+(.+?)\s*#*$/.exec(line);
        if (h1 && !rec) {
          doc.title ??= h1[1].trim();
          field = null;
          return;
        }
      }

      if (!line.trim()) {
        field = null;
        return;
      }

      const kv = /^\s*(?:[-*]\s+)?\**([\p{L} ]{2,24}?)\**\s*:\**\s*(.*)$/u.exec(line);
      const key = kv ? kv[1].trim().toLowerCase() : null;

      if (rec) {
        const known = key ? FIELD_KEYS.get(key) : undefined;
        if (known === 'mark') {
          field = 'mark';
          rec.marks.push(kv[2].trim());
        } else if (known) {
          rec.bodyLines += 1;
          field = known;
          rec[field] = kv[2].trim();
        } else if (field === 'mark') {
          rec.marks[rec.marks.length - 1] += ` ${line.trim()}`;
        } else {
          rec.bodyLines += 1;
          const target = field ?? 'extra';
          rec[target] = `${rec[target]} ${line.trim()}`.trim();
        }
      } else if (key && STATEMENT_KEYS.has(key)) {
        doc.statement = kv[2].trim();
        field = 'statement';
      } else {
        doc.statement = `${doc.statement} ${line.trim()}`.trim();
      }
    });

    for (const r of doc.records) {
      const basis = parseBasis(r.basis);
      r.basisType = basis.type;
      r.basisText = basis.text;
      r.marks = r.marks.map(parseMark);
      r.review = r.marks.at(-1)?.type ?? null;
    }
    return doc;
  }

  function isTaskFile(file) {
    return file.endsWith('.md') && !file.includes('/.tool/') && !SERVICE_FILES.has(basename(file));
  }

  const recordKey = (r) => `${r.file}\n${r.heading}`;
  const recordBody = (r) => JSON.stringify([r.instead, r.basis, r.supersedes, r.extra]);

  function journalDelta(before, after) {
    const old = new Map();
    for (const doc of before.values()) for (const r of doc.records) old.set(recordKey(r), r);

    const added = [];
    const changed = [];
    const seen = new Set();
    for (const doc of after.values()) {
      for (const r of doc.records) {
        const key = recordKey(r);
        seen.add(key);
        const prev = old.get(key);
        if (!prev) added.push(r);
        else if (recordBody(prev) !== recordBody(r)) changed.push(r);
      }
    }
    const removed = [...old.values()].filter((r) => !seen.has(recordKey(r)));
    return { added, changed, removed };
  }

  // ------------------------------------------------------------ замечания к записям

  function lintRecords(records, journal) {
    const issues = [];
    const push = (level, r, msg) => issues.push({ level, file: r.file, heading: r.heading, msg });

    for (const r of records) {
      if (!r.instead) {
        push('error', r, t('нет поля «вместо»: если альтернативу назвать нельзя, это не решение', 'no “instead” field: if no alternative can be named, it is not a decision'));
      }

      if (!r.basis) {
        push('error', r, t('нет поля «основание»', 'no “basis” field'));
      } else if (!r.basisType) {
        push(
          'error',
          r,
          t(
            'основание должно начинаться с типа: решено разработчиком, решено командой, проверено агентом, внешнее ограничение или агент решил сам',
            "basis must start with a type: developer's decision, team's decision, tested by agent, external constraint or agent's decision",
          ),
        );
      } else if (SPOKEN.has(r.basisType) && !/[«"“„].+?[»"”]/.test(r.basisText)) {
        push('warn', r, t(`основание «${basisLabel(r.basisType)}» без цитаты`, `“${basisLabel(r.basisType)}” basis without a quote`));
      } else if (r.basisType === 'team' && !/\d{1,2}[./]\d{1,2}|\d{4}-\d{2}-\d{2}|https?:\/\//.test(r.basisText)) {
        push(
          'warn',
          r,
          t(
            'основание «решено командой» без даты или ссылки: напиши, кто, когда и где это сказал',
            "“team's decision” basis without a date or link: say who said it, when and where",
          ),
        );
      } else if ((r.basisType === 'tried' || r.basisType === 'constraint') && !r.basisText) {
        push('warn', r, t(`основание «${basisLabel(r.basisType)}» ничем не подтверждено`, `“${basisLabel(r.basisType)}” basis has nothing to back it`));
      }

      if (r.heading.length > MAX_HEADING) push('warn', r, t(`заголовок длиннее ${MAX_HEADING} знаков`, `heading is longer than ${MAX_HEADING} characters`));
      if (r.bodyLines > MAX_BODY_LINES) push('warn', r, t(`запись длиннее ${MAX_BODY_LINES} строк`, `entry is longer than ${MAX_BODY_LINES} lines`));
    }

    for (const file of new Set(records.map((r) => r.file))) {
      const total = journal.get(file)?.records.length ?? 0;
      if (total > MAX_RECORDS) {
        issues.push({
          level: 'warn',
          file,
          heading: null,
          msg: t(
            `в файле ${total} ${plural(total, 'запись', 'записи', 'записей')} при лимите ${MAX_RECORDS}: оставь те, что дороже всего отменить`,
            `the file has ${total} entries, the limit is ${MAX_RECORDS}: keep the ones that are most expensive to undo`,
          ),
        });
      }
    }
    return issues;
  }

  function deltaIssues(delta) {
    const issues = [];
    for (const r of delta.changed) {
      issues.push({
        level: 'warn',
        file: r.file,
        heading: r.heading,
        msg: t(
          'изменена запись, которая уже была в журнале: вместо правки допиши новую запись с полем «заменяет»',
          'an entry that was already in the log was edited: add a new entry with a “supersedes” field instead',
        ),
      });
    }
    for (const r of delta.removed) {
      issues.push({ level: 'warn', file: r.file, heading: r.heading, msg: t('удалена запись, которая уже была в журнале', 'an entry that was already in the log was deleted') });
    }
    return issues;
  }

  // ------------------------------------------------------------ изменения, похожие на решения

  // Как IGNORED_GLOBS утилиты: lock-файлы и node_modules в коде не считаем.
  const IGNORED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|go\.sum|Gemfile\.lock|composer\.lock)$|(^|\/)node_modules\//;

  function dependenciesOf(pkg) {
    const deps = new Map();
    for (const name of Object.keys(pkg.devDependencies ?? {})) deps.set(name, 'dev');
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(pkg[field] ?? {})) deps.set(name, 'runtime');
    }
    return deps;
  }

  function readJson(text) {
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }

  const NEEDLE_STOPWORDS = new Set(['better', 'client', 'server', 'plugin', 'utils', 'types', 'react', 'core', 'node', 'common', 'next']);

  function needlesForPackage(name) {
    const parts = name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .map((p) => p.replace(/\d+$/, ''))
      .filter((p) => p.length >= 4 && !NEEDLE_STOPWORDS.has(p));
    return [name.toLowerCase(), ...parts];
  }

  const ENV_STOPWORDS = new Set(['token', 'secret', 'path', 'host', 'port', 'from', 'mail', 'name', 'user', 'pass', 'password', 'base', 'public', 'private', 'next', 'vite']);

  function needlesForEnv(name) {
    const low = name.toLowerCase();
    return [low, ...low.split('_').filter((p) => p.length >= 4 && !ENV_STOPWORDS.has(p))];
  }

  const OTHER_MANIFESTS = /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|pubspec\.yaml|build\.gradle(\.kts)?|Package\.swift)$/;
  const MIGRATION_DIR = /(^|\/)(migrations?|migrate|drizzle)\//i;
  const SCHEMA_FILE = /(^|\/)(schema\.prisma|schema\.sql|structure\.sql|schema\.rb)$/i;
  const ENV_EXAMPLE = /(^|\/)(\.env\.(example|sample|template|dist)|env\.example|\.dev\.vars\.example)$/;
  const ENV_EXAMPLE_FILES = ['.env.example', '.env.sample', '.env.template', '.env.dist', 'env.example', '.dev.vars.example'];
  const INFRA = /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|wrangler\.(toml|jsonc?)|vercel\.json|netlify\.toml|fly\.toml|serverless\.ya?ml|Procfile|\.gitlab-ci\.yml)$|(^|\/)\.github\/workflows\/|\.tf$|(^|\/)(k8s|helm|terraform|infra)\//i;
  const NOT_A_FEATURE = /(^|\/)(tests?|__tests__|__snapshots__|fixtures?|spec)\/|\.(test|spec)\.[a-z]+$|\.(md|snap|png|jpe?g|gif|svg|ico|lock)$/i;
  const ENV_PATTERNS = [
    /process\.env\.([A-Z][A-Z0-9_]+)/g,
    /process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]/g,
    /import\.meta\.env\.([A-Z][A-Z0-9_]+)/g,
    /Bun\.env\.([A-Z][A-Z0-9_]+)/g,
    /Deno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
    /os\.environ(?:\.get)?[[(]\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
    /os\.getenv\(\s*['"]([A-Z][A-Z0-9_]+)['"]/g,
    /\benv\.([A-Z][A-Z0-9_]{2,})\b/g,
  ];
  const ENV_IGNORED = new Set(['NODE_ENV', 'CI', 'HOME', 'PATH', 'PWD', 'DEBUG', 'TZ', 'PORT']);

  const listFiles = (files) => {
    const names = files.map((f) => f.path);
    return names.length > 4 ? `${names.slice(0, 4).join(', ')} ${t('и ещё', 'and')} ${names.length - 4}${t('', ' more')}` : names.join(', ');
  };

  // Имена настроек окружения, которые появились в добавленных строках.
  function envCandidates(added) {
    const names = new Map();
    for (const line of added) {
      if (ENV_EXAMPLE.test(line.file)) {
        const m = /^\s*([A-Z][A-Z0-9_]+)\s*=/.exec(line.text);
        if (m && !names.has(m[1])) names.set(m[1], line.file);
        continue;
      }
      for (const pattern of ENV_PATTERNS) {
        for (const m of line.text.matchAll(pattern)) {
          if (!names.has(m[1])) names.set(m[1], line.file);
        }
      }
    }
    for (const name of ENV_IGNORED) names.delete(name);
    return names;
  }

  // Те же признаки, что у findTriggers утилиты. Входные данные готовит тот, кто читает дифф:
  // files — изменённые файлы кода, added — добавленные строки, packages — package.json до и после,
  // envExisted(name) — была ли настройка в коде до изменений.
  function findTriggers({ files, added, packages, envNames, envExisted, records }) {
    const triggers = [];

    for (const f of files) {
      if (f.status === 'D' || basename(f.path) !== 'package.json') continue;
      const pair = packages.get(f.path) ?? {};
      const before = dependenciesOf(readJson(pair.before));
      const after = dependenciesOf(readJson(pair.after));
      for (const [name, kind] of after) {
        if (before.has(name) || name.startsWith('@types/')) continue;
        triggers.push({
          text: t(`новая зависимость ${name}${kind === 'dev' ? ' (для разработки)' : ''}`, `new dependency ${name}${kind === 'dev' ? ' (development)' : ''}`),
          where: f.path,
          needles: needlesForPackage(name),
        });
      }
      for (const name of before.keys()) {
        if (after.has(name) || name.startsWith('@types/')) continue;
        triggers.push({ text: t(`удалена зависимость ${name}`, `removed dependency ${name}`), where: f.path, needles: needlesForPackage(name) });
      }
    }

    for (const f of files) {
      if (f.status === 'D' || !OTHER_MANIFESTS.test(f.path)) continue;
      const lines = added
        .filter((l) => l.file === f.path && l.text.trim() && !/^\s*(#|\/\/)/.test(l.text))
        .map((l) => l.text.trim())
        .filter((text) => !f.path.endsWith('Package.swift') || text.includes('.package('));
      if (lines.length) {
        const sample = lines.slice(0, 3).join('; ') + (lines.length > 3 ? '; …' : '');
        triggers.push({ text: t(`изменён список зависимостей: ${sample}`, `dependency list changed: ${sample}`), where: f.path, needles: [] });
      }
    }

    const schema = files.filter(
      (f) =>
        f.status !== 'D' &&
        (SCHEMA_FILE.test(f.path) || (f.status === 'A' && (MIGRATION_DIR.test(f.path) || /\.sql$/i.test(f.path)))),
    );
    if (schema.length) triggers.push({ text: t('изменена схема данных', 'data schema changed'), where: listFiles(schema), needles: [] });

    for (const [name, file] of envNames) {
      if (!envExisted(name)) {
        triggers.push({ text: t(`новая настройка окружения ${name}`, `new environment setting ${name}`), where: file, needles: needlesForEnv(name) });
      }
    }

    const infra = files.filter((f) => INFRA.test(f.path));
    if (infra.length) triggers.push({ text: t('изменён деплой или инфраструктура', 'deployment or infrastructure changed'), where: listFiles(infra), needles: [] });

    const deleted = files.filter((f) => f.status === 'D' && !NOT_A_FEATURE.test(f.path));
    if (deleted.length) triggers.push({ text: t(`удалено файлов: ${deleted.length}`, `files deleted: ${deleted.length}`), where: listFiles(deleted), needles: [] });

    const haystack = records.map((r) => ({
      heading: r.heading,
      text: `${r.heading} ${r.instead} ${r.basis} ${r.extra}`.toLowerCase(),
    }));
    for (const tr of triggers) {
      const hit = haystack.find((h) => tr.needles.some((n) => h.text.includes(n)));
      tr.mentionedIn = hit ? hit.heading : null;
    }
    return triggers;
  }

  // ------------------------------------------------------------ замены и группы

  const normalize = (s) => s.toLowerCase().replace(/[«»"“”„'`.,:;!?()]/g, '').replace(/\s+/g, ' ').trim();

  function linkSupersedes(all) {
    for (const r of all) {
      if (!r.supersedes) continue;
      const wanted = normalize(r.supersedes);
      const old = all.find((o) => {
        if (o === r) return false;
        const heading = normalize(o.heading);
        return heading === wanted || (wanted.length >= 8 && (heading.includes(wanted) || wanted.includes(heading)));
      });
      if (old) old.supersededBy = r.heading;
    }
    for (const r of all) r.redoOpen = r.review === 'redo' && !r.supersededBy;
  }

  const byAttention = (a, b) => (BASIS_ORDER.get(a.basisType) ?? 0) - (BASIS_ORDER.get(b.basisType) ?? 0);

  function groupByTask(records, journal) {
    const groups = new Map();
    for (const r of records) {
      if (!groups.has(r.file)) {
        const doc = journal.get(r.file);
        groups.set(r.file, { file: r.file, title: doc?.title ?? basename(r.file).replace(/\.md$/, ''), statement: doc?.statement ?? '', records: [] });
      }
      groups.get(r.file).records.push(r);
    }
    return [...groups.values()];
  }

  // Как Review.groups в приложении: агент решил сам и человек ещё не ответил — стоит взглянуть;
  // просили переделать и замены ещё нет — ждёт агента; остальное — для сведения.
  function reviewGroup(r) {
    if (r.redoOpen) return 'waiting';
    const needsLook = !['developer', 'team', 'human', 'tried', 'constraint'].includes(r.basisType);
    if (!r.review && !r.supersededBy && needsLook) return 'look';
    return 'rest';
  }

  const api = {
    setLang,
    t,
    plural,
    BASIS_TYPES,
    MARK_TYPES,
    basisLabel,
    markLabel,
    parseMark,
    parseBasis,
    parseFile,
    isTaskFile,
    journalDelta,
    lintRecords,
    deltaIssues,
    IGNORED,
    ENV_EXAMPLE,
    ENV_EXAMPLE_FILES,
    envCandidates,
    findTriggers,
    linkSupersedes,
    byAttention,
    groupByTask,
    reviewGroup,
  };
  root.DecisionsJournal = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
