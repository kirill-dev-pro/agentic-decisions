#!/bin/bash
# Собирает dist/Decisions.app. Утилита и шаблоны берутся из ../decisions-kit.
set -euo pipefail
cd "$(dirname "$0")"

swift build -c release

APP=dist/Decisions.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/kit"
cp .build/release/Decisions "$APP/Contents/MacOS/Decisions"
cp Info.plist "$APP/Contents/Info.plist"
cp ../decisions-kit/decisions.mjs "$APP/Contents/Resources/kit/"
cp -R ../decisions-kit/templates "$APP/Contents/Resources/kit/"
# Название приложения и системные меню на языке системы: английский и русский.
cp -R Localization/*.lproj "$APP/Contents/Resources/"
xcrun actool Assets.xcassets --compile "$APP/Contents/Resources" --platform macosx \
  --minimum-deployment-target 13.0 --accent-color AccentColor \
  --output-partial-info-plist "$(mktemp)" > /dev/null
if [ -f AppIcon.icns ]; then cp AppIcon.icns "$APP/Contents/Resources/"; fi
# Подпись. По умолчанию ad hoc, для своей машины. release.sh передаёт SIGN_ID с Developer ID:
# тогда с hardened runtime и меткой времени, без них нотаризация не пройдёт.
SIGN_ID=${SIGN_ID:--}
case "$SIGN_ID" in
  -) codesign --force --sign - "$APP" ;;
  *) codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP" ;;
esac
codesign --verify --strict "$APP"

echo "Готово: $(pwd)/$APP"
