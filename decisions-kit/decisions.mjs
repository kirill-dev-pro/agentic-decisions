#!/usr/bin/env node
// Журнал решений: установка в проект, проверка записей и просмотр дельты.
// Без зависимостей, нужен Node 18+ и git.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fs.realpathSync(fileURLToPath(import.meta.url));
const SELF_DIR = path.dirname(SELF);
// Копия, которую init кладёт в проект, лежит в <журнал>/.tool/.
const VENDORED = path.basename(SELF_DIR) === '.tool';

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
      `В папке ${startDir} нет git-репозитория. Журнал решений строится по истории git, поэтому здесь показывать нечего. Открой папку, где лежит репозиторий проекта, или создай его командой git init.`,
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
    if (!isCommit(commit)) throw new Fail(`Не нашёл коммит ${commit}`);
    const parent = isCommit(`${commit}^1`) ? `${commit}^1` : EMPTY_TREE;
    const baseLabel = parent === EMPTY_TREE ? 'начало истории' : short(parent);
    return { base: parent, target: commit, tip: commit, worktree: null, baseLabel, targetLabel: short(commit) };
  }

  const head = git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })?.trim() ?? null;

  if (arg && arg.includes('..')) {
    const [a, b] = arg.split(/\.{2,3}/);
    const base = a || 'HEAD';
    const tip = b || 'HEAD';
    for (const rev of [base, tip]) {
      if (!isCommit(rev)) throw new Fail(`Не нашёл коммит ${rev}`);
    }
    return { base, target: tip, tip, worktree: null, baseLabel: base, targetLabel: tip };
  }

  const tree = snapshotWorktree();
  const headTree = head ? git(['rev-parse', 'HEAD^{tree}']).trim() : EMPTY_TREE;
  const dirty = tree !== headTree;
  const targetLabel = dirty ? 'рабочая копия' : `HEAD (${short('HEAD')})`;
  const result = { target: tree, tip: head, worktree: dirty ? tree : null, targetLabel };

  if (arg) {
    if (!isCommit(arg)) throw new Fail(`Не нашёл коммит ${arg}`);
    return { ...result, base: arg, baseLabel: arg };
  }
  if (!head) return { ...result, base: EMPTY_TREE, baseLabel: 'пустой репозиторий' };

  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const main = defaultBranch();
  if (main && main !== branch) {
    const fork = git(['merge-base', main, 'HEAD'], { allowFail: true })?.trim();
    if (fork && fork !== head) return { ...result, base: fork, baseLabel: `${main} (${short(fork)})` };
  }
  if (dirty) return { ...result, base: head, baseLabel: `HEAD (${short('HEAD')})` };
  if (isCommit('HEAD~1')) return { ...result, base: 'HEAD~1', baseLabel: `HEAD~1 (${short('HEAD~1')})` };
  return { ...result, base: EMPTY_TREE, baseLabel: 'пустой репозиторий' };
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
]);
const STATEMENT_KEYS = new Set(['постановка', 'задача', 'task']);

// Порядок здесь — порядок показа: сначала то, что требует больше внимания.
// Первым в aliases стоит название, которым тип пишут сейчас. Дальше английское и прежние:
// старые журналы и журналы на английском читаются так же.
const BASIS_TYPES = [
  { id: 'default', label: 'агент решил сам', aliases: ['агент решил сам', 'решил сам', "agent's decision", 'agent decision', 'decided by agent', 'по умолчанию', 'default'] },
  { id: 'tried', label: 'проверено агентом', aliases: ['проверено агентом', 'протестировано агентом', 'tested by agent', 'verified by agent', 'пробовал', 'tried'] },
  { id: 'constraint', label: 'внешнее ограничение', aliases: ['внешнее ограничение', 'внешние ограничения', 'external constraint', 'ограничение', 'constraint'] },
  { id: 'team', label: 'решено командой', aliases: ['решено командой', 'решила команда', "team's decision", 'team decision', 'decided by team'] },
  { id: 'developer', label: 'решено разработчиком', aliases: ['решено разработчиком', 'решил разработчик', "developer's decision", 'developer decision', 'decided by developer'] },
  // Прежние правила не различали, кто решил: разработчик или команда. Угадывать не берёмся.
  { id: 'human', label: 'решено человеком', aliases: ['сказал человек', 'сказал пользователь', 'human said', 'user said'] },
];
// За этими типами стоят слова человека, поэтому в основании ждём цитату.
const SPOKEN = new Set(['team', 'developer', 'human']);
const BASIS_ORDER = new Map(BASIS_TYPES.map((t, i) => [t.id, i + 1]));
const basisLabel = (id) => BASIS_TYPES.find((t) => t.id === id)?.label ?? 'тип основания не указан';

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
        rec = { file, heading: h2[1].trim(), line: index + 1, instead: '', basis: '', supersedes: '', extra: '', bodyLines: 0 };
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
      rec.bodyLines += 1;
      if (key && FIELD_KEYS.has(key)) {
        field = FIELD_KEYS.get(key);
        rec[field] = kv[2].trim();
      } else {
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
    if (!r.instead) push('error', r, 'нет поля «вместо»: если альтернативу назвать нельзя, это не решение');

    if (!r.basis) {
      push('error', r, 'нет поля «основание»');
    } else if (!r.basisType) {
      push(
        'error',
        r,
        'основание должно начинаться с типа: решено разработчиком, решено командой, проверено агентом, внешнее ограничение или агент решил сам',
      );
    } else if (SPOKEN.has(r.basisType) && !/[«"“„].+?[»"”]/.test(r.basisText)) {
      push('warn', r, `основание «${basisLabel(r.basisType)}» без цитаты`);
    } else if (r.basisType === 'team' && !/\d{1,2}[./]\d{1,2}|\d{4}-\d{2}-\d{2}|https?:\/\//.test(r.basisText)) {
      push('warn', r, 'основание «решено командой» без даты или ссылки: напиши, кто, когда и где это сказал');
    } else if ((r.basisType === 'tried' || r.basisType === 'constraint') && !r.basisText) {
      push('warn', r, `основание «${basisLabel(r.basisType)}» ничем не подтверждено`);
    }

    if (r.heading.length > MAX_HEADING) push('warn', r, `заголовок длиннее ${MAX_HEADING} знаков`);
    if (r.bodyLines > MAX_BODY_LINES) push('warn', r, `запись длиннее ${MAX_BODY_LINES} строк`);
  }

  for (const file of new Set(records.map((r) => r.file))) {
    const total = journal.get(file)?.records.length ?? 0;
    if (total > MAX_RECORDS) {
      issues.push({
        level: 'warn',
        file,
        heading: null,
        msg: `в файле ${total} ${plural(total, 'запись', 'записи', 'записей')} при лимите ${MAX_RECORDS}: оставь те, что дороже всего отменить`,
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
      file = line === '+++ /dev/null' ? null : line.slice(6);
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
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} и ещё ${names.length - 4}` : names.join(', ');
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
        text: `новая зависимость ${name}${kind === 'dev' ? ' (для разработки)' : ''}`,
        where: f.path,
        needles: needlesForPackage(name),
      });
    }
    for (const name of before.keys()) {
      if (after.has(name) || name.startsWith('@types/')) continue;
      triggers.push({ text: `удалена зависимость ${name}`, where: f.path, needles: needlesForPackage(name) });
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
      triggers.push({ text: `изменён список зависимостей: ${sample}`, where: f.path, needles: [] });
    }
  }

  const schema = files.filter(
    (f) =>
      f.status !== 'D' &&
      (SCHEMA_FILE.test(f.path) || (f.status === 'A' && (MIGRATION_DIR.test(f.path) || /\.sql$/i.test(f.path)))),
  );
  if (schema.length) triggers.push({ text: 'изменена схема данных', where: listFiles(schema), needles: [] });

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
    if (!existed) triggers.push({ text: `новая настройка окружения ${name}`, where: file, needles: needlesForEnv(name) });
  }

  const infra = files.filter((f) => INFRA.test(f.path));
  if (infra.length) triggers.push({ text: 'изменён деплой или инфраструктура', where: listFiles(infra), needles: [] });

  const deleted = files.filter((f) => f.status === 'D' && !NOT_A_FEATURE.test(f.path));
  if (deleted.length) triggers.push({ text: `удалено файлов: ${deleted.length}`, where: listFiles(deleted), needles: [] });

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
          `${n} ${plural(n, 'запись появилась', 'записи появились', 'записей появились')} одним шагом после ${codeBefore} ${plural(codeBefore, 'шага', 'шагов', 'шагов')} с кодом: проверь, не писали ли их в конце работы, а не в момент выбора`,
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
      msg: 'изменена запись, которая уже была в журнале: вместо правки допиши новую запись с полем «заменяет»',
    });
  }
  for (const r of delta.removed) {
    issues.push({ level: 'warn', file: r.file, heading: r.heading, msg: 'удалена запись, которая уже была в журнале' });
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

function buildLog() {
  const journal = readJournal(snapshotWorktree());
  const all = [...journal.values()].flatMap((doc) => doc.records);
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
  if (stats.commits) parts.push(`${stats.commits} ${plural(stats.commits, 'коммит', 'коммита', 'коммитов')}`);
  if (stats.uncommitted) parts.push('есть незакоммиченное');
  const n = stats.files.length;
  // Не «файлов кода»: сюда попадает всё вне журнала, в том числе документы и картинки.
  parts.push(`изменено файлов: ${n}`);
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

function recordText(r) {
  const lines = [];
  const label = basisLabel(r.basisType).toUpperCase();
  const status = r.supersededBy ? dim(` (заменено: «${r.supersededBy}»)`) : r.changed ? dim(' (изменена)') : '';
  lines.push(`  ${bold(r.heading)}${status}`);
  lines.push(`    ${dim('вместо:')} ${r.instead || '—'}`);
  lines.push(`    ${dim('основание:')} ${r.basisType === 'default' ? yellow(label) : label}${r.basisText ? ` — ${r.basisText}` : ''}`);
  if (r.supersedes) lines.push(`    ${dim('заменяет:')} ${r.supersedes}`);
  if (r.extra) lines.push(`    ${dim(r.extra)}`);
  return lines.join('\n');
}

function tasksText(tasks) {
  const out = [];
  for (const task of tasks) {
    out.push('', bold(task.title) + dim(`  ${task.file}`));
    if (task.statement) out.push(dim(`Постановка: ${task.statement}`));
    for (const r of task.records) out.push('', recordText(r));
  }
  return out;
}

function reportText(rep) {
  const out = [];
  out.push(bold(`Дельта решений · ${rep.project}`));
  out.push(dim(`${rep.range.baseLabel} → ${rep.range.targetLabel} · ${statsLine(rep.stats)}`));

  if (rep.tasks.length) out.push(...tasksText(rep.tasks));
  else out.push('', 'Новых решений нет.');

  if (rep.triggers.length) {
    out.push('', bold('Возможно, решено молча'));
    for (const t of rep.triggers) {
      const mark = t.mentionedIn ? green('✓') : yellow('?');
      const note = t.mentionedIn ? `упомянуто в «${t.mentionedIn}»` : 'записи нет';
      out.push(`  ${mark} ${t.text} ${dim(`(${t.where})`)} — ${note}`);
    }
  }

  if (rep.issues.length || rep.notes.length) {
    out.push('', bold('Замечания'));
    for (const i of rep.issues) {
      const mark = i.level === 'error' ? red('✗') : yellow('!');
      const where = i.heading ? `«${i.heading}»` : i.file;
      out.push(`  ${mark} ${where}: ${i.msg}`);
    }
    for (const n of rep.notes) out.push(`  ${yellow('!')} ${n}`);
  }
  return out.join('\n');
}

function logText(log) {
  const out = [bold(`Журнал решений · ${log.project}`)];
  out.push(dim(`${log.total} ${plural(log.total, 'запись', 'записи', 'записей')}, действует ${log.active}`));
  if (log.tasks.length) out.push(...tasksText(log.tasks));
  else out.push('', 'Журнал пуст.');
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
});

const taskJson = (t) => ({ file: t.file, title: t.title, statement: t.statement, records: t.records.map(recordJson) });

function reportJson(rep) {
  return {
    project: rep.project,
    base: rep.range.baseLabel,
    target: rep.range.targetLabel,
    stats: { ...rep.stats, line: statsLine(rep.stats) },
    tasks: rep.tasks.map(taskJson),
    triggers: rep.triggers.map((t) => ({ text: t.text, location: t.where, mentionedIn: t.mentionedIn })),
    issues: rep.issues,
    notes: rep.notes,
  };
}

function logJson(log) {
  const summary = `${log.total} ${plural(log.total, 'запись', 'записи', 'записей')}, действует ${log.active}`;
  return { project: log.project, total: log.total, active: log.active, summary, tasks: log.tasks.map(taskJson) };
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

  const tasks = [];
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
      if (!doc.records.length) continue;
      const uncommitted = dirty.has(file);
      const named = /^(\d{4}-\d{2}-\d{2})/.exec(entry.name)?.[1];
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
      });
    }
  };
  walk(journal);
  const time = (t) => (t.date ? Date.parse(t.date) : 0);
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
  const commits = (n) => `${n} ${plural(n, 'коммит', 'коммита', 'коммитов')}`;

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
      meta: [ahead ? `${commits(ahead)} поверх ${main}` : null, range.worktree ? 'есть незакоммиченное' : null, place]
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
    checkout('current', 'current', branch === 'HEAD' ? 'без ветки' : branch, 'открыта в этой папке');
  }

  const busy = new Set(branch && branch !== 'HEAD' ? [branch] : []);
  for (const tree of otherWorktrees().slice(0, 12)) {
    if (tree.branch) busy.add(tree.branch);
    ROOT = tree.path;
    try {
      checkout(`worktree:${tree.path}`, 'worktree', tree.branch ?? path.basename(tree.path), `отдельная папка ${path.basename(tree.path)}`);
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
        meta: `${commits(ahead)} поверх ${main}`,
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

  return {
    project: path.basename(ROOT),
    root: ROOT,
    initialized: fs.existsSync(path.join(ROOT, DIR)),
    branch,
    defaultBranch: main,
    journalTotal: journalTotal(),
    tasks: listTasks(),
    items,
  };
}

// Страница одной задачи: все её записи и то, что известно об изменениях, вместе с которыми
// она писалась, — незакоммиченная работа и коммиты, тронувшие файл задачи.
function buildTask(file) {
  const log = buildLog();
  const task = log.tasks.find((t) => t.file === file);
  if (!task) throw new Fail(`В журнале нет задачи ${file}`);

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
      ? 'Менялось вместе с задачей'
      : dirty
        ? 'Не закоммичено вместе с задачей'
        : commits.length > 1
          ? 'Менялось в тех же коммитах'
          : 'Менялось в том же коммите';

  return {
    project: log.project,
    base: '',
    target: '',
    stats: { line: '', files: [...files.values()], filesLabel },
    tasks: [taskJson(task)],
    triggers: [...triggers.values()].map((t) => ({ text: t.text, location: t.where, mentionedIn: t.mentionedIn })),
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
<html lang="ru">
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
  const rows = [`<dt>вместо</dt><dd>${esc(r.instead || '—')}</dd>`];
  rows.push(`<dt>основание</dt><dd>${esc(r.basisText || (r.basisType ? '—' : r.basis || '—'))}</dd>`);
  if (r.supersedes) rows.push(`<dt>заменяет</dt><dd>${esc(r.supersedes)}</dd>`);
  if (r.supersededBy) rows.push(`<dt>заменено</dt><dd>${esc(r.supersededBy)}</dd>`);
  if (r.extra) rows.push(`<dt>ещё</dt><dd>${esc(r.extra)}</dd>`);
  const badge = basisLabel(r.basisType) + (r.changed ? ' · изменена' : '');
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
  body.push(`<header>
<h1>Дельта решений · ${esc(rep.project)}</h1>
<div class="meta">${esc(rep.range.baseLabel)} → ${esc(rep.range.targetLabel)} · ${esc(statsLine(rep.stats))}</div>
${chipsHtml(rep.records)}
</header>`);

  body.push(rep.tasks.length ? tasksHtml(rep.tasks) : '<p class="empty">Новых решений нет.</p>');

  if (rep.triggers.length) {
    const items = rep.triggers.map((t) => {
      const mark = t.mentionedIn ? '<span class="mark ok">✓</span>' : '<span class="mark warn">?</span>';
      const note = t.mentionedIn ? `упомянуто в «${esc(t.mentionedIn)}»` : 'записи нет';
      return `<li>${mark}${esc(t.text)} — ${note}<div class="where">${esc(t.where)}</div></li>`;
    });
    body.push(`<h2>Возможно, решено молча</h2><ul>${items.join('')}</ul>`);
  }

  if (rep.issues.length || rep.notes.length) {
    const items = rep.issues.map((i) => {
      const mark = i.level === 'error' ? '<span class="mark err">✗</span>' : '<span class="mark warn">!</span>';
      const where = i.heading ? `«${esc(i.heading)}»` : esc(i.file);
      return `<li>${mark}${where}: ${esc(i.msg)}</li>`;
    });
    for (const n of rep.notes) items.push(`<li><span class="mark warn">!</span>${esc(n)}</li>`);
    body.push(`<h2>Замечания</h2><ul>${items.join('')}</ul>`);
  }

  if (rep.stats.files.length) {
    const items = rep.stats.files.map((f) => `<li><span class="mark">${esc(f.status)}</span>${esc(f.path)}</li>`);
    body.push(`<details><summary>Код: ${esc(statsLine(rep.stats))}</summary><ul>${items.join('')}</ul></details>`);
  }
  return page(`Дельта решений · ${rep.project}`, body.join('\n'));
}

function logHtml(log) {
  const body = [];
  body.push(`<header>
<h1>Журнал решений · ${esc(log.project)}</h1>
<div class="meta">${log.total} ${plural(log.total, 'запись', 'записи', 'записей')}, действует ${log.active}</div>
</header>`);
  body.push(log.tasks.length ? tasksHtml(log.tasks) : '<p class="empty">Журнал пуст.</p>');
  return page(`Журнал решений · ${log.project}`, body.join('\n'));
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
    console.error(`Не получилось открыть ${file}`);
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
  const silent = rep.triggers.filter((t) => !t.mentionedIn).length;
  console.log(`\nОшибок: ${errors}, предупреждений: ${warnings}, изменений без записи: ${silent}`);
  if (errors) process.exitCode = 1;
}

function cmdList() {
  console.log(JSON.stringify(buildListing()));
}

function cmdTask(pos) {
  if (!pos[0]) throw new Fail('Укажи файл задачи: task decisions/ГГГГ-ММ-ДД-имя.md');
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

function upsertBlock(file, block) {
  const abs = path.join(ROOT, file);
  const existing = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  const pattern = /<!-- decisions:begin -->[\s\S]*?<!-- decisions:end -->/;
  let next;
  if (pattern.test(existing)) next = existing.replace(pattern, () => block);
  else if (existing.trim()) next = `${existing.trimEnd()}\n\n${block}\n`;
  else next = `${block}\n`;
  if (next === existing) return 'без изменений';
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, next);
  return existing ? 'дополнен' : 'создан';
}

function cmdInit(pos, opt) {
  if (VENDORED) throw new Fail('init запускается из набора, а не из копии внутри проекта');
  setup(path.resolve(pos[0] ?? '.'), opt.dir);

  const template = (name) => fs.readFileSync(path.join(SELF_DIR, 'templates', name), 'utf8').replaceAll('{{DIR}}', DIR);
  const journal = path.join(ROOT, DIR);
  fs.mkdirSync(path.join(journal, '.tool'), { recursive: true });

  const log = [];
  for (const name of ['README.md', 'EDITOR.md']) {
    const dst = path.join(journal, name);
    if (fs.existsSync(dst) && !opt.force) {
      log.push(`${DIR}/${name}: уже есть, не трогаю (--force перезапишет)`);
    } else {
      fs.writeFileSync(dst, template(name));
      log.push(`${DIR}/${name}: записан`);
    }
  }
  const tool = path.join(journal, '.tool', 'decisions.mjs');
  // В проекте самой утилиты на этом месте стоит ссылка на неё: копировать файл в самого себя нельзя.
  if (fs.existsSync(tool) && fs.realpathSync(tool) === SELF) {
    log.push(`${DIR}/.tool/decisions.mjs: ссылка на саму утилиту, не трогаю`);
  } else {
    fs.copyFileSync(SELF, tool);
    log.push(`${DIR}/.tool/decisions.mjs: записан`);
  }

  const block = template('agents-block.md').trim();
  const known = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'].filter((f) => fs.existsSync(path.join(ROOT, f)));
  for (const file of known.length ? known : ['AGENTS.md', 'CLAUDE.md']) {
    log.push(`${file}: ${upsertBlock(file, block)}`);
  }

  console.log(`Журнал решений установлен в ${ROOT}\n`);
  for (const line of log) console.log(`  ${line}`);
  console.log(`
Дальше:
  1. Работай с агентом как обычно. Правила он возьмёт из ${DIR}/README.md.
  2. Посмотреть дельту решений: node ${DIR}/.tool/decisions.mjs show --open
  3. Перед слиянием открой новую сессию агента и напиши: «Выполни ${DIR}/EDITOR.md»
  4. Весь журнал целиком: node ${DIR}/.tool/decisions.mjs log --open`);
}

const HELP = `Журнал решений

  init [путь] [--dir имя] [--force]   установить журнал в проект (запускается из набора)
  show [база | A..B] [--html [файл]] [--open]
                                      дельта решений: новые записи, изменения без записи, замечания
  check [база | A..B]                 то же самое, но с кодом возврата 1 при ошибках формата
  log [--html [файл]] [--open]        весь журнал, новые задачи сверху
  list                                задачи журнала и несведённые ветки в JSON (для приложения)
  task <файл>                         одна задача: её записи и замечания к ним, в JSON (для приложения)

show и log с --json печатают отчёт в JSON; show --commit <коммит> показывает один коммит.

База по умолчанию: точка ответвления от основной ветки; на основной ветке — HEAD,
если есть незакоммиченные изменения, иначе предыдущий коммит. Сравнение идёт с рабочей
копией, включая незакоммиченные и новые файлы.`;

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
    else if (arg === '--dir') opt.dir = argv[++i];
    else if (arg === '-h' || arg === '--help') opt.help = true;
    else if (arg.startsWith('--')) throw new Fail(`Неизвестный параметр ${arg}`);
    else pos.push(arg);
  }
  return { pos, opt };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { pos, opt } = parseArgs(rest);
  if (!command || command === 'help' || command === '-h' || command === '--help' || opt.help) {
    console.log(HELP);
    return;
  }
  if (command === 'init') return cmdInit(pos, opt);

  const commands = { show: cmdShow, check: cmdCheck, log: cmdLog, list: cmdList, task: cmdTask };
  if (!commands[command]) throw new Fail(`Неизвестная команда ${command}\n\n${HELP}`);
  setup(VENDORED ? path.dirname(SELF_DIR) : process.cwd(), opt.dir);
  commands[command](pos, opt);
}

try {
  main();
} catch (err) {
  if (!(err instanceof Fail)) throw err;
  console.error(err.message);
  process.exitCode = 2;
}
