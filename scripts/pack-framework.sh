#!/usr/bin/env bash
# Rebuild the pinned, installable SDK snapshots without using the host workspace.
set -euo pipefail
app=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

checkout() {
	local name=$1 commit=$2 source="$stage/$1"
	git init -q "$source"
	git -C "$source" fetch --quiet --depth 1 "https://github.com/Kozz-Bot/$name.git" "$commit"
	git -C "$source" checkout --quiet --detach "$commit"
}

checkout kozz-types a3e688d6900c6f3659c0748ac3e96a19fd4f5381
checkout kozz-module-maker 80243be84a6bfe1d6100f3366121026d315991cf
(
	cd "$stage/kozz-types"
	npm ci --ignore-scripts --no-audit --no-fund
	./node_modules/.bin/tsc --noEmitOnError
)
(
	cd "$stage/kozz-module-maker"
	npm ci --ignore-scripts --no-audit --no-fund
	./node_modules/.bin/tsc --emitDeclarationOnly --noEmitOnError
	npm run build
)

mkdir -p "$app/vendor"
for package in kozz-types kozz-module-maker; do
	(
		cd "$stage/$package"
		node <<'JS'
const fs = require('node:fs');
const manifest = require('./package.json');
manifest.version += '-gramonta.1';
manifest.private = true;
manifest.files = ['dist'];
if (manifest.name === 'kozz-module-maker') {
	manifest.dependencies['kozz-types'] = '0.2.1-gramonta.1';
}
fs.writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\n');
JS
		npm pack --ignore-scripts --pack-destination "$app/vendor"
	)
done