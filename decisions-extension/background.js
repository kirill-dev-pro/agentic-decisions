// Фоновая часть расширения: читает дифф pull request и файлы ветки с github.com
// и строит отчёт. Запросы идут отсюда, а не со страницы: дифф GitHub отдаёт с другого
// адреса (patch-diff.githubusercontent.com), и странице его не прочитать.
// Куки github.com уходят вместе с запросом, поэтому закрытые репозитории читаются так же,
// как их видит человек в браузере. Токены не нужны.
importScripts('journal.js', 'diff.js', 'report.js');

const TTL = 10 * 60 * 1000;
const cache = new Map();

class HttpError extends Error {
  constructor(status, url) {
    super(`GitHub answered ${status} for ${url}`);
    this.status = status;
  }
}

// Дифф каждый раз сверяем с GitHub: ветку могли обновить. Файлы по коммиту не меняются, их берём из кэша.
async function fetchText(url, cacheMode = 'default') {
  const res = await fetch(url, { credentials: 'include', cache: cacheMode });
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(res.status, url);
  return res.text();
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

async function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Последний коммит ветки, если страница его не дала: последний «From <sha>» в .patch.
async function headFromPatch(repoUrl, number) {
  const patch = await fetchText(`${repoUrl}/pull/${number}.patch`, 'no-cache');
  const all = patch ? [...patch.matchAll(/^From ([0-9a-f]{40}) /gm)] : [];
  return all.at(-1)?.[1] ?? null;
}

async function buildPull({ owner, repo, number, headSha, lang }) {
  const repoUrl = `https://github.com/${owner}/${repo}`;
  const diffText = await fetchText(`${repoUrl}/pull/${number}.diff`, 'no-cache');
  if (diffText === null) return { status: 'no-access' };

  const sha = headSha || (await headFromPatch(repoUrl, number));
  if (!sha) return { status: 'no-access' };

  const files = new Map();
  const readHead = (path) => {
    if (!files.has(path)) files.set(path, fetchText(`${repoUrl}/raw/${sha}/${encodePath(path)}`));
    return files.get(path);
  };

  let report;
  try {
    report = await DecisionsReport.build({ diffText, readHead, lang });
  } catch (err) {
    if (err instanceof DecisionsDiff.StaleError) return { status: 'stale' };
    throw err;
  }

  const keepsLog = report.journalTouched || (await readHead(`${DecisionsReport.DIR}/README.md`)) !== null;
  if (!keepsLog) return { status: 'no-log' };

  // Ссылки на строку записи во вкладке Files changed: якорь — sha256 пути файла.
  for (const task of report.tasks) {
    task.anchor = `diff-${await sha256(task.file)}`;
    task.blob = `${repoUrl}/blob/${sha}/${encodePath(task.file)}`;
  }
  return { status: 'ok', headSha: sha, report };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'pull-report') return false;
  const key = `${msg.owner}/${msg.repo}#${msg.number}@${msg.headSha ?? ''}:${msg.lang}`.toLowerCase();
  let entry = cache.get(key);
  if (!entry || msg.fresh || Date.now() - entry.at > TTL) {
    entry = { at: Date.now(), promise: buildPull(msg) };
    cache.set(key, entry);
  }
  entry.promise.then(
    (result) => {
      if (result.status !== 'ok' && result.status !== 'no-log') cache.delete(key);
      sendResponse(result);
    },
    (err) => {
      cache.delete(key);
      sendResponse({ status: 'error', message: String(err?.message ?? err), httpStatus: err?.status ?? null });
    },
  );
  return true;
});
