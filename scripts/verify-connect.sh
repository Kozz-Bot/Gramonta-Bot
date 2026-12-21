#!/usr/bin/env bash
# Build only reviewed source paths in a disposable copy, never in the runtime checkout.
set -euo pipefail
export LC_ALL=C
app_source=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
workspace=$(cd -- "$app_source/../.." && pwd -P)
mode=${1:---checkout}
case "$mode" in
	--checkout|--worktree) ;;
	*) echo 'Uso: npm run verify:connect -- [--checkout|--worktree]' >&2; exit 2 ;;
esac
[[ $# -le 1 ]]
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 && $(bun --version) == 1.3.11 ]] || {
	echo 'A verificação requer Node.js 24 e Bun 1.3.11.' >&2; exit 2
}
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
mkdir -p "$root"/{home,tmp,cache,pm2}
packages=(framework/kozz-{types,boundary-maker,module-maker,gw,zapo} instances/kozz-{gramonta-bot,api} ../API-Gateway)
# The HTTP proxy tests resolve API-Gateway as a sibling of the workspace.
tree="$root/kozz"

allowed() {
	case "$1" in
		.*/*|*/.*|*/node_modules/*|*/dist/*|src/Handlers/*.json) return 1 ;;
		package.json|package-lock.json|bun.lock|tsconfig.json|.babelrc|vitest.config.ts|scripts/install-background-model.cjs|patches/youtube-search+1.1.6.patch) return 0 ;;
		src/*|test/*|dashboard/*|panel/*)
			case "$1" in
				*.ts|*.tsx|*.mts|*.js|*.mjs|*.cjs|*.css|*.html|*.svg|*/tsconfig.json) return 0 ;;
			esac ;;
	esac
	return 1
}

snapshot() {
	local package=$1 source="$workspace/$1" target="$tree/$1" file
	local -a files=()
	printf '%s %s (%s)\n' "$package" "$(git -C "$source" rev-parse HEAD)" "$mode"
	if [[ $mode == --checkout && -n $(git -C "$source" status --porcelain --untracked-files=all) ]]; then
		echo "Checkout com mudanças em $package; use --worktree para validar um candidato local." >&2
		return 1
	fi
	if [[ $mode == --checkout ]]; then
		git -C "$source" ls-tree -r --name-only -z HEAD > "$root/source-files"
	else
		git -C "$source" ls-files -z --deduplicate --cached --others --exclude-standard > "$root/source-files"
	fi
	while IFS= read -r -d '' file; do
		# Copy the public edge implementation, never the host's route configuration.
		if [[ $package == ../API-Gateway ]]; then
			case "$file" in package.json|package-lock.json|tsconfig.json|src/index.ts|src/server.ts|src/Proxy/index.ts) ;; *) continue ;; esac
		fi
		allowed "$file" || continue
		[[ -f $source/$file && ! -L $source/$file ]] || continue
		files+=("$file")
	done < "$root/source-files"
	mkdir -p "$target"
	(cd "$source" && printf '%s\0' "${files[@]}" | tar --null --no-recursion -T - -cf -) |
		tar -xf - -C "$target"
}

for package in "${packages[@]}"; do snapshot "$package"; done
# Inherit only executables, never credentials, service URLs or runtime overrides.
isolated=(env -i "PATH=$PATH" "HOME=$root/home" "TMPDIR=$root/tmp" "PM2_HOME=$root/pm2"
	"npm_config_cache=$root/cache/npm" "BUN_INSTALL_CACHE_DIR=$root/cache/bun"
	ONNXRUNTIME_NODE_INSTALL=skip CI=true LC_ALL=C)
cd "$tree"
app="$tree/instances/kozz-gramonta-bot"

npm_ci() { "${isolated[@]}" npm ci --no-audit --no-fund; }
npm_run() { "${isolated[@]}" npm run "$@"; }
build_with_aliases() {
	npm_ci
	npm_run build -- --noEmitOnError
	"${isolated[@]}" ./node_modules/.bin/link-module-alias
}

(cd framework/kozz-types && npm_ci && "${isolated[@]}" ./node_modules/.bin/tsc --noEmitOnError)
(cd framework/kozz-boundary-maker && npm_ci && npm_run build -- --noEmitOnError)
(cd framework/kozz-module-maker && npm_ci && "${isolated[@]}" ./node_modules/.bin/tsc --emitDeclarationOnly --noEmitOnError && npm_run build)
(cd framework/kozz-gw && build_with_aliases)
(cd framework/kozz-zapo && build_with_aliases)
(
	cd "$app"
	"${isolated[@]}" bun install --frozen-lockfile --linker hoisted
	# Bun materializes file: packages. Use the canonical sources (and their own
	# dependencies) just as the runtime and the framework's npm installs do.
	for package in kozz-types kozz-module-maker; do
		test -f "node_modules/$package/package.json"
		rm -rf -- "node_modules/$package"
		ln -s "../../../framework/$package" "node_modules/$package"
	done
	"${isolated[@]}" node -e 'if (require("yasms/package.json").version !== "1.0.2") process.exit(1)'
	"${isolated[@]}" ./node_modules/.bin/tsc --noEmit
	npm_run check:dashboard
	npm_run build
	test -s dist/tenant-worker.js
	test -s dist/Services/OwnerPanel/public/painel-assets/index.html
	# Fetch the public, checksum-pinned CPU test asset; never reuse the host's model.
	npm_run setup:background
)

node_suite() {
	local suite=$1 minimum=$2 log="$root/$1.tap"
	shift 2
	"${isolated[@]}" node --test --test-concurrency=1 --test-reporter=tap "$@" | tee "$log"
	awk -v suite="$suite" -v min="$minimum" '
		/^# pass [0-9]+$/ { passed = $3 }
		END {
			printf "%s: %d aprovados (mínimo: %d)\n", suite, passed, min
			exit !(passed >= min)
		}
	' "$log"
}

(cd framework/kozz-module-maker && node_suite module-maker 5 test/*.test.cjs)
(cd framework/kozz-zapo && node_suite zapo 126 test/*.test.cjs)
(
	cd framework/kozz-gw
	"${isolated[@]}" npm test -- --reporter=json --outputFile="$root/gateway.json"
	"${isolated[@]}" node -e 'const r = require(process.argv[1]); console.log(`gateway: ${r.numPassedTests} aprovados (mínimo: 21)`); if (!r.success || !(r.numPassedTests >= 21)) process.exit(1)' "$root/gateway.json"
)
(
	cd "$app"
	connect=(test/tenant-gateway.test.cjs test/multitenant-storage.test.cjs test/tenant-portal.test.cjs)
	node_suite tenant-gateway 1 "${connect[0]}"
	node_suite multitenant-storage 1 "${connect[1]}"
	node_suite tenant-portal 3 "${connect[2]}"
	other=()
	for file in test/*.test.cjs; do
		case "$file" in test/tenant-gateway.test.cjs|test/multitenant-storage.test.cjs|test/tenant-portal.test.cjs) ;; *) other+=("$file") ;; esac
	done
	node_suite gramonta 249 "${other[@]}"
)
(
	cd ../API-Gateway
	mkdir -p src/Router
	cat >src/Router/routes.ts <<'ROUTES'
import type { ProxyRoute } from '../Proxy';
// Runtime routes are supplied by the host. Integration tests inject loopback routes.
export const ROUTES: ProxyRoute[] = [];
ROUTES
	npm_ci
	npm_run build -- --noEmitOnError
)
(cd instances/kozz-api && npm_ci && node_suite kozz-api 3 test/*.test.cjs)