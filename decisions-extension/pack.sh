#!/bin/bash
# Архив расширения для Chrome Web Store и релизов на GitHub: dist/Decisions-for-GitHub.zip.
# Тесты в архив не входят.
set -euo pipefail
cd "$(dirname "$0")"
node test/parity.mjs >/dev/null || { echo "Проверка test/parity.mjs не прошла: расширение и decisions.mjs видят решения по-разному" >&2; exit 1; }
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')).version")
mkdir -p dist
rm -f dist/Decisions-for-GitHub.zip
zip -qrX dist/Decisions-for-GitHub.zip manifest.json _locales icons background.js content.js content.css journal.js diff.js report.js
echo "dist/Decisions-for-GitHub.zip ($VERSION)"
