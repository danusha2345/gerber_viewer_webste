#!/usr/bin/env bash
# Воспроизводит окружение миграции на движок GRX.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/.."
[ -d grx-src ] || git clone --depth 1 https://github.com/hpcreery/GRX grx-src
corepack enable pnpm 2>/dev/null || true
cd grx-src
pnpm install
bunx turbo build --filter=@grx/engine     # собрать движок в packages/engine/dist
# подложить funnel-app как workspace-приложение
rm -rf apps/funnel && cp -r "$HERE/app" apps/funnel
cp ../../gerber_viewer_webste/test-data/real/Ruthie_V1R0_altium_2layer.zip apps/funnel/public/sample.zip 2>/dev/null || true
pnpm install
echo "Готово. Запуск: cd grx-src/apps/funnel && pnpm dev  (порт 5055)"
