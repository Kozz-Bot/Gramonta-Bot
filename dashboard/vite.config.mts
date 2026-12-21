import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	base: '/wpp/painel-assets/',
	build: {
		outDir:
			process.env.KOZZ_DASHBOARD_OUT_DIR ||
			fileURLToPath(
				new URL('../dist/Services/OwnerPanel/public/painel-assets', import.meta.url)
			),
		emptyOutDir: true,
	},
});
