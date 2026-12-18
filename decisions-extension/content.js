// Вкладка «Решения» на странице pull request. Страница GitHub меняется без перезагрузки,
// поэтому всё держится на одной функции tick(): после каждого изменения DOM она проверяет
// адрес, ставит вкладку на место и показывает или прячет панель.
(() => {
  'use strict';

  const LANG = (chrome.i18n.getUILanguage() || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en';
  const HASH = '#decisions';

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }
  const tr = (ru, en) => (LANG === 'ru' ? ru : en);
  const count = (n, ru, en) => `${n} ${LANG === 'ru' ? plural(n, ...ru) : n === 1 ? en[0] : en[1]}`;

  const TEXT = {
    tab: tr('Решения', 'Decisions'),
    title: tr('Решения в этом pull request', 'Decisions in this pull request'),
    loading: tr('Читаю журнал решений…', 'Reading the decision log…'),
    groups: {
      look: tr('Стоит посмотреть', 'Worth a look'),
      waiting: tr('Ждёт агента', 'Waiting for the agent'),
      rest: tr('Для сведения', 'For the record'),
    },
    instead: tr('вместо', 'instead'),
    basis: tr('основание', 'basis'),
    supersedes: tr('заменяет', 'supersedes'),
    supersededBy: tr('заменено', 'superseded by'),
    more: tr('ещё', 'more'),
    edited: tr('изменена', 'edited'),
    showInDiff: tr('Показать в диффе', 'Show in the diff'),
    agreed: tr('Согласовано', 'Agreed'),
    redo: tr('Переделать', 'Redo'),
    silent: tr('Возможно, решено молча', 'Possibly decided silently'),
    silentHint: tr(
      'Такие изменения часто прячут выбор, который никто не записал.',
      'Changes like these often hide a choice nobody wrote down.',
    ),
    noEntry: tr('записи нет', 'no entry'),
    issues: tr('Замечания к записям', 'Issues with the entries'),
    empty: tr('В этом pull request решений не записано.', 'No decisions were recorded in this pull request.'),
    emptyHint: tr(
      'Журнал в репозитории есть, но ветка ничего в него не добавила.',
      'The repository keeps a log, but this branch adds nothing to it.',
    ),
    errorTitle: tr('Не получилось прочитать журнал', "Couldn't read the decision log"),
    noAccess: tr(
      'GitHub не отдал дифф этого pull request. Проверь, что ты вошёл в GitHub в этом браузере.',
      "GitHub didn't hand over this pull request's diff. Check that you're signed in to GitHub in this browser.",
    ),
    retry: tr('Попробовать ещё раз', 'Try again'),
    about: tr('Agentic Decisions: журнал решений для работы с агентами', 'Agentic Decisions: a decision log for work with agents'),
  };

  const BASIS_HINT = {
    default: tr('Агент выбрал сам: варианты не сравнивал и человека не спрашивал.', 'The agent chose on its own, without comparing options or asking anyone.'),
    tried: tr('Агент запустил другой вариант, и тот не подошёл.', "The agent ran another option and it didn't work."),
    constraint: tr('Другой вариант невозможен: мешает код, документация или внешний сервис.', 'The other option is impossible: existing code, documentation or an external service rules it out.'),
    developer: tr('Так сказал разработчик в разговоре с агентом.', 'The developer said so while working with the agent.'),
    team: tr('Решение пришло от команды.', 'The decision came from the team.'),
    human: tr('Так сказал человек.', 'A person said so.'),
    none: tr('Агент не написал, на чём основано решение.', "The agent didn't say what the decision is based on."),
  };

  // Значок как у приложения: путь, который расходится на две стрелки.
  const ICON =
    '<svg class="ad-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M8 14.25V9.75C8 7.6 6.4 6 4.25 4.25"/><path d="M8 9.75C8 7.6 9.6 6 11.75 4.25"/>' +
    '<path d="M3.25 7V3.25H7"/><path d="M12.75 7V3.25H9"/></svg>';

  // ---------------------------------------------------------------- состояние

  let state = { key: null, pr: null, result: null, loading: false };

  function parsePull() {
    const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(location.pathname);
    return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
  }

  // Последний коммит ветки берём из данных, которые GitHub кладёт в страницу.
  function headShaFrom(doc, pr) {
    for (const script of doc.querySelectorAll('script[data-target="react-app.embeddedData"]')) {
      try {
        const pull = JSON.parse(script.textContent)?.payload?.pullRequestsLayoutRoute?.pullRequest;
        if (pull?.headSha && Number(pull.number) === pr.number) return pull.headSha;
      } catch {
        // чужие данные: пропускаем
      }
    }
    const toc = doc.querySelector('[src*="show_toc"]')?.getAttribute('src');
    const sha2 = toc && /[?&]sha2=([0-9a-f]{40})/.exec(toc)?.[1];
    return sha2 ?? null;
  }

  async function headShaFromPage(pr) {
    try {
      const res = await fetch(`/${pr.owner}/${pr.repo}/pull/${pr.number}`, { credentials: 'same-origin' });
      if (!res.ok) return null;
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      return headShaFrom(doc, pr);
    } catch {
      return null;
    }
  }

  const ask = (message) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'pull-report', lang: LANG, ...message }, (res) => {
          resolve(chrome.runtime.lastError ? { status: 'error', message: chrome.runtime.lastError.message } : res);
        });
      } catch (err) {
        // Расширение обновили, а страница осталась со старым скриптом.
        resolve({ status: 'error', message: String(err.message ?? err) });
      }
    });

  async function load(key, pr, fresh = false) {
    state.loading = true;
    schedule();
    let headSha = headShaFrom(document, pr) ?? (await headShaFromPage(pr));
    let result = await ask({ ...pr, headSha, fresh });
    if (result?.status === 'stale') {
      // Ветку обновили после загрузки страницы: берём свежий коммит.
      headSha = await headShaFromPage(pr);
      result = await ask({ ...pr, headSha, fresh: true });
      if (result?.status === 'stale') result = { status: 'error', message: tr('Ветка меняется прямо сейчас. Обнови страницу.', 'The branch is changing right now. Reload the page.') };
    }
    if (state.key !== key) return;
    state.result = result ?? { status: 'error', message: 'no answer' };
    state.loading = false;
    renderPanel();
    schedule();
  }

  // ---------------------------------------------------------------- вкладка

  function findTabList(pr) {
    const base = `/${pr.owner}/${pr.repo}/pull/${pr.number}`;
    for (const a of document.querySelectorAll(`a[href$="${base}/commits" i]`)) {
      const list = a.parentElement;
      if (list?.querySelector(`a[href$="${base}/files" i], a[href$="${base}/changes" i]`)) return list;
    }
    return null;
  }

  // Полоса с вкладками: после неё ставим панель, а всё, что ниже, прячем.
  const barOf = (list) => list.closest('header') ?? list.closest('.tabnav') ?? list.closest('nav')?.parentElement ?? list.parentElement;

  function selectedClasses(list) {
    const current = list.querySelector('a[aria-current="page"]:not([data-ad-tab]), a.selected:not([data-ad-tab])');
    const other = [...list.querySelectorAll('a:not([data-ad-tab])')].find((a) => a !== current);
    if (!current || !other) return [];
    return [...current.classList].filter((c) => !other.classList.contains(c));
  }

  function makeTab(list) {
    const sample = [...list.querySelectorAll('a:not([data-ad-tab])')].find((a) => !a.hasAttribute('aria-current') && !a.classList.contains('selected')) ?? list.querySelector('a');
    const tab = document.createElement('a');
    tab.className = sample ? sample.className : '';
    tab.dataset.adTab = '1';
    tab.dataset.turbo = 'false';
    tab.innerHTML = ICON;
    const label = document.createElement('span');
    label.textContent = TEXT.tab;
    tab.append(label);
    const counterSample = list.querySelector('[data-component="CounterLabel"], .Counter');
    const counter = document.createElement('span');
    counter.className = counterSample ? counterSample.className : 'Counter';
    counter.classList.add('ad-counter');
    if (counterSample?.dataset.variant) counter.dataset.variant = counterSample.dataset.variant;
    tab.append(counter);
    tab.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (location.hash !== HASH) history.pushState(history.state, '', `${location.pathname}${location.search}${HASH}`);
      schedule();
      window.scrollTo({ top: Math.min(window.scrollY, barOf(list).getBoundingClientRect().top + window.scrollY) });
    });
    return tab;
  }

  function ensureTab(pr, list, visible, active) {
    let tab = list.querySelector(':scope > a[data-ad-tab]');
    if (!visible) {
      tab?.remove();
      return;
    }
    if (!tab) {
      document.querySelectorAll('a[data-ad-tab]').forEach((t) => t.remove());
      tab = makeTab(list);
      list.append(tab);
    }
    const href = `${location.pathname}${location.search}${HASH}`;
    if (tab.getAttribute('href') !== href) tab.setAttribute('href', href);

    const result = state.result;
    const counter = tab.querySelector('.ad-counter');
    const n = result?.status === 'ok' ? result.report.tasks.reduce((s, task) => s + task.records.length, 0) : null;
    const text = n === null ? (state.loading ? '…' : result && result.status !== 'ok' ? '!' : '') : String(n);
    if (counter.textContent !== text) counter.textContent = text;
    counter.hidden = text === '';

    const classes = active ? selectedClasses(list) : [];
    if (active) {
      for (const c of classes) tab.classList.add(c);
      if (tab.getAttribute('aria-current') !== 'page') tab.setAttribute('aria-current', 'page');
    } else if (tab.hasAttribute('aria-current')) {
      tab.removeAttribute('aria-current');
      tab.className = ([...list.querySelectorAll('a:not([data-ad-tab])')].find((a) => !a.hasAttribute('aria-current') && !a.classList.contains('selected')) ?? tab).className;
    }
    toggleAttr(list, 'data-ad-list', true);
    toggleAttr(list, 'data-ad-on', active);
  }

  function toggleAttr(el, name, on) {
    if (on && !el.hasAttribute(name)) el.setAttribute(name, '');
    if (!on && el.hasAttribute(name)) el.removeAttribute(name);
  }

  // ---------------------------------------------------------------- панель

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const prBase = (pr) => `/${pr.owner}/${pr.repo}/pull/${pr.number}`;

  function markRow(mark, record) {
    if (mark.type === 'agree') {
      return el('div', { class: 'ad-mark ad-agree' }, el('span', { class: 'ad-mark-dot', 'aria-hidden': 'true' }, '✓'), el('span', {}, TEXT.agreed, byline(mark)));
    }
    if (mark.type === 'redo') {
      const quote = mark.comment ? tr(`: «${mark.comment}»`, `: “${mark.comment}”`) : '';
      return el(
        'div',
        { class: `ad-mark ad-redo${record.redoOpen ? ' ad-open' : ''}` },
        el('span', { class: 'ad-mark-dot', 'aria-hidden': 'true' }, '↺'),
        el('span', {}, TEXT.redo + quote, byline(mark)),
      );
    }
    return el('div', { class: 'ad-mark' }, mark.raw);
  }

  const byline = (mark) => {
    const parts = [mark.who, mark.date].filter(Boolean);
    return parts.length ? el('small', {}, parts.join(', ')) : null;
  };

  function card(record, task, pr) {
    const field = (name, value) => [el('dt', {}, name), el('dd', {}, value || '—')];
    const badge = record.basisLabel + (record.changed ? ` · ${TEXT.edited}` : '');
    const diffLink = `${prBase(pr)}/files#${task.anchor}R${record.line}`;
    return el(
      'article',
      { class: `ad-card ad-b-${record.basisType}${record.supersededBy ? ' ad-superseded' : ''}` },
      el('div', { class: 'ad-badge', title: BASIS_HINT[record.basisType] ?? '' }, badge),
      el('h4', { class: 'ad-heading' }, record.heading),
      el(
        'dl',
        { class: 'ad-fields' },
        field(TEXT.instead, record.instead),
        field(TEXT.basis, record.basisText),
        record.supersedes ? field(TEXT.supersedes, record.supersedes) : null,
        record.supersededBy ? field(TEXT.supersededBy, record.supersededBy) : null,
        record.extra ? field(TEXT.more, record.extra) : null,
      ),
      record.marks.length ? el('div', { class: 'ad-marks' }, record.marks.slice(-1).map((m) => markRow(m, record))) : null,
      el('a', { class: 'ad-link', href: diffLink }, TEXT.showInDiff),
    );
  }

  function pills(records) {
    const order = ['none', 'default', 'tried', 'constraint', 'team', 'developer', 'human'];
    const out = [];
    for (const type of order) {
      const matching = records.filter((r) => r.basisType === type);
      if (matching.length) out.push(el('span', { class: `ad-pill ad-b-${type}`, title: BASIS_HINT[type] ?? '' }, el('i', { 'aria-hidden': 'true' }), `${matching[0].basisLabel} ${matching.length}`));
    }
    return out.length ? el('div', { class: 'ad-pills' }, out) : null;
  }

  function summary(report) {
    const records = report.tasks.flatMap((task) => task.records);
    const own = records.filter((r) => r.basisType === 'default' || r.basisType === 'none').length;
    const parts = [
      count(records.length, ['решение', 'решения', 'решений'], ['decision', 'decisions']) +
        ' ' +
        tr(
          `на ${count(report.stats.files, ['изменённый файл', 'изменённых файла', 'изменённых файлов'], [])}`,
          `across ${count(report.stats.files, [], ['changed file', 'changed files'])}`,
        ),
    ];
    if (own) parts.push(tr(`агент принял сам: ${own}`, `the agent made ${own} on its own`));
    return parts.join(' · ');
  }

  function taskSection(task, pr) {
    const groups = { look: [], waiting: [], rest: [] };
    for (const r of task.records) groups[r.group].push(r);
    return el(
      'section',
      { class: 'ad-task' },
      el('h3', { class: 'ad-task-title' }, task.title, ' ', el('a', { class: 'ad-file', href: task.blob }, task.file)),
      task.statement ? el('blockquote', { class: 'ad-statement' }, task.statement) : null,
      ['look', 'waiting', 'rest']
        .filter((g) => groups[g].length)
        .map((g) => [el('div', { class: 'ad-group' }, `${TEXT.groups[g]} · ${groups[g].length}`), groups[g].map((r) => card(r, task, pr))]),
    );
  }

  function silentSection(report) {
    if (!report.triggers.length) return null;
    return el(
      'section',
      { class: 'ad-section' },
      el('h3', {}, TEXT.silent),
      el('p', { class: 'ad-hint' }, TEXT.silentHint),
      el(
        'ul',
        { class: 'ad-rows' },
        report.triggers.map((tr0) =>
          el(
            'li',
            { class: tr0.mentionedIn ? 'ad-ok' : 'ad-q' },
            el('span', { class: 'ad-row-icon', 'aria-hidden': 'true' }, tr0.mentionedIn ? '✓' : '?'),
            el(
              'span',
              {},
              tr0.text,
              el('span', { class: 'ad-mute' }, ' — ', tr0.mentionedIn ? tr(`упомянуто в «${tr0.mentionedIn}»`, `mentioned in “${tr0.mentionedIn}”`) : TEXT.noEntry),
              tr0.location ? el('small', {}, tr0.location) : null,
            ),
          ),
        ),
      ),
    );
  }

  function issuesSection(report) {
    if (!report.issues.length) return null;
    return el(
      'section',
      { class: 'ad-section' },
      el('h3', {}, TEXT.issues),
      el(
        'ul',
        { class: 'ad-rows' },
        report.issues.map((issue) =>
          el(
            'li',
            { class: issue.level === 'error' ? 'ad-error' : 'ad-warn' },
            el('span', { class: 'ad-row-icon', 'aria-hidden': 'true' }, issue.level === 'error' ? '×' : '!'),
            el('span', {}, issue.heading ? tr(`«${issue.heading}»: `, `“${issue.heading}”: `) : `${issue.file}: `, issue.msg),
          ),
        ),
      ),
    );
  }

  function panelContent(pr) {
    const result = state.result;
    if (!result || state.loading) {
      return el('div', { class: 'ad-loading' }, el('span', { class: 'ad-spinner', 'aria-hidden': 'true' }), TEXT.loading);
    }
    if (result.status !== 'ok') {
      return el(
        'div',
        { class: 'ad-error-box' },
        el('h3', {}, TEXT.errorTitle),
        el('p', {}, result.status === 'no-access' ? TEXT.noAccess : result.message ?? ''),
        el('button', { class: 'ad-button', type: 'button', onclick: () => load(state.key, pr, true) }, TEXT.retry),
      );
    }
    const report = result.report;
    const records = report.tasks.flatMap((task) => task.records);
    return [
      el(
        'header',
        { class: 'ad-head' },
        el('h2', { class: 'ad-title' }, TEXT.title),
        el('p', { class: 'ad-sub' }, summary(report)),
        pills(records),
      ),
      records.length ? null : el('div', { class: 'ad-empty' }, el('p', {}, TEXT.empty), el('p', { class: 'ad-mute' }, TEXT.emptyHint)),
      report.tasks.map((task) => taskSection(task, pr)),
      silentSection(report),
      issuesSection(report),
      el(
        'footer',
        { class: 'ad-foot' },
        el('a', { href: 'https://kirill-dev-pro.github.io/agentic-decisions/', target: '_blank', rel: 'noopener' }, TEXT.about),
        el('span', {}, ` · ${report.dir}/ @ `, el('code', {}, result.headSha.slice(0, 7))),
      ),
    ];
  }

  let panel = null;

  function renderPanel() {
    if (!panel || !state.pr) return;
    panel.replaceChildren(el('div', { class: 'ad-inner' }, panelContent(state.pr)));
  }

  function ensurePanel(bar, active) {
    document.querySelectorAll('[data-ad-bar]').forEach((b) => {
      if (b !== bar) {
        b.removeAttribute('data-ad-bar');
        b.removeAttribute('data-ad-on');
      }
    });
    if (!active) {
      if (bar) toggleAttr(bar, 'data-ad-on', false);
      if (panel?.isConnected) panel.remove();
      return;
    }
    if (!panel) {
      panel = el('section', { id: 'ad-panel', class: 'ad', 'aria-label': TEXT.title });
      renderPanel();
    }
    if (panel.previousElementSibling !== bar) bar.after(panel);
    toggleAttr(bar, 'data-ad-bar', true);
    toggleAttr(bar, 'data-ad-on', true);
  }

  // ---------------------------------------------------------------- цикл

  function tick() {
    const pr = parsePull();
    const key = pr ? `${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase() : null;
    if (key !== state.key) {
      state = { key, pr, result: null, loading: false };
      if (panel) {
        panel.remove();
        panel = null;
      }
      if (pr) load(key, pr);
    }
    if (!pr) {
      document.querySelectorAll('a[data-ad-tab]').forEach((t) => t.remove());
      document.querySelectorAll('[data-ad-on]').forEach((n) => n.removeAttribute('data-ad-on'));
      return;
    }

    const list = findTabList(pr);
    if (!list) return;
    const wanted = location.hash === HASH;
    const status = state.result?.status;
    const visible = status === 'ok' || status === 'error' || status === 'no-access' || (wanted && (state.loading || !state.result));
    const active = wanted && visible;
    ensureTab(pr, list, visible, active);
    ensurePanel(barOf(list), active);
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      observer.disconnect();
      try {
        tick();
      } finally {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
    });
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  document.addEventListener('turbo:load', schedule);
  schedule();
})();
