// Разбор unified diff, который GitHub отдаёт по адресу …/pull/N.diff, и восстановление
// файла до изменений по файлу после них: так не нужен коммит, от которого ветка отошла.
(function (root) {
  'use strict';

  // git берёт в кавычки пути с необычными знаками, а байты не из ASCII пишет восьмеричными кодами.
  function unquote(s) {
    if (!s.startsWith('"') || !s.endsWith('"')) return s;
    const bytes = [];
    const encoder = new TextEncoder();
    const escapes = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
    for (let i = 1; i < s.length - 1; i += 1) {
      const c = s[i];
      if (c === '\\') {
        const next = s[i + 1];
        if (/[0-7]/.test(next)) {
          bytes.push(parseInt(s.slice(i + 1, i + 4), 8));
          i += 3;
        } else {
          bytes.push(escapes[next] ?? next.charCodeAt(0));
          i += 1;
        }
      } else {
        for (const b of encoder.encode(c)) bytes.push(b);
      }
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  }

  const stripSide = (p) => unquote(p.replace(/\t$/, '')).replace(/^[ab]\//, '');

  // «a/путь b/путь» из строки diff --git: нужен, когда строк ---/+++ нет (переименование без правок, двоичный файл).
  function headerPaths(header) {
    if (header.startsWith('"')) {
      const m = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*"|\S.*)$/.exec(header);
      if (m) return [stripSide(m[1]), stripSide(m[2])];
    }
    // Путь без кавычек может содержать пробелы: ищем разбиение, где обе половины совпадают.
    for (let i = header.indexOf(' b/'); i !== -1; i = header.indexOf(' b/', i + 1)) {
      const a = header.slice(0, i);
      const b = header.slice(i + 1);
      if (a.slice(2) === b.slice(2)) return [stripSide(a), stripSide(b)];
    }
    const parts = header.split(' ');
    return [stripSide(parts[0] ?? ''), stripSide(parts.slice(1).join(' '))];
  }

  function parseDiff(text) {
    const files = [];
    const lines = text.split('\n');
    let file = null;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];

      if (line.startsWith('diff --git ')) {
        file = { path: null, oldPath: null, status: 'M', binary: false, hunks: [], insertions: 0, deletions: 0 };
        file.headerPaths = headerPaths(line.slice('diff --git '.length));
        files.push(file);
        continue;
      }
      if (!file) continue;

      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk) {
        const h = {
          oldStart: Number(hunk[1]),
          oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
          newStart: Number(hunk[3]),
          newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
          lines: [],
        };
        // Строки ханка считаем по заголовку: удалённая строка «-- x» не должна сойти за заголовок файла.
        let oldLeft = h.oldLines;
        let newLeft = h.newLines;
        while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
          const body = lines[i + 1];
          const c = body[0];
          if (c === ' ' || body === '') {
            // Пустая строка без пробела бывает, если пробел в конце обрезали по дороге.
            h.lines.push(body === '' ? ' ' : body);
            oldLeft -= 1;
            newLeft -= 1;
          } else if (c === '-') {
            h.lines.push(body);
            oldLeft -= 1;
            file.deletions += 1;
          } else if (c === '+') {
            h.lines.push(body);
            newLeft -= 1;
            file.insertions += 1;
          } else if (c === '\\') {
            h.lines.push(body);
          } else {
            break;
          }
          i += 1;
        }
        // «\ No newline at end of file» после последней строки ханка.
        if (lines[i + 1]?.startsWith('\\')) {
          h.lines.push(lines[i + 1]);
          i += 1;
        }
        file.hunks.push(h);
        continue;
      }

      if (line.startsWith('new file mode')) file.status = 'A';
      else if (line.startsWith('deleted file mode')) file.status = 'D';
      else if (line.startsWith('rename from ')) {
        file.status = 'R';
        file.oldPath = unquote(line.slice('rename from '.length));
      } else if (line.startsWith('rename to ')) {
        file.status = 'R';
        file.path = unquote(line.slice('rename to '.length));
      } else if (line.startsWith('--- ')) {
        const p = line.slice(4);
        if (p === '/dev/null') file.status = 'A';
        else file.oldPath ??= stripSide(p);
      } else if (line.startsWith('+++ ')) {
        const p = line.slice(4);
        if (p === '/dev/null') file.status = 'D';
        else file.path ??= stripSide(p);
      } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        file.binary = true;
      }
    }

    for (const f of files) {
      const [a, b] = f.headerPaths;
      delete f.headerPaths;
      if (f.status === 'D') {
        f.path = f.oldPath ?? a;
        f.oldPath = null;
      } else {
        f.path ??= b;
        if (f.status !== 'R') f.oldPath = null;
      }
    }
    return files;
  }

  function splitLines(text) {
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
  }

  class StaleError extends Error {
    constructor(message) {
      super(message);
      this.name = 'StaleError';
    }
  }

  // Файл до изменений: обращаем ханки над файлом после изменений.
  // Если файл не совпал с диффом, ветку успели обновить: тогда StaleError.
  function reverseApply(headText, hunks) {
    const head = splitLines(headText);
    const out = [];
    let pos = 0;
    for (const h of hunks) {
      const start = h.newLines === 0 ? h.newStart : h.newStart - 1;
      if (start < pos || start > head.length) throw new StaleError('hunk out of range');
      while (pos < start) out.push(head[pos++]);
      for (const l of h.lines) {
        const c = l[0];
        if (c === ' ' || c === '+') {
          if (head[pos] !== l.slice(1)) throw new StaleError('content differs from the diff');
          if (c === ' ') out.push(head[pos]);
          pos += 1;
        } else if (c === '-') {
          out.push(l.slice(1));
        }
      }
    }
    while (pos < head.length) out.push(head[pos++]);
    return out.length ? `${out.join('\n')}\n` : '';
  }

  // Новый файл целиком лежит в диффе: строки «+».
  const addedText = (hunks) => {
    const lines = hunks.flatMap((h) => h.lines.filter((l) => l[0] === '+').map((l) => l.slice(1)));
    return lines.length ? `${lines.join('\n')}\n` : '';
  };

  // Удалённый файл тоже целиком в диффе: строки «-».
  const removedText = (hunks) => {
    const lines = hunks.flatMap((h) => h.lines.filter((l) => l[0] === '-').map((l) => l.slice(1)));
    return lines.length ? `${lines.join('\n')}\n` : '';
  };

  const api = { parseDiff, reverseApply, addedText, removedText, StaleError, unquote };
  root.DecisionsDiff = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
