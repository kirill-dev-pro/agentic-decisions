#!/bin/sh
# Собирает релиз приложения для GitHub в dist/release/:
#
#   Decisions.zip   приложение, подписанное Developer ID, нотаризованное, с вклеенным билетом
#   SHA256SUMS
#
# Имя архива без версии: сайт и приложение берут releases/latest/download/Decisions.zip,
# и ссылка не меняется от релиза к релизу. Версия записана в самом приложении.
#
#   VERSION=0.2.0 ./release.sh
#
# Нотаризация идёт через профиль notarytool в связке ключей (NOTARY_PROFILE, по умолчанию
# agentic-context: тот же разработчик). Профиль создаётся один раз:
#   xcrun notarytool store-credentials <имя> --apple-id <Apple ID> --team-id <team id> --password <пароль приложения>
#
# Опубликовать: gh release create v$VERSION dist/release/Decisions.zip dist/release/SHA256SUMS \
#   --title "Decisions $VERSION" --notes-file <файл с описанием>
set -eu
cd "$(dirname "$0")"
: "${VERSION:?укажи версию: VERSION=0.2.0 ./release.sh}"
NOTARY_PROFILE=${NOTARY_PROFILE:-agentic-context}
if [ -z "${SIGN_ID:-}" ]; then
  SIGN_ID=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)
  [ -n "$SIGN_ID" ] || { echo "release.sh: в связке ключей нет сертификата Developer ID Application" >&2; exit 1; }
fi

# Версия для людей и номер сборки, который растёт с каждым релизом.
plutil -replace CFBundleShortVersionString -string "$VERSION" Info.plist
BUILD=$(( $(plutil -extract CFBundleVersion raw Info.plist) + 1 ))
plutil -replace CFBundleVersion -string "$BUILD" Info.plist

SIGN_ID="$SIGN_ID" ./build.sh

APP=dist/Decisions.app
OUT=dist/release
rm -rf "$OUT"
mkdir -p "$OUT"

ditto -c -k --keepParent "$APP" "$OUT/notarize.zip"
xcrun notarytool submit "$OUT/notarize.zip" --keychain-profile "$NOTARY_PROFILE" --wait
rm "$OUT/notarize.zip"
xcrun stapler staple "$APP"
spctl --assess --type execute "$APP"

ditto -c -k --keepParent "$APP" "$OUT/Decisions.zip"
(cd "$OUT" && shasum -a 256 Decisions.zip > SHA256SUMS)
echo "Релиз $VERSION (сборка $BUILD) в $OUT:"
ls -l "$OUT"
