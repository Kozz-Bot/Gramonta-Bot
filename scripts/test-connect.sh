#!/usr/bin/env bash
# Keep the layout used by the integration tests, without writing to the live dist trees.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
app="$root/instances/kozz-gramonta-bot"
mkdir -p "$app/test/fixtures" "$app/test/helpers"
ln -s "$PWD/node_modules" "$app/node_modules"
cp test/{tenant-*,media-download,twitter,social-video,command-links,multitenant-storage,command-media,owner-role}.test.cjs "$app/test/"
cp test/helpers/download-harness.cjs "$app/test/helpers/"
cp test/fixtures/{multitenant-worker,owner-account}.cjs "$app/test/fixtures/"
export PM2_HOME="$root/pm2"
export KOZZ_TEST_APP_BUILD="$app/dist"
export KOZZ_TEST_ZAPO_BUILD="$root/framework/kozz-zapo/dist"
export KOZZ_DASHBOARD_OUT_DIR="$app/dist/Services/OwnerPanel/public/painel-assets"

./node_modules/.bin/tsc --noEmit
npm run check:dashboard
for package in kozz-gw kozz-zapo; do
	target="$root/framework/$package"
	mkdir -p "$target"
	ln -s "$PWD/../../framework/$package/node_modules" "$target/node_modules"
	./node_modules/.bin/tsc -p "../../framework/$package" --outDir "$target/dist"
done
./node_modules/.bin/babel src --extensions .ts,.tsx --copy-files --out-dir "$app/dist"
npm run build:dashboard
cd "$app"
node --test --test-isolation=none --test-reporter=tap test/*.test.cjs
