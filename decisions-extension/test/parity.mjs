// Расширение и утилита должны видеть в ветке одни и те же решения.
// Для каждого диапазона коммитов строим отчёт расширения из `git diff` (так выглядит
// …/pull/N.diff у GitHub) и сравниваем с `decisions.mjs show --json`.
//
//   node decisions-extension/test/parity.mjs [репозиторий [база..вершина …]]
//
// Без аргументов проверяет журнал этого репозитория: каждый коммит, менявший журнал, и всю историю.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
require('../journal.js');
require('../diff.js');
require('../report.js');
const Report = globalThis.DecisionsReport;
const TOOL = path.resolve(HERE, '../../decisions-kit/decisions.mjs');

const [repoArg, ...rangeArgs] = process.argv.slice(2);
const repo = path.resolve(repoArg ?? path.resolve(HERE, '../..'));
const git = (args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });

function ranges() {
  if (rangeArgs.length) return rangeArgs;
  const commits = git(['log', '--format=%H', '--', 'decisions/']).trim().split('\n').filter(Boolean);
  const withParent = commits.filter((c) => git(['rev-list', '--parents', '-n', '1', c]).trim().split(' ').length > 1);
  const root = git(['rev-list', '--max-parents=0', 'HEAD']).trim().split('\n')[0];
  return [...withParent.map((c) => `${c}~1..${c}`), `${root}..HEAD`];
}

const pick = (rep) => ({
  tasks: rep.tasks.map((task) => ({
    file: task.file,
    title: task.title,
    statement: task.statement,
    records: task.records.map((r) => ({
      heading: r.heading,
      line: r.line,
      instead: r.instead,
      basisType: r.basisType,
      basisText: r.basisText,
      supersedes: r.supersedes,
      extra: r.extra,
      changed: r.changed,
      marks: r.marks.map((m) => [m.type, m.who, m.date, m.comment]),
    })),
  })),
  issues: rep.issues,
  triggers: rep.triggers,
  stats: { files: Array.isArray(rep.stats.files) ? rep.stats.files.length : rep.stats.files, insertions: rep.stats.insertions, deletions: rep.stats.deletions },
});

// Настройки окружения расширение проверяет по строкам вокруг изменений, а утилита — по всему коду:
// здесь расхождение ожидаемо, о нём только сообщаем.
const isEnv = (tr) => /environment setting|настройка окружения/.test(tr.text);

let failed = 0;
let checked = 0;
for (const range of ranges()) {
  const [base, tip] = range.split('..');
  const diffText = git(['diff', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', base, tip]);
  const readHead = async (file) => {
    try {
      return execFileSync('git', ['-C', repo, 'show', `${tip}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
    } catch {
      return null;
    }
  };
  for (const lang of ['en', 'ru']) {
    checked += 1;
    const ours = pick(await Report.build({ diffText, readHead, lang }));
    const theirs = pick(JSON.parse(execFileSync('node', [TOOL, 'show', range, '--json', '--lang', lang], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 })));
    const envOurs = ours.triggers.filter(isEnv);
    const envTheirs = theirs.triggers.filter(isEnv);
    ours.triggers = ours.triggers.filter((tr) => !isEnv(tr));
    theirs.triggers = theirs.triggers.filter((tr) => !isEnv(tr));
    const a = JSON.stringify(ours, null, 1);
    const b = JSON.stringify(theirs, null, 1);
    const label = `${base.replace(/^([0-9a-f]{7})[0-9a-f]+/, "$1")}..${tip.replace(/^([0-9a-f]{7})[0-9a-f]+/, "$1")} ${lang}`;
    if (a !== b) {
      failed += 1;
      console.log(`✗ ${label}`);
      const al = a.split('\n');
      const bl = b.split('\n');
      for (let i = 0; i < Math.max(al.length, bl.length); i += 1) {
        if (al[i] !== bl[i]) {
          console.log(`   extension: ${al[i]}\n   tool:      ${bl[i]}`);
          break;
        }
      }
    } else {
      const n = ours.tasks.reduce((s, task) => s + task.records.length, 0);
      console.log(`✓ ${label}: ${n} records, ${ours.triggers.length} triggers, ${ours.issues.length} issues`);
    }
    if (JSON.stringify(envOurs) !== JSON.stringify(envTheirs)) {
      console.log(`   env settings differ: extension ${JSON.stringify(envOurs.map((x) => x.text))}, tool ${JSON.stringify(envTheirs.map((x) => x.text))}`);
    }
  }
}
console.log(`\n${checked - failed} of ${checked} match`);
if (failed) process.exitCode = 1;
