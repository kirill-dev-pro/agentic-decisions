#!/usr/bin/env node
// Журнал решений: установка в проект, проверка записей и просмотр дельты.
// Без зависимостей, нужен Node 18+ и git.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Растёт, когда меняются правила или команды, на которые они ссылаются.
// По нему приложение понимает, что копия утилиты в проекте устарела.
const VERSION = 3;

// Что нового в инструкциях для агента по версиям. Приложение показывает это у устаревших проектов,
// поэтому при каждом повышении VERSION сюда дописывается строка.
const CHANGES = [
  {
    version: 2,
    ru: 'Отметки «согласен» и «переделать»: в начале сессии агент проверяет их командой todo.',
    en: 'Agree and redo marks: at the start of a session the agent checks them with the todo command.',
  },
  {
    version: 3,
    ru: 'Правила для агента на английском, а язык записей задаётся в config.json журнала.',
    en: 'Agent rules are in English; the language of entries is set in the log’s config.json.',
  },
];

const SELF = fs.realpathSync(fileURLToPath(import.meta.url));
const SELF_DIR = path.dirname(SELF);
// Копия, которую init кладёт в проект, лежит в <журнал>/.tool/.
const VENDORED = path.basename(SELF_DIR) === '.tool';
const LANGS = ['en', 'ru'];

// Язык сообщений: --lang, иначе язык журнала проекта, иначе английский.
// Правила для агента всегда на английском. Язык журнала — настройка проекта:
// на нём агент пишет записи, а человек ставит отметки.
let LANG = 'en';
const t = (ru, en) => (LANG === 'ru' ? ru : en);
// count(3, ['запись', 'записи', 'записей'], ['entry', 'entries']) → «3 записи» или «3 entries».
const count = (n, ru, en) => `${n} ${LANG === 'ru' ? plural(n, ...ru) : n === 1 ? en[0] : en[1]}`;

// Язык журнала хранится в config.json папки журнала.
function readConfig(journalDir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(journalDir, 'config.json'), 'utf8'));
    return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  } catch {
    return {};
  }
}

function detectLang(journalDir) {
  const { language } = readConfig(journalDir);
  if (LANGS.includes(language)) return language;
  // Журналы, поставленные до config.json, писались на языке своих правил: смотрим их заголовок.
  try {
    const head = fs.readFileSync(path.join(journalDir, 'README.md'), 'utf8').split('\n', 1)[0];
    if (/журнал решений/i.test(head)) return 'ru';
  } catch {
    // README нет: язык не известен
  }
  return null;
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const SERVICE_FILES = new Set(['README.md', 'EDITOR.md']);
const MAX_RECORDS = 3;
const MAX_BODY_LINES = 6;
const MAX_HEADING = 100;

class Fail extends Error {}

let ROOT = null;
let DIR = 'decisions';

// ---------------------------------------------------------------- git

function git(args, opts = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: opts.cwd ?? ROOT,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    });
  } catch (err) {
    if (opts.allowFail) return null;
    const detail = String(err.stderr || err.message).trim();
    throw new Fail(`git ${args.join(' ')}\n${detail}`);
  }
}

function setup(startDir, dirOption) {
  const top = git(['rev-parse', '--show-toplevel'], { cwd: startDir, allowFail: true });
  if (!top) {
    throw new Fail(
      t(
        `В папке ${startDir} нет git-репозитория. Журнал решений строится по истории git, поэтому здесь показывать нечего. Открой папку, где лежит репозиторий проекта, или создай его командой git init.`,
        `There is no git repository in ${startDir}. The decision log is built from git history, so there is nothing to show here. Open the folder with the project's repository, or create one with git init.`,
      ),
    );
  }
  ROOT = fs.realpathSync(top.trim());
  if (dirOption) DIR = dirOption.replace(/\/+$/, '');
  else if (VENDORED) DIR = path.relative(ROOT, path.dirname(SELF_DIR)) || 'decisions';
}

function short(rev) {
  return git(['rev-parse', '--short', rev], { allowFail: true })?.trim() ?? rev.slice(0, 7);
}

function isCommit(rev) {
  return git(['rev-parse', '--verify', '-q', `${rev}^{commit}`], { allowFail: true }) !== null;
}

// Дерево рабочей копии вместе с незакоммиченными и новыми файлами.
// Индекс и HEAD не трогаются: всё делается через временный индекс.
function snapshotWorktree() {
  const tmp = path.join(os.tmpdir(), `decisions-index-${process.pid}-${Date.now()}`);
  const real = path.resolve(ROOT, git(['rev-parse', '--git-path', 'index']).trim());
  if (fs.existsSync(real)) fs.copyFileSync(real, tmp);
  try {
    const env = { GIT_INDEX_FILE: tmp };
    git(['add', '-A'], { env });
    return git(['write-tree'], { env }).trim();
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(`${tmp}.lock`, { force: true });
  }
}

function defaultBranch() {
  const remote = git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
  if (remote) return remote.trim();
  for (const name of ['main', 'master']) {
    if (git(['rev-parse', '--verify', '-q', `refs/heads/${name}`], { allowFail: true })) return name;
  }
  return null;
}

// Возвращает базу и цель сравнения. Цель — либо коммит, либо дерево рабочей копии.
function resolveRange(arg, commit) {
  if (commit) {
    if (!isCommit(commit)) throw new Fail(t(`Не нашёл коммит ${commit}`, `Commit ${commit} not found`));
    const parent = isCommit(`${commit}^1`) ? `${commit}^1` : EMPTY_TREE;
    const baseLabel = parent === EMPTY_TREE ? t('начало истории', 'start of history') : short(parent);
    return { base: parent, target: commit, tip: commit, worktree: null, baseLabel, targetLabel: short(commit) };
  }

  const head = git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })?.trim() ?? null;

  if (arg && arg.includes('..')) {
    const [a, b] = arg.split(/\.{2,3}/);
    const base = a || 'HEAD';
    const tip = b || 'HEAD';
    for (const rev of [base, tip]) {
      if (!isCommit(rev)) throw new Fail(t(`Не нашёл коммит ${rev}`, `Commit ${rev} not found`));
    }
    return { base, target: tip, tip, worktree: null, baseLabel: base, targetLabel: tip };
  }

  const tree = snapshotWorktree();
  const headTree = head ? git(['rev-parse', 'HEAD^{tree}']).trim() : EMPTY_TREE;
  const dirty = tree !== headTree;
  const targetLabel = dirty ? t('рабочая копия', 'working copy') : `HEAD (${short('HEAD')})`;
  const result = { target: tree, tip: head, worktree: dirty ? tree : null, targetLabel };
  const emptyRepo = t('пустой репозиторий', 'empty repository');

  if (arg) {
    if (!isCommit(arg)) throw new Fail(t(`Не нашёл коммит ${arg}`, `Commit ${arg} not found`));
    return { ...result, base: arg, baseLabel: arg };
  }
  if (!head) return { ...result, base: EMPTY_TREE, baseLabel: emptyRepo };

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const main = defaultBranch();
  if (main && main !== branch) {
    const fork = git(['merge-base', main, 'HEAD'], { allowFail: true })?.trim();
    if (fork && fork !== head) return { ...result, base: fork, baseLabel: `${main} (${short(fork)})` };
  }
  if (dirty) return { ...result, base: head, baseLabel: `HEAD (${short('HEAD')})` };
  if (isCommit('HEAD~1')) return { ...result, base: 'HEAD~1', baseLabel: `HEAD~1 (${short('HEAD~1')})` };
  return { ...result, base: EMPTY_TREE, baseLabel: emptyRepo };
}

// ---------------------------------------------------------------- разбор записей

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

// Отметки ставит человек: согласен с решением или просит его переделать.
// Строк может быть несколько, действует последняя.
const MARK_TYPES = [
  { id: 'agree', ru: 'согласен', en: 'agree', aliases: ['согласен', 'согласна', 'agree', 'agreed'] },
  { id: 'redo', ru: 'переделать', en: 'redo', aliases: ['переделать', 'redo'] },
];

function parseMark(value) {
  const low = value.toLowerCase();
  // Слово целиком: «agree» не должно совпасть с началом «agreed».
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

// Порядок здесь — порядок показа: сначала то, что требует больше внимания.
// Первым в aliases стоит название, которым тип пишут сейчас. Дальше английское и прежние:
// старые журналы и журналы на английском читаются так же.
const BASIS_TYPES = [
  { id: 'default', ru: 'агент решил сам', en: "agent's decision", aliases: ['агент решил сам', 'решил сам', "agent's decision", 'agent decision', 'decided by agent', 'по умолчанию', 'default'] },
  { id: 'tried', ru: 'проверено агентом', en: 'tested by agent', aliases: ['проверено агентом', 'протестировано агентом', 'tested by agent', 'verified by agent', 'пробовал', 'tried'] },
  { id: 'constraint', ru: 'внешнее ограничение', en: 'external constraint', aliases: ['внешнее ограничение', 'внешние ограничения', 'external constraint', 'ограничение', 'constraint'] },
  { id: 'team', ru: 'решено командой', en: "team's decision", aliases: ['решено командой', 'решила команда', "team's decision", 'team decision', 'decided by team'] },
  { id: 'developer', ru: 'решено разработчиком', en: "developer's decision", aliases: ['решено разработчиком', 'решил разработчик', "developer's decision", 'developer decision', 'decided by developer'] },
  // Прежние правила не различали, кто решил: разработчик или команда. Угадывать не берёмся.
  { id: 'human', ru: 'решено человеком', en: 'decided by a person', aliases: ['сказал человек', 'сказал пользователь', 'human said', 'user said'] },
];
// За этими типами стоят слова человека, поэтому в основании ждём цитату.
const SPOKEN = new Set(['team', 'developer', 'human']);
const BASIS_ORDER = new Map(BASIS_TYPES.map((b, i) => [b.id, i + 1]));
const basisLabel = (id) => {
  const type = BASIS_TYPES.find((b) => b.id === id);
  return type ? type[LANG] : t('тип основания не указан', 'basis type missing');
};
const markLabel = (id, lang = LANG) => MARK_TYPES.find((m) => m.id === id)?.[lang] ?? id;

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

    // Допускаем «вместо: …», «- вместо: …», «**вместо:** …».
    const kv = /^\s*(?:[-*]\s+)?\**([\p{L} ]{2,24}?)\**\s*:\**\s*(.*)$/u.exec(line);
    const key = kv ? kv[1].trim().toLowerCase() : null;

    if (rec) {
      const known = key ? FIELD_KEYS.get(key) : undefined;
      // Отметки дописывает человек, длину записи агента они не меняют.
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
  return file.endsWith('.md') && !file.includes('/.tool/') && !SERVICE_FILES.has(path.basename(file));
}

// only — список файлов, если нужен не весь журнал, а только изменившаяся часть.
function readJournal(tree, only = null) {
  const names =
    only ?? (git(['ls-tree', '-r', '--name-only', tree, '--', `${DIR}/`], { allowFail: true }) ?? '').split('\n');
  const journal = new Map();
  for (const file of names.filter((f) => f && isTaskFile(f)).sort()) {
    const text = git(['show', `${tree}:${file}`], { allowFail: true });
    if (text !== null) journal.set(file, parseFile(text, file));
  }
  return journal;
}

function changedJournalFiles(base, target) {
  const out = git(['diff', '--name-only', '--no-renames', base, target, '--', `${DIR}/`], { allowFail: true }) ?? '';
  return out.split('\n').filter((f) => f && isTaskFile(f));
}

function newRecordHeadings(base, target) {
  const files = changedJournalFiles(base, target);
  if (!files.length) return [];
  const delta = journalDelta(readJournal(base, files), readJournal(target, files));
  return [...delta.added, ...delta.changed].map((r) => r.heading);
}

// Сколько записей в журнале рабочей копии. Читаем с диска: это быстрее, чем через git.
function journalTotal() {
  let total = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '.tool') walk(full);
      } else if (isTaskFile(path.relative(ROOT, full))) {
        total += parseFile(fs.readFileSync(full, 'utf8'), full).records.length;
      }
    }
  };
  const journal = path.join(ROOT, DIR);
  if (fs.existsSync(journal)) walk(journal);
  return total;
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

// ---------------------------------------------------------------- замечания к записям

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

// ---------------------------------------------------------------- изменения кода

const IGNORED_GLOBS = [
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/bun.lock',
  '**/bun.lockb',
  '**/Cargo.lock',
  '**/poetry.lock',
  '**/uv.lock',
  '**/go.sum',
  '**/Gemfile.lock',
  '**/composer.lock',
  '**/node_modules/**',
];

function codePathspec() {
  return ['--', '.', `:(exclude)${DIR}`, ...IGNORED_GLOBS.map((g) => `:(exclude,glob)${g}`)];
}

function changedFiles(base, target) {
  const out = git(['diff', '--name-status', '-M', base, target, ...codePathspec()]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('\t');
      const status = parts[0][0];
      return status === 'R' || status === 'C'
        ? { status, oldPath: parts[1], path: parts[2] }
        : { status, path: parts[1] };
    });
}

function addedLines(base, target) {
  const out = git(['diff', '-U0', '--no-color', '-M', base, target, ...codePathspec()]);
  const lines = [];
  let file = null;
  let header = false;
  for (const line of out.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true;
      file = null;
    } else if (header && line.startsWith('+++ ')) {
      // К имени с пробелом git дописывает табуляцию.
      file = line === '+++ /dev/null' ? null : line.slice(6).replace(/\t$/, '');
    } else if (line.startsWith('@@')) {
      header = false;
    } else if (!header && file && line.startsWith('+')) {
      lines.push({ file, text: line.slice(1) });
    }
  }
  return lines;
}

function readJson(tree, file) {
  const text = git(['show', `${tree}:${file}`], { allowFail: true });
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function dependenciesOf(pkg) {
  const deps = new Map();
  for (const name of Object.keys(pkg.devDependencies ?? {})) deps.set(name, 'dev');
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(pkg[field] ?? {})) deps.set(name, 'runtime');
  }
  return deps;
}

const NEEDLE_STOPWORDS = new Set(['better', 'client', 'server', 'plugin', 'utils', 'types', 'react', 'core', 'node', 'common', 'next']);

// Слова, по которым ищем упоминание зависимости в тексте записи.
function needlesForPackage(name) {
  const parts = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((p) => p.replace(/\d+$/, ''))
    .filter((p) => p.length >= 4 && !NEEDLE_STOPWORDS.has(p));
  return [name.toLowerCase(), ...parts];
}

const ENV_STOPWORDS = new Set(['token', 'secret', 'path', 'host', 'port', 'from', 'mail', 'name', 'user', 'pass', 'password', 'base', 'public', 'private', 'next', 'vite']);

// RESEND_API_KEY считается упомянутой, если в записи назван сам Resend.
function needlesForEnv(name) {
  const low = name.toLowerCase();
  return [low, ...low.split('_').filter((p) => p.length >= 4 && !ENV_STOPWORDS.has(p))];
}

const OTHER_MANIFESTS =/(^|\/)(requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|pubspec\.yaml|build\.gradle(\.kts)?|Package\.swift)$/;
const MIGRATION_DIR = /(^|\/)(migrations?|migrate|drizzle)\//i;
const SCHEMA_FILE = /(^|\/)(schema\.prisma|schema\.sql|structure\.sql|schema\.rb)$/i;
const ENV_EXAMPLE = /(^|\/)(\.env\.(example|sample|template|dist)|env\.example|\.dev\.vars\.example)$/;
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

// Изменения, которые похожи на решения. Судить о них будет человек или редактор,
// здесь только механические признаки.
function findTriggers(base, target, files, added, records) {
  const triggers = [];

  for (const f of files) {
    if (f.status === 'D' || path.basename(f.path) !== 'package.json') continue;
    const before = dependenciesOf(readJson(base, f.oldPath ?? f.path));
    const after = dependenciesOf(readJson(target, f.path));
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
      // В Package.swift зависимости объявляют строки .package(…), остальное описывает саму сборку.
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

  const envNames = new Map();
  for (const line of added) {
    if (ENV_EXAMPLE.test(line.file)) {
      const m = /^\s*([A-Z][A-Z0-9_]+)\s*=/.exec(line.text);
      if (m && !envNames.has(m[1])) envNames.set(m[1], line.file);
      continue;
    }
    for (const pattern of ENV_PATTERNS) {
      for (const m of line.text.matchAll(pattern)) {
        if (!envNames.has(m[1])) envNames.set(m[1], line.file);
      }
    }
  }
  for (const [name, file] of envNames) {
    if (ENV_IGNORED.has(name)) continue;
    const existed =
      base !== EMPTY_TREE &&
      git(['grep', '-q', '-w', '-F', name, base, '--', '.', `:(exclude)${DIR}`], { allowFail: true }) !== null;
    if (!existed) {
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
  for (const t of triggers) {
    const hit = haystack.find((h) => t.needles.some((n) => h.text.includes(n)));
    t.mentionedIn = hit ? hit.heading : null;
  }
  return triggers;
}

function commitsBetween(range) {
  if (!range.tip) return [];
  const spec = range.base === EMPTY_TREE || !isCommit(range.base) ? range.tip : `${range.base}..${range.tip}`;
  return (git(['rev-list', '--reverse', spec], { allowFail: true }) ?? '').split('\n').filter(Boolean);
}

// Если первые записи появились пачкой после нескольких шагов с кодом,
// их, скорее всего, писали в конце работы, а не в момент выбора.
// Смотрим на первое появление записей, поэтому поздние правки редактора вывод не меняют.
function orderNotes(range, commits, fresh) {
  if (fresh.length < 2 || commits.length > 200) return [];
  const names = (out) => out.split('\n').filter(Boolean);
  const steps = commits.map((c) => ({
    tree: c,
    files: names(git(['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', c])),
  }));
  if (range.worktree && range.tip) {
    steps.push({ tree: range.worktree, files: names(git(['diff', '--name-only', range.tip, range.worktree])) });
  }

  const wanted = new Set(fresh.map(recordKey));
  const files = [...new Set(fresh.map((r) => r.file))];
  let codeBefore = 0;
  for (const step of steps) {
    if (step.files.some((f) => f.startsWith(`${DIR}/`) && isTaskFile(f))) {
      const present = [...readJournal(step.tree, files).values()]
        .flatMap((doc) => doc.records)
        .filter((r) => wanted.has(recordKey(r)));
      if (present.length) {
        if (present.length < 2 || codeBefore < 2) return [];
        const n = present.length;
        return [
          t(
            `${n} ${plural(n, 'запись появилась', 'записи появились', 'записей появились')} одним шагом после ${codeBefore} ${plural(codeBefore, 'шага', 'шагов', 'шагов')} с кодом: проверь, не писали ли их в конце работы, а не в момент выбора`,
            `${n} entries appeared in one step after ${codeBefore} steps with code: check that they were not written at the end of the work instead of at the moment of choice`,
          ),
        ];
      }
    }
    if (step.files.some((f) => !f.startsWith(`${DIR}/`))) codeBefore += 1;
  }
  return [];
}

function codeStats(range, files, commits) {
  const stat = git(['diff', '--shortstat', '-M', range.base, range.target, ...codePathspec()]);
  const insertions = Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0);
  const deletions = Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0);
  return { commits: commits.length, uncommitted: Boolean(range.worktree), files, insertions, deletions };
}

// ---------------------------------------------------------------- отчёты

const byAttention = (a, b) => (BASIS_ORDER.get(a.basisType) ?? 0) - (BASIS_ORDER.get(b.basisType) ?? 0);

function groupByTask(records, journal) {
  const groups = new Map();
  for (const r of records) {
    if (!groups.has(r.file)) {
      const doc = journal.get(r.file);
      groups.set(r.file, { file: r.file, title: doc?.title ?? path.basename(r.file, '.md'), statement: doc?.statement ?? '', records: [] });
    }
    groups.get(r.file).records.push(r);
  }
  return [...groups.values()];
}

function buildReport(range) {
  const journalFiles = changedJournalFiles(range.base, range.target);
  const before = readJournal(range.base, journalFiles);
  const after = readJournal(range.target, journalFiles);
  const delta = journalDelta(before, after);
  for (const r of delta.changed) r.changed = true;
  const fresh = [...delta.added, ...delta.changed];

  const files = changedFiles(range.base, range.target);
  const added = addedLines(range.base, range.target);
  const commits = commitsBetween(range);

  const issues = lintRecords(fresh, after);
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

  const tasks = groupByTask(fresh, after);
  for (const task of tasks) task.records.sort(byAttention);

  return {
    project: path.basename(ROOT),
    range,
    tasks,
    records: fresh,
    issues,
    triggers: findTriggers(range.base, range.target, files, added, fresh),
    notes: orderNotes(range, commits, fresh),
    stats: codeStats(range, files, commits),
  };
}

const normalize = (s) => s.toLowerCase().replace(/[«»"“”„'`.,:;!?()]/g, '').replace(/\s+/g, ' ').trim();

// Связывает записи с их заменами по полю «заменяет». Ищем по всему журналу:
// замена обычно лежит в файле другой задачи.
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
  // Просьба переделать закрывается сама, когда у записи появляется замена.
  for (const r of all) r.redoOpen = r.review === 'redo' && !r.supersededBy;
}

function buildLog() {
  const journal = readJournal(snapshotWorktree());
  const all = [...journal.values()].flatMap((doc) => doc.records);
  linkSupersedes(all);
  const tasks = [...journal.values()]
    .filter((doc) => doc.records.length)
    .map((doc) => ({ file: doc.file, title: doc.title ?? path.basename(doc.file, '.md'), statement: doc.statement, records: doc.records }))
    .reverse();
  return { project: path.basename(ROOT), tasks, total: all.length, active: all.filter((r) => !r.supersededBy).length };
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function statsLine(stats) {
  const parts = [];
  if (stats.commits) parts.push(count(stats.commits, ['коммит', 'коммита', 'коммитов'], ['commit', 'commits']));
  if (stats.uncommitted) parts.push(t('есть незакоммиченное', 'uncommitted changes'));
  const n = stats.files.length;
  // Не «файлов кода»: сюда попадает всё вне журнала, в том числе документы и картинки.
  parts.push(t(`изменено файлов: ${n}`, `files changed: ${n}`));
  parts.push(`+${stats.insertions} −${stats.deletions}`);
  return parts.join(' · ');
}

// ---- текст

const tty = process.stdout.isTTY;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint('1');
const dim = paint('2');
const red = paint('31');
const yellow = paint('33');
const green = paint('32');

// «переделать — Кирилл, 2026-12-18: «храни на диске»» на языке сообщений.
function markText(m) {
  if (!m.type) return m.raw;
  const who = [m.who, m.date].filter(Boolean).join(', ');
  const quote = m.comment ? t(`: «${m.comment}»`, `: “${m.comment}”`) : '';
  return `${markLabel(m.type)}${who ? ` — ${who}` : ''}${quote}`;
}

function recordText(r) {
  const lines = [];
  const label = basisLabel(r.basisType).toUpperCase();
  const status = r.supersededBy
    ? dim(t(` (заменено: «${r.supersededBy}»)`, ` (superseded by “${r.supersededBy}”)`))
    : r.changed
      ? dim(t(' (изменена)', ' (edited)'))
      : '';
  lines.push(`  ${bold(r.heading)}${status}`);
  lines.push(`    ${dim(t('вместо:', 'instead:'))} ${r.instead || '—'}`);
  lines.push(`    ${dim(t('основание:', 'basis:'))} ${r.basisType === 'default' ? yellow(label) : label}${r.basisText ? ` — ${r.basisText}` : ''}`);
  if (r.supersedes) lines.push(`    ${dim(t('заменяет:', 'supersedes:'))} ${r.supersedes}`);
  if (r.extra) lines.push(`    ${dim(r.extra)}`);
  for (const m of r.marks ?? []) {
    const text = markText(m);
    lines.push(`    ${dim(t('отметка:', 'mark:'))} ${m.type === 'redo' && r.redoOpen ? yellow(text) : text}`);
  }
  return lines.join('\n');
}

function tasksText(tasks) {
  const out = [];
  for (const task of tasks) {
    out.push('', bold(task.title) + dim(`  ${task.file}`));
    if (task.statement) out.push(dim(`${t('Постановка', 'Task')}: ${task.statement}`));
    for (const r of task.records) out.push('', recordText(r));
  }
  return out;
}

function reportText(rep) {
  const out = [];
  out.push(bold(`${t('Дельта решений', 'Decision delta')} · ${rep.project}`));
  out.push(dim(`${rep.range.baseLabel} → ${rep.range.targetLabel} · ${statsLine(rep.stats)}`));

  if (rep.tasks.length) out.push(...tasksText(rep.tasks));
  else out.push('', t('Новых решений нет.', 'No new decisions.'));

  if (rep.triggers.length) {
    out.push('', bold(t('Возможно, решено молча', 'Possibly decided silently')));
    for (const tr of rep.triggers) {
      const mark = tr.mentionedIn ? green('✓') : yellow('?');
      const note = tr.mentionedIn ? t(`упомянуто в «${tr.mentionedIn}»`, `mentioned in “${tr.mentionedIn}”`) : t('записи нет', 'no entry');
      out.push(`  ${mark} ${tr.text} ${dim(`(${tr.where})`)} — ${note}`);
    }
  }

  if (rep.issues.length || rep.notes.length) {
    out.push('', bold(t('Замечания', 'Issues')));
    for (const i of rep.issues) {
      const mark = i.level === 'error' ? red('✗') : yellow('!');
      const where = i.heading ? t(`«${i.heading}»`, `“${i.heading}”`) : i.file;
      out.push(`  ${mark} ${where}: ${i.msg}`);
    }
    for (const n of rep.notes) out.push(`  ${yellow('!')} ${n}`);
  }
  return out.join('\n');
}

const logSummary = (log) =>
  t(
    `${log.total} ${plural(log.total, 'запись', 'записи', 'записей')}, действует ${log.active}`,
    `${count(log.total, [], ['entry', 'entries'])}, ${log.active} in effect`,
  );

function logText(log) {
  const out = [bold(`${t('Журнал решений', 'Decision log')} · ${log.project}`)];
  out.push(dim(logSummary(log)));
  if (log.tasks.length) out.push(...tasksText(log.tasks));
  else out.push('', t('Журнал пуст.', 'The log is empty.'));
  return out.join('\n');
}

// ---- JSON для приложения

const recordJson = (r) => ({
  file: r.file,
  line: r.line,
  heading: r.heading,
  instead: r.instead,
  basisType: r.basisType ?? 'none',
  basisLabel: basisLabel(r.basisType),
  basisText: r.basisType ? r.basisText : r.basis,
  supersedes: r.supersedes,
  supersededBy: r.supersededBy ?? null,
  extra: r.extra,
  changed: Boolean(r.changed),
  marks: (r.marks ?? []).map((m) => ({ type: m.type ?? 'unknown', who: m.who, date: m.date, comment: m.comment, raw: m.raw })),
  // Последняя отметка: agree, redo или null. redoOpen — просьба переделать ещё не выполнена.
  review: r.review ?? null,
  redoOpen: Boolean(r.redoOpen),
});

const taskJson = (task) => ({ file: task.file, title: task.title, statement: task.statement, records: task.records.map(recordJson) });

function reportJson(rep) {
  return {
    project: rep.project,
    base: rep.range.baseLabel,
    target: rep.range.targetLabel,
    stats: { ...rep.stats, line: statsLine(rep.stats) },
    tasks: rep.tasks.map(taskJson),
    triggers: rep.triggers.map((tr) => ({ text: tr.text, location: tr.where, mentionedIn: tr.mentionedIn })),
    issues: rep.issues,
    notes: rep.notes,
  };
}

function logJson(log) {
  return { project: log.project, total: log.total, active: log.active, summary: logSummary(log), tasks: log.tasks.map(taskJson) };
}

function otherWorktrees() {
  const out = git(['worktree', 'list', '--porcelain'], { allowFail: true }) ?? '';
  const result = [];
  for (const block of out.split('\n\n')) {
    const lines = block.split('\n');
    const dir = lines.find((l) => l.startsWith('worktree '))?.slice(9);
    if (!dir || lines.includes('bare') || lines.some((l) => l.startsWith('prunable'))) continue;
    if (!fs.existsSync(dir) || fs.realpathSync(dir) === ROOT) continue;
    const ref = lines.find((l) => l.startsWith('branch '))?.slice(7) ?? null;
    result.push({ path: fs.realpathSync(dir), branch: ref ? ref.replace(/^refs\/heads\//, '') : null });
  }
  return result;
}

// Время без долей секунды: так его читает приложение.
const isoTime = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// Пути, которые отличаются от HEAD, включая новые файлы. where сужает поиск до папки или файла.
function dirtyPaths(where = null) {
  const out = git(['status', '--porcelain', '-z', '--untracked-files=all', ...(where ? ['--', where] : [])], { allowFail: true }) ?? '';
  return out.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3));
}

// Когда в рабочей копии последний раз что-то меняли и не закоммитили.
function newestChange(paths) {
  let newest = 0;
  for (const file of paths.slice(0, 300)) {
    try {
      newest = Math.max(newest, fs.statSync(path.join(ROOT, file)).mtimeMs);
    } catch {
      // удалённый или переименованный файл: времени у него нет
    }
  }
  return newest ? isoTime(newest) : null;
}

// Задачи журнала из рабочей копии: по строке на файл, в котором есть хотя бы одна запись.
// Читаем с диска: так видно и то, что ещё не закоммичено.
function listTasks() {
  const journal = path.join(ROOT, DIR);
  if (!fs.existsSync(journal)) return [];

  const dirty = new Set(dirtyPaths(`${DIR}/`));
  const committed = new Map();
  const history = git(['log', '--format=%x00%cI', '--name-only', '--', `${DIR}/`], { allowFail: true }) ?? '';
  for (const chunk of history.split('\0').slice(1)) {
    const [date, ...names] = chunk.split('\n');
    for (const name of names.filter(Boolean)) if (!committed.has(name)) committed.set(name, date.trim());
  }

  const docs = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const file = path.relative(ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (entry.name !== '.tool') walk(full);
        continue;
      }
      if (!isTaskFile(file)) continue;
      const doc = parseFile(fs.readFileSync(full, 'utf8'), file);
      if (doc.records.length) docs.push({ doc, file, full, name: entry.name });
    }
  };
  walk(journal);
  // Закрыта ли просьба переделать, видно только по журналу целиком.
  linkSupersedes(docs.flatMap(({ doc }) => doc.records));

  const tasks = [];
  for (const { doc, file, full, name } of docs) {
    const uncommitted = dirty.has(file);
    const named = /^(\d{4}-\d{2}-\d{2})/.exec(name)?.[1];
    const date =
      (uncommitted ? isoTime(fs.statSync(full).mtimeMs) : committed.get(file)) ?? (named ? `${named}T12:00:00Z` : null);
    tasks.push({
      id: `task:${file}`,
      file,
      title: doc.title ?? path.basename(file, '.md'),
      date,
      records: doc.records.length,
      preview: doc.records.map((r) => r.heading).join(' · '),
      // По подписи приложение понимает, что в задаче появилось что-то, чего человек ещё не видел.
      signature: crypto.createHash('sha1').update(doc.records.map((r) => recordKey(r) + recordBody(r)).join('\n')).digest('hex').slice(0, 16),
      uncommitted,
      // Сколько решений человек просил переделать, а агент ещё не заменил.
      redo: doc.records.filter((r) => r.redoOpen).length,
    });
  }
  const time = (task) => (task.date ? Date.parse(task.date) : 0);
  return tasks.sort((a, b) => time(b) - time(a) || (a.file < b.file ? 1 : -1));
}

// Всё, что в проекте можно открыть: задачи журнала и работа, которой ещё нет в основной ветке
// (другие ветки и рабочие копии).
function buildListing() {
  const head = git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })?.trim() ?? null;
  const branch = head ? git(['rev-parse', '--abbrev-ref', 'HEAD']).trim() : null;
  const main = defaultBranch();
  const home = ROOT;
  const items = [];
  const commits = (n) => count(n, ['коммит', 'коммита', 'коммитов'], ['commit', 'commits']);
  const over = (n) => t(`${commits(n)} поверх ${main}`, `${commits(n)} ahead of ${main}`);

  // Папка, в которой открыта ветка: что в ней есть сверх основной ветки, включая незакоммиченное.
  const checkout = (id, kind, title, place) => {
    const range = resolveRange();
    const ahead = main ? Number(git(['rev-list', '--count', `${main}..HEAD`], { allowFail: true }) ?? 0) : 0;
    // Папка, где нет ничего сверх основной ветки, — не работа.
    if (!ahead && !range.worktree) return;
    const headings = newRecordHeadings(range.base, range.target);
    const committed = git(['log', '-1', '--format=%cI'], { allowFail: true })?.trim() || null;
    items.push({
      id,
      kind,
      title,
      meta: [ahead ? over(ahead) : null, range.worktree ? t('есть незакоммиченное', 'uncommitted changes') : null, place]
        .filter(Boolean)
        .join(' · '),
      range: `${range.baseLabel} → ${range.targetLabel}`,
      preview: headings.join(' · '),
      date: (range.worktree ? newestChange(dirtyPaths()) : null) ?? committed,
      records: headings.length,
      args: [],
      cwd: ROOT,
    });
  };

  // Открытая папка стоит на своей ветке, а не на основной: её работа тоже ещё не в основной.
  if (head && main && branch !== main.replace(/^origin\//, '')) {
    checkout('current', 'current', branch === 'HEAD' ? t('без ветки', 'detached HEAD') : branch, t('открыта в этой папке', 'checked out in this folder'));
  }

  const busy = new Set(branch && branch !== 'HEAD' ? [branch] : []);
  for (const tree of otherWorktrees().slice(0, 12)) {
    if (tree.branch) busy.add(tree.branch);
    ROOT = tree.path;
    try {
      checkout(
        `worktree:${tree.path}`,
        'worktree',
        tree.branch ?? path.basename(tree.path),
        t(`отдельная папка ${path.basename(tree.path)}`, `separate folder ${path.basename(tree.path)}`),
      );
    } catch (err) {
      if (!(err instanceof Fail)) throw err;
    } finally {
      ROOT = home;
    }
  }

  if (main) {
    const refs = git(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(committerdate:iso-strict)', 'refs/heads']);
    let shown = 0;
    for (const line of refs.split('\n').filter(Boolean)) {
      const [name, date] = line.split('\t');
      if (name === main || busy.has(name) || shown >= 30) continue;
      const ahead = Number(git(['rev-list', '--count', `${main}..${name}`], { allowFail: true }) ?? 0);
      const fork = ahead ? git(['merge-base', main, name], { allowFail: true })?.trim() : null;
      if (!fork) continue;
      const headings = newRecordHeadings(fork, name);
      items.push({
        id: `branch:${name}`,
        kind: 'branch',
        title: name,
        meta: over(ahead),
        range: `${main} (${short(fork)}) → ${name}`,
        preview: headings.join(' · '),
        date,
        records: headings.length,
        args: [`${fork}..${name}`],
        cwd: ROOT,
      });
      shown += 1;
    }
  }
  // Сверху то, что двигалось последним.
  const time = (item) => (item.date ? Date.parse(item.date) : 0);
  items.sort((a, b) => time(b) - time(a));

  const initialized = fs.existsSync(path.join(ROOT, DIR));
  return {
    project: path.basename(ROOT),
    root: ROOT,
    initialized,
    // Копия утилиты в проекте старее этой: правила не знают о новых командах, например об отметках.
    rulesOutdated: initialized && rulesVersion() < VERSION,
    rulesVersion: initialized ? rulesVersion() : null,
    kitVersion: VERSION,
    // Что изменится в инструкциях, если их обновить.
    rulesChanges: initialized ? CHANGES.filter((c) => c.version > rulesVersion()).map((c) => c[LANG]) : [],
    // Файлы агентов, в которые вписан блок правил.
    agentFiles: AGENT_FILES.filter((f) => /<!-- decisions:begin -->/.test(readText(path.join(ROOT, f)))),
    // На каком языке в проекте пишутся записи.
    journalLanguage: initialized ? detectLang(path.join(ROOT, DIR)) ?? 'en' : null,
    branch,
    defaultBranch: main,
    journalTotal: journalTotal(),
    tasks: listTasks(),
    items,
  };
}

const AGENT_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// Версия копии утилиты в проекте. Ищем строку, а не сравниваем файлы целиком:
// форматтер проекта может переписать копию по-своему.
function rulesVersion() {
  const copy = path.join(ROOT, DIR, '.tool', 'decisions.mjs');
  try {
    if (fs.realpathSync(copy) === SELF) return VERSION;
    // Копии без номера появились до того, как версии начали считать: это первая версия.
    return Number(/\bconst VERSION\s*=\s*(\d+)/.exec(fs.readFileSync(copy, 'utf8'))?.[1] ?? 1);
  } catch {
    return 0;
  }
}

// Страница одной задачи: все её записи и то, что известно об изменениях, вместе с которыми
// она писалась, — незакоммиченная работа и коммиты, тронувшие файл задачи.
function buildTask(file) {
  const log = buildLog();
  const task = log.tasks.find((t) => t.file === file);
  if (!task) throw new Fail(t(`В журнале нет задачи ${file}`, `There is no task ${file} in the log`));

  const dirty = dirtyPaths(file).length > 0;
  const commits = (git(['log', '--first-parent', '-n', '5', '--format=%H', '--', file], { allowFail: true }) ?? '')
    .split('\n')
    .filter(Boolean);
  const ranges = [...(dirty ? [resolveRange()] : []), ...commits.map((sha) => resolveRange(null, sha))];

  const triggers = new Map();
  const issues = new Map();
  const notes = new Set();
  const files = new Map();
  for (const range of ranges) {
    const rep = buildReport(range);
    for (const t of rep.triggers) triggers.set(`${t.text}\n${t.where}`, t);
    for (const i of rep.issues.filter((i) => i.file === file)) issues.set(`${i.heading}\n${i.msg}`, i);
    for (const n of rep.notes) notes.add(n);
    for (const f of rep.stats.files) if (!files.has(f.path)) files.set(f.path, f);
  }
  // Ярлык говорит только то, что известно точно: файлы менялись рядом с задачей, а не «ради неё».
  const filesLabel =
    dirty && commits.length
      ? t('Менялось вместе с задачей', 'Changed along with the task')
      : dirty
        ? t('Не закоммичено вместе с задачей', 'Uncommitted along with the task')
        : commits.length > 1
          ? t('Менялось в тех же коммитах', 'Changed in the same commits')
          : t('Менялось в том же коммите', 'Changed in the same commit');

  return {
    project: log.project,
    base: '',
    target: '',
    stats: { line: '', files: [...files.values()], filesLabel },
    tasks: [taskJson(task)],
    triggers: [...triggers.values()].map((tr) => ({ text: tr.text, location: tr.where, mentionedIn: tr.mentionedIn })),
    issues: [...issues.values()],
    notes: [...notes],
  };
}

// ---- HTML

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const CSS = `
:root{--bg:#f7f5f1;--card:#fffdfa;--fg:#1d1b18;--muted:#716c63;--line:#e2ddd3;--default:#b45309;--tried:#1d5fa8;--constraint:#6d4aa8;--human:#2c7a52;--developer:#2c7a52;--team:#0f766e;--none:#b42318;--err:#b42318;--warn:#8a6100}
@media (prefers-color-scheme:dark){:root{--bg:#161513;--card:#1f1d1a;--fg:#ece8e1;--muted:#9a948a;--line:#33302b;--default:#f0a24a;--tried:#7fb2ee;--constraint:#b79cf0;--human:#74c69a;--developer:#74c69a;--team:#5ec4b6;--none:#f2867c;--err:#f2867c;--warn:#e0b84c}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:760px;margin:0 auto;padding:40px 20px 80px}
h1{font-size:28px;line-height:1.2;margin:0 0 6px;letter-spacing:-.01em}
.meta{color:var(--muted);font-size:14px}
.chips{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:14px;font-size:14px}
.chip{color:var(--c);font-weight:600}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:44px 0 4px;font-weight:600}
.task{margin-top:36px}
.task h3{font-size:20px;line-height:1.3;margin:0 0 4px}
.statement{color:var(--muted);margin:0 0 14px}
.rec{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--c);border-radius:8px;padding:14px 18px;margin:10px 0}
.default{--c:var(--default)}.tried{--c:var(--tried)}.constraint{--c:var(--constraint)}.human{--c:var(--human)}.developer{--c:var(--developer)}.team{--c:var(--team)}.none{--c:var(--none)}
.badge{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--c)}
.rec h4{font-size:17px;line-height:1.35;margin:4px 0 8px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0;font-size:15px}
dt{color:var(--muted)}dd{margin:0;min-width:0;overflow-wrap:anywhere}
.superseded{opacity:.55}.superseded h4{text-decoration:line-through}
ul{list-style:none;padding:0;margin:0}
li{padding:9px 0 9px 26px;border-bottom:1px solid var(--line);font-size:15px;position:relative;overflow-wrap:anywhere}
li .mark{position:absolute;left:2px;font-weight:700}
.err{color:var(--err)}.warn{color:var(--warn)}.ok{color:var(--human)}
.where{color:var(--muted);font-size:13px}
details{margin-top:44px}
summary{cursor:pointer;color:var(--muted);font-size:14px}
details li{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding-left:26px}
.empty{color:var(--muted);padding:18px 0}
`;

function page(title, body) {
  return `<!doctype html>
<html lang="${LANG}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body><main>
${body}
</main></body>
</html>
`;
}

function recordHtml(r) {
  const cls = r.basisType ?? 'none';
  const state = r.supersededBy ? ' superseded' : '';
  const rows = [`<dt>${t('вместо', 'instead')}</dt><dd>${esc(r.instead || '—')}</dd>`];
  rows.push(`<dt>${t('основание', 'basis')}</dt><dd>${esc(r.basisText || (r.basisType ? '—' : r.basis || '—'))}</dd>`);
  if (r.supersedes) rows.push(`<dt>${t('заменяет', 'supersedes')}</dt><dd>${esc(r.supersedes)}</dd>`);
  if (r.supersededBy) rows.push(`<dt>${t('заменено', 'superseded by')}</dt><dd>${esc(r.supersededBy)}</dd>`);
  if (r.extra) rows.push(`<dt>${t('ещё', 'more')}</dt><dd>${esc(r.extra)}</dd>`);
  for (const m of r.marks ?? []) rows.push(`<dt>${t('отметка', 'mark')}</dt><dd>${esc(markText(m))}</dd>`);
  const badge = basisLabel(r.basisType) + (r.changed ? t(' · изменена', ' · edited') : '');
  return `<article class="rec ${cls}${state}">
<div class="badge">${esc(badge)}</div>
<h4>${esc(r.heading)}</h4>
<dl>${rows.join('')}</dl>
</article>`;
}

function tasksHtml(tasks) {
  return tasks
    .map(
      (task) => `<section class="task">
<h3>${esc(task.title)}</h3>
${task.statement ? `<p class="statement">${esc(task.statement)}</p>` : ''}
${task.records.map(recordHtml).join('\n')}
</section>`,
    )
    .join('\n');
}

function chipsHtml(records) {
  const counts = new Map();
  for (const r of records) counts.set(r.basisType ?? 'none', (counts.get(r.basisType ?? 'none') ?? 0) + 1);
  const order = ['none', ...BASIS_TYPES.map((t) => t.id)];
  const chips = order
    .filter((id) => counts.has(id))
    .map((id) => `<span class="chip ${id}">${esc(basisLabel(id === 'none' ? null : id))}: ${counts.get(id)}</span>`);
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}

function reportHtml(rep) {
  const body = [];
  const title = `${t('Дельта решений', 'Decision delta')} · ${rep.project}`;
  body.push(`<header>
<h1>${esc(title)}</h1>
<div class="meta">${esc(rep.range.baseLabel)} → ${esc(rep.range.targetLabel)} · ${esc(statsLine(rep.stats))}</div>
${chipsHtml(rep.records)}
</header>`);

  body.push(rep.tasks.length ? tasksHtml(rep.tasks) : `<p class="empty">${t('Новых решений нет.', 'No new decisions.')}</p>`);

  if (rep.triggers.length) {
    const items = rep.triggers.map((tr) => {
      const mark = tr.mentionedIn ? '<span class="mark ok">✓</span>' : '<span class="mark warn">?</span>';
      const note = tr.mentionedIn
        ? t(`упомянуто в «${esc(tr.mentionedIn)}»`, `mentioned in “${esc(tr.mentionedIn)}”`)
        : t('записи нет', 'no entry');
      return `<li>${mark}${esc(tr.text)} — ${note}<div class="where">${esc(tr.where)}</div></li>`;
    });
    body.push(`<h2>${t('Возможно, решено молча', 'Possibly decided silently')}</h2><ul>${items.join('')}</ul>`);
  }

  if (rep.issues.length || rep.notes.length) {
    const items = rep.issues.map((i) => {
      const mark = i.level === 'error' ? '<span class="mark err">✗</span>' : '<span class="mark warn">!</span>';
      const where = i.heading ? t(`«${esc(i.heading)}»`, `“${esc(i.heading)}”`) : esc(i.file);
      return `<li>${mark}${where}: ${esc(i.msg)}</li>`;
    });
    for (const n of rep.notes) items.push(`<li><span class="mark warn">!</span>${esc(n)}</li>`);
    body.push(`<h2>${t('Замечания', 'Issues')}</h2><ul>${items.join('')}</ul>`);
  }

  if (rep.stats.files.length) {
    const items = rep.stats.files.map((f) => `<li><span class="mark">${esc(f.status)}</span>${esc(f.path)}</li>`);
    body.push(`<details><summary>${t('Код', 'Code')}: ${esc(statsLine(rep.stats))}</summary><ul>${items.join('')}</ul></details>`);
  }
  return page(title, body.join('\n'));
}

function logHtml(log) {
  const body = [];
  const title = `${t('Журнал решений', 'Decision log')} · ${log.project}`;
  body.push(`<header>
<h1>${esc(title)}</h1>
<div class="meta">${esc(logSummary(log))}</div>
</header>`);
  body.push(log.tasks.length ? tasksHtml(log.tasks) : `<p class="empty">${t('Журнал пуст.', 'The log is empty.')}</p>`);
  return page(title, body.join('\n'));
}

function writeHtml(html, option, name) {
  const file = option === true ? path.join(os.tmpdir(), `decisions-${path.basename(ROOT)}-${name}.html`) : path.resolve(option);
  fs.writeFileSync(file, html);
  return file;
}

function openFile(file) {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  try {
    execFileSync(opener, [file], { stdio: 'ignore' });
  } catch {
    console.error(t(`Не получилось открыть ${file}`, `Could not open ${file}`));
  }
}

// ---------------------------------------------------------------- команды

function cmdShow(pos, opt) {
  const rep = buildReport(resolveRange(pos[0], opt.commit));
  if (opt.json) return console.log(JSON.stringify(reportJson(rep)));
  console.log(reportText(rep));
  if (opt.html || opt.open) {
    const file = writeHtml(reportHtml(rep), opt.html ?? true, 'show');
    console.log(`\nHTML: ${file}`);
    if (opt.open) openFile(file);
  }
}

function cmdCheck(pos, opt) {
  const rep = buildReport(resolveRange(pos[0], opt.commit));
  console.log(reportText(rep));
  const errors = rep.issues.filter((i) => i.level === 'error').length;
  const warnings = rep.issues.length - errors + rep.notes.length;
  const silent = rep.triggers.filter((tr) => !tr.mentionedIn).length;
  console.log(
    `\n${t(
      `Ошибок: ${errors}, предупреждений: ${warnings}, изменений без записи: ${silent}`,
      `Errors: ${errors}, warnings: ${warnings}, changes without an entry: ${silent}`,
    )}`,
  );
  if (errors) process.exitCode = 1;
}

function cmdList() {
  console.log(JSON.stringify(buildListing()));
}

function cmdTask(pos) {
  if (!pos[0]) throw new Fail(t('Укажи файл задачи: task decisions/ГГГГ-ММ-ДД-имя.md', 'Name the task file: task decisions/YYYY-MM-DD-name.md'));
  console.log(JSON.stringify(buildTask(pos[0])));
}

function cmdLog(pos, opt) {
  const log = buildLog();
  if (opt.json) return console.log(JSON.stringify(logJson(log)));
  console.log(logText(log));
  if (opt.html || opt.open) {
    const file = writeHtml(logHtml(log), opt.html ?? true, 'log');
    console.log(`\nHTML: ${file}`);
    if (opt.open) openFile(file);
  }
}

// ---- отметки человека

// Строки отметок пишутся на языке правил журнала, а не на языке сообщений.
function journalLang() {
  return detectLang(path.join(ROOT, DIR)) ?? LANG;
}

// Решения, которые человек просил переделать и которые ещё ничем не заменены.
function cmdTodo(pos, opt) {
  const open = buildLog().tasks.flatMap((task) => task.records.filter((r) => r.redoOpen).map((r) => ({ task, r })));
  if (opt.json) {
    return console.log(JSON.stringify(open.map(({ task, r }) => ({ task: task.title, ...recordJson(r) }))));
  }
  if (!open.length) {
    console.log(t('Открытых отметок нет: человек не просил ничего переделать.', 'No open marks: nothing was asked to be redone.'));
    return;
  }

  const out = [bold(t(`Человек просит переделать: ${open.length}`, `Asked to redo: ${open.length}`))];
  for (const { task, r } of open) {
    out.push('', `  ${bold(r.heading)}`);
    out.push(`    ${dim(t('задача:', 'task:'))} ${task.title} (${r.file}:${r.line})`);
    out.push(`    ${dim(t('основание:', 'basis:'))} ${basisLabel(r.basisType)}${r.basisText ? ` — ${r.basisText}` : ''}`);
    out.push(`    ${dim(t('отметка:', 'mark:'))} ${yellow(markText(r.marks.at(-1)))}`);
  }
  out.push(
    '',
    t(
      `Перескажи их человеку и спроси, что делать: переделать сейчас, отложить или оставить как есть. Как поступить в каждом случае, написано в ${DIR}/README.md, раздел «Marks from a person».`,
      `Tell the person about these and ask what to do: redo now, postpone, or keep as is. What to do in each case is in ${DIR}/README.md, section “Marks from a person”.`,
    ),
  );
  console.log(out.join('\n'));
}

// Запись по «файл:строка» или по файлу и заголовку.
function findRecord(target, heading) {
  const m = /^(.*?)(?::(\d+))?$/.exec(target);
  const full = path.resolve(process.cwd(), m[1]);
  const rel = path.relative(ROOT, full).split(path.sep).join('/');
  if (!fs.existsSync(full) || !isTaskFile(rel) || rel.startsWith('..')) {
    throw new Fail(t(`Нет файла задачи ${m[1]}`, `No task file ${m[1]}`));
  }
  const text = fs.readFileSync(full, 'utf8');
  const doc = parseFile(text, rel);
  if (heading) {
    const found = doc.records.filter((r) => r.heading.normalize('NFC') === heading.normalize('NFC'));
    if (found.length === 1) return { full, rel, text, rec: found[0] };
    throw new Fail(
      found.length
        ? t(`В ${rel} несколько записей «${heading}»: укажи строку`, `${rel} has several entries “${heading}”: give the line`)
        : t(`В ${rel} нет записи «${heading}»`, `There is no entry “${heading}” in ${rel}`),
    );
  }
  if (m[2]) {
    const rec = doc.records.find((r) => r.line === Number(m[2]));
    if (rec) return { full, rel, text, rec };
    throw new Fail(t(`В ${rel} на строке ${m[2]} нет заголовка записи`, `There is no entry heading at ${rel}:${m[2]}`));
  }
  throw new Fail(t('Укажи запись: <файл>:<строка> или --heading «заголовок»', 'Name the entry: <file>:<line> or --heading "heading"'));
}

// Строка отметки встаёт сразу после последней непустой строки записи.
function insertLine(text, rec, line) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let last = rec.line - 1;
  let fence = false;
  for (let i = rec.line; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fence = !fence;
    if (!fence && /^#{1,2}\s/.test(lines[i])) break;
    if (lines[i].trim()) last = i;
  }
  lines.splice(last + 1, 0, line);
  return lines.join(eol);
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function cmdMark(pos, opt) {
  const [target, kind] = pos;
  const type = MARK_TYPES.find((m) => m.aliases.includes(String(kind ?? '').toLowerCase()))?.id;
  if (!target || !type) {
    throw new Fail(
      t(
        'Использование: mark <файл>:<строка> agree|redo [--comment «что поменять»]',
        'Usage: mark <file>:<line> agree|redo [--comment "what to change"]',
      ),
    );
  }
  const comment = (opt.comment ?? pos.slice(2).join(' ')).replace(/\s+/g, ' ').trim();
  if (type === 'redo' && !comment) {
    throw new Fail(t('Для отметки «переделать» нужен комментарий: что поменять', 'A redo mark needs a comment: what to change'));
  }
  const { full, rel, text, rec } = findRecord(target, opt.heading);
  const result = { file: rel, line: rec.line, heading: rec.heading, type, written: false, committed: false, commit: null, note: null };

  const last = rec.marks.at(-1);
  if (last && last.type === type && (type === 'agree' || last.comment === comment)) {
    result.note = t('Такая отметка уже стоит, ничего не менял.', 'This mark is already there, nothing changed.');
    return printMark(result, opt);
  }

  // Чужие незакоммиченные правки в файле задачи не должны уехать в коммит отметки.
  const dirtyBefore = dirtyPaths(rel).length > 0;
  const lang = journalLang();
  const who = (git(['config', 'user.name'], { allowFail: true }) ?? '').trim() || os.userInfo().username;
  const quoted = comment ? (lang === 'ru' ? `: «${comment}»` : `: "${comment}"`) : '';
  const line = `${lang === 'ru' ? 'отметка' : 'mark'}: ${markLabel(type, lang)} — ${who}, ${today()}${quoted}`;
  fs.writeFileSync(full, insertLine(text, rec, line));
  result.written = true;

  if (dirtyBefore) {
    result.note = t(
      'Отметка записана, но не закоммичена: в файле задачи уже были незакоммиченные правки.',
      'The mark was written but not committed: the task file already had uncommitted changes.',
    );
    return printMark(result, opt);
  }
  const heading = rec.heading.length > 60 ? `${rec.heading.slice(0, 59)}…` : rec.heading;
  const subject = lang === 'ru' ? `Отметка «${markLabel(type, 'ru')}»: ${heading}` : `Mark "${markLabel(type, 'en')}": ${heading}`;
  try {
    git(['commit', '-q', '-m', subject, '--', rel]);
    result.committed = true;
    result.commit = short('HEAD');
  } catch (err) {
    if (!(err instanceof Fail)) throw err;
    const detail = err.message.split('\n').slice(1).join(' ').trim() || err.message;
    result.note = t(`Отметка записана, но не закоммичена: ${detail}`, `The mark was written but not committed: ${detail}`);
  }
  printMark(result, opt);
}

function printMark(result, opt) {
  if (opt.json) return console.log(JSON.stringify(result));
  if (result.committed) {
    console.log(
      t(
        `Отметка «${markLabel(result.type)}» записана и закоммичена (${result.commit}): «${result.heading}»`,
        `Mark "${markLabel(result.type)}" written and committed (${result.commit}): “${result.heading}”`,
      ),
    );
  }
  if (result.note) console.log(result.note);
}

// ---- установка

const LANGUAGE_NAMES = { en: 'English', ru: 'Russian' };
const LANGUAGE_NAMES_RU = { en: 'английский', ru: 'русский' };

// Правила написаны на английском, а записи — на языке журнала. Этот раздел говорит агенту,
// как называются поля и типы на языке журнала. У английского журнала названия те же.
function languageSection(lang) {
  const name = LANGUAGE_NAMES[lang];
  const head = `## Language of the log

This log is kept in ${name}. Write the task statement, entry headings and field values in ${name}, whatever language these rules are in. The language is set in \`{{DIR}}/config.json\`.`;
  if (lang === 'en') return head;
  const field = (en, local) => `| \`${en}\` | \`${local}\` |`;
  const rows = [
    field('Task:', 'Постановка:'),
    field('instead:', 'вместо:'),
    field('basis:', 'основание:'),
    field('supersedes:', 'заменяет:'),
    field('mark:', 'отметка:'),
    ...BASIS_TYPES.filter((b) => b.id !== 'human').map((b) => field(b.en, b[lang])),
    ...MARK_TYPES.map((m) => field(m.en, m[lang])),
  ];
  return `${head}

Field names, basis types and marks are written in ${name} too. The rules below use the English names; in the log, use these:

| In these rules | In the log |
|---|---|
${rows.join('\n')}

Older entries may use earlier type names (\`по умолчанию\`, \`пробовал\`, \`ограничение\`, \`сказал человек\`). Don't fix them; write new entries with the names above.`;
}

function upsertBlock(file, block) {
  const abs = path.join(ROOT, file);
  const existing = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  const pattern = /<!-- decisions:begin -->[\s\S]*?<!-- decisions:end -->/;
  let next;
  if (pattern.test(existing)) next = existing.replace(pattern, () => block);
  else if (existing.trim()) next = `${existing.trimEnd()}\n\n${block}\n`;
  else next = `${block}\n`;
  if (next === existing) return t('без изменений', 'unchanged');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, next);
  return existing ? t('дополнен', 'updated') : t('создан', 'created');
}

// Коммитит правила журнала и блок правил в файлах агентов, и больше ничего. Идёт через временный индекс:
// чужие незакоммиченные правки в тех же файлах в коммит не попадают и остаются в рабочей копии.
// Хуки проекта не запускаются: они форматируют код, а lint-staged на время коммита прячет
// незакоммиченную работу, которая может принадлежать агенту, работающему в проекте прямо сейчас.
function commitRules(message, agentFiles) {
  const tmp = path.join(os.tmpdir(), `decisions-commit-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: tmp };
  const head = git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })?.trim() ?? null;
  const pattern = /<!-- decisions:begin -->[\s\S]*?<!-- decisions:end -->/;
  try {
    git(head ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], { env });
    const rules = ['README.md', 'EDITOR.md', 'config.json', '.tool/decisions.mjs']
      .map((f) => `${DIR}/${f}`)
      .filter((f) => fs.existsSync(path.join(ROOT, f)));
    git(['add', '--', ...rules], { env });
    const paths = [...rules];

    for (const file of agentFiles) {
      const block = readText(path.join(ROOT, file)).match(pattern)?.[0];
      if (!block) continue;
      const base = head ? (git(['show', `HEAD:${file}`], { allowFail: true }) ?? '') : '';
      const mode = (head && git(['ls-tree', 'HEAD', '--', file], { allowFail: true })?.split(' ')[0]) || '100644';
      const next = pattern.test(base)
        ? base.replace(pattern, () => block)
        : base.trim()
          ? `${base.trimEnd()}\n\n${block}\n`
          : `${block}\n`;
      if (next === base) continue;
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: ROOT, input: next, encoding: 'utf8' }).trim();
      git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], { env });
      paths.push(file);
    }

    if (!git(['diff', '--cached', '--name-only', head ?? EMPTY_TREE], { env }).trim()) {
      return { committed: false, commit: null, note: null };
    }
    git(['commit', '-q', '--no-verify', '-m', message], { env });
    // Обычный индекс для этих путей приводим к новому HEAD. Рабочая копия не меняется.
    git(['reset', '-q', '--', ...paths]);
    return { committed: true, commit: short('HEAD'), note: null };
  } catch (err) {
    if (!(err instanceof Fail)) throw err;
    const detail = err.message.split('\n').slice(1).join(' ').trim() || err.message;
    return { committed: false, commit: null, note: t(`Файлы обновлены, но не закоммичены: ${detail}`, `Files updated but not committed: ${detail}`) };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function cmdInit(pos, opt) {
  if (VENDORED) throw new Fail(t('init запускается из набора, а не из копии внутри проекта', 'Run init from the kit, not from the copy inside a project'));
  setup(path.resolve(pos[0] ?? '.'), opt.dir);

  // Правила одни на всех, на английском. Язык журнала: --journal, иначе тот, что уже стоит
  // в проекте, иначе язык сообщений. Обновление правил язык журнала не меняет.
  const journal = path.join(ROOT, DIR);
  const journalLanguage = opt.journal ?? detectLang(journal) ?? opt.lang ?? 'en';
  LANG = opt.lang ?? journalLanguage;

  const template = (name) =>
    fs
      .readFileSync(path.join(SELF_DIR, 'templates', name), 'utf8')
      .replaceAll('{{LANGUAGE_SECTION}}', () => languageSection(journalLanguage).trim())
      .replaceAll('{{LANGUAGE}}', LANGUAGE_NAMES[journalLanguage])
      .replaceAll('{{DIR}}', DIR);
  fs.mkdirSync(path.join(journal, '.tool'), { recursive: true });

  const log = [];
  const before = { installed: fs.existsSync(path.join(journal, 'README.md')), version: rulesVersion(), language: detectLang(journal) };
  const config = readConfig(journal);
  // Смена языка переписывает правила и без --force: иначе раздел о языке в них устареет.
  const rewrite = opt.force || (opt.journal && detectLang(journal) && opt.journal !== detectLang(journal));
  if (config.language !== journalLanguage) {
    fs.writeFileSync(path.join(journal, 'config.json'), `${JSON.stringify({ ...config, language: journalLanguage }, null, 2)}\n`);
    log.push(`${DIR}/config.json: ${t(`язык журнала — ${LANGUAGE_NAMES_RU[journalLanguage]}`, `log language: ${LANGUAGE_NAMES[journalLanguage]}`)}`);
  }
  for (const name of ['README.md', 'EDITOR.md']) {
    const dst = path.join(journal, name);
    if (fs.existsSync(dst) && !rewrite) {
      log.push(`${DIR}/${name}: ${t('уже есть, не трогаю (--force перезапишет)', 'already exists, left as is (--force overwrites)')}`);
    } else {
      fs.writeFileSync(dst, template(name));
      log.push(`${DIR}/${name}: ${t('записан', 'written')}`);
    }
  }
  const tool = path.join(journal, '.tool', 'decisions.mjs');
  // В проекте самой утилиты на этом месте стоит ссылка на неё: копировать файл в самого себя нельзя.
  if (fs.existsSync(tool) && fs.realpathSync(tool) === SELF) {
    log.push(`${DIR}/.tool/decisions.mjs: ${t('ссылка на саму утилиту, не трогаю', 'a link to the tool itself, left as is')}`);
  } else {
    fs.copyFileSync(SELF, tool);
    log.push(`${DIR}/.tool/decisions.mjs: ${t('записан', 'written')}`);
  }

  const block = template('agents-block.md').trim();
  const known = AGENT_FILES.filter((f) => fs.existsSync(path.join(ROOT, f)));
  const agentFiles = known.length ? known : ['AGENTS.md', 'CLAUDE.md'];
  for (const file of agentFiles) {
    log.push(`${file}: ${upsertBlock(file, block)}`);
  }

  let result = { committed: false, commit: null, note: null };
  if (opt.commitRules) {
    const ru = journalLanguage === 'ru';
    const message = !before.installed
      ? ru ? 'Журнал решений: установка' : 'Decision log: install'
      : before.language && before.language !== journalLanguage
        ? ru ? `Журнал решений: записи на языке «${LANGUAGE_NAMES_RU[journalLanguage]}»` : `Decision log: entries in ${LANGUAGE_NAMES[journalLanguage]}`
        : ru ? `Журнал решений: инструкции для агента, версия ${VERSION}` : `Decision log: agent instructions, version ${VERSION}`;
    result = commitRules(message, agentFiles);
    log.push(
      result.committed
        ? t(`коммит ${result.commit}: ${message}`, `commit ${result.commit}: ${message}`)
        : (result.note ?? t('коммитить нечего: всё уже в истории', 'nothing to commit: it is all in history already')),
    );
  }
  if (opt.json) {
    console.log(JSON.stringify({ ...result, language: journalLanguage, version: VERSION }));
    return;
  }

  const run = `node ${DIR}/.tool/decisions.mjs`;
  console.log(t(`Журнал решений установлен в ${ROOT}\n`, `Decision log installed in ${ROOT}\n`));
  for (const line of log) console.log(`  ${line}`);
  console.log(
    t(
      `
Дальше:
  1. Работай с агентом как обычно. Правила он возьмёт из ${DIR}/README.md.
  2. Посмотреть дельту решений: ${run} show --open
  3. Перед слиянием открой новую сессию агента и напиши: «Выполни ${DIR}/EDITOR.md»
  4. Весь журнал целиком: ${run} log --open`,
      `
Next:
  1. Work with your agent as usual. It will take the rules from ${DIR}/README.md.
  2. See the decision delta: ${run} show --open
  3. Before merging, open a new agent session and say: "Follow ${DIR}/EDITOR.md"
  4. The whole log: ${run} log --open`,
    ),
  );
}

const HELP = () =>
  t(
    `Журнал решений

  init [путь] [--dir имя] [--force] [--journal en|ru] [--commit-rules]
                                      установить журнал в проект (запускается из набора);
                                      --journal задаёт язык, на котором пишутся записи,
                                      --commit-rules коммитит правила отдельным коммитом
  show [база | A..B] [--html [файл]] [--open]
                                      дельта решений: новые записи, изменения без записи, замечания
  check [база | A..B]                 то же самое, но с кодом возврата 1 при ошибках формата
  log [--html [файл]] [--open]        весь журнал, новые задачи сверху
  todo                                решения, которые человек просил переделать
  mark <файл>:<строка> agree|redo [--comment текст]
                                      поставить отметку под записью и закоммитить её
  list                                задачи журнала и несведённые ветки в JSON (для приложения)
  task <файл>                         одна задача: её записи и замечания к ним, в JSON (для приложения)

show, log и todo с --json печатают JSON; show --commit <коммит> показывает один коммит.
--lang en|ru выбирает язык сообщений. Правила для агента всегда на английском; язык журнала
хранится в config.json и меняется командой init --force --journal en|ru.

База по умолчанию: точка ответвления от основной ветки; на основной ветке — HEAD,
если есть незакоммиченные изменения, иначе предыдущий коммит. Сравнение идёт с рабочей
копией, включая незакоммиченные и новые файлы.`,
    `Decision log

  init [path] [--dir name] [--force] [--journal en|ru] [--commit-rules]
                                      install the log into a project (run from the kit);
                                      --journal sets the language entries are written in,
                                      --commit-rules commits the rules in a separate commit
  show [base | A..B] [--html [file]] [--open]
                                      decision delta: new entries, changes without an entry, issues
  check [base | A..B]                 the same, with exit code 1 on format errors
  log [--html [file]] [--open]        the whole log, newest tasks first
  todo                                decisions the person asked to redo
  mark <file>:<line> agree|redo [--comment text]
                                      add a mark under an entry and commit it
  list                                log tasks and unmerged branches as JSON (for the app)
  task <file>                         one task with its entries and issues, as JSON (for the app)

show, log and todo print JSON with --json; show --commit <commit> shows a single commit.
--lang en|ru picks the message language. Agent rules are always in English; the log language
is kept in config.json and changed with init --force --journal en|ru.

Default base: the fork point from the main branch; on the main branch, HEAD if there are
uncommitted changes, otherwise the previous commit. The comparison target is the working
copy, including uncommitted and new files.`,
  );

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--html') opt.html = /\.html?$/.test(argv[i + 1] ?? '') ? argv[++i] : true;
    else if (arg === '--open') opt.open = true;
    else if (arg === '--force') opt.force = true;
    else if (arg === '--json') opt.json = true;
    else if (arg === '--commit') opt.commit = argv[++i];
    else if (arg === '--commit-rules') opt.commitRules = true;
    else if (arg === '--dir') opt.dir = argv[++i];
    else if (arg === '--heading') opt.heading = argv[++i];
    else if (arg === '--comment') opt.comment = argv[++i] ?? '';
    else if (arg === '--journal') {
      opt.journal = argv[++i];
      if (!LANGS.includes(opt.journal)) throw new Fail(t(`Язык ${opt.journal}: есть en и ru`, `Language ${opt.journal}: en and ru are available`));
    } else if (arg === '--lang') {
      opt.lang = argv[++i];
      if (!LANGS.includes(opt.lang)) throw new Fail(t(`Язык ${opt.lang}: есть en и ru`, `Language ${opt.lang}: en and ru are available`));
    } else if (arg === '-h' || arg === '--help') opt.help = true;
    else if (arg.startsWith('--')) throw new Fail(t(`Неизвестный параметр ${arg}`, `Unknown option ${arg}`));
    else pos.push(arg);
  }
  return { pos, opt };
}

function main() {
  // Swift передаёт аргументы в разложенном виде: «й» приходит как «и» и отдельная краткая.
  // Без приведения к обычной форме заголовки с «й» и «ё» не находятся.
  const argv = process.argv.slice(2).map((arg) => arg.normalize('NFC'));
  // Язык нужен ещё до разбора параметров: на нём пишутся ошибки.
  const asked = argv[argv.indexOf('--lang') + 1];
  const guessed = VENDORED ? detectLang(path.dirname(SELF_DIR)) : detectLang(path.join(process.cwd(), DIR));
  LANG = (argv.includes('--lang') && LANGS.includes(asked) ? asked : guessed) ?? 'en';

  const [command, ...rest] = argv;
  const { pos, opt } = parseArgs(rest);
  if (!command || command === 'help' || command === '-h' || command === '--help' || opt.help) {
    console.log(HELP());
    return;
  }
  if (command === 'init') return cmdInit(pos, opt);

  const commands = { show: cmdShow, check: cmdCheck, log: cmdLog, list: cmdList, task: cmdTask, todo: cmdTodo, mark: cmdMark };
  if (!commands[command]) throw new Fail(`${t('Неизвестная команда', 'Unknown command')} ${command}\n\n${HELP()}`);
  setup(VENDORED ? path.dirname(SELF_DIR) : process.cwd(), opt.dir);
  if (!opt.lang) LANG = detectLang(path.join(ROOT, DIR)) ?? LANG;
  commands[command](pos, opt);
}

try {
  main();
} catch (err) {
  if (!(err instanceof Fail)) throw err;
  console.error(err.message);
  process.exitCode = 2;
}
