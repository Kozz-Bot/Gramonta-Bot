import { existsSync } from 'node:fs';
import path from 'node:path';

export const savedMediaDirectory = 'media/saved';

export function savedMediaWriteDirectory(): string {
	const state = process.env.KOZZ_TOKEN && process.env.KOZZ_MODULE_STATE_DIR;
	return path.resolve(state || '.', savedMediaDirectory);
}

// A custom file wins over the version bundled with the current checkout.
export function savedMediaReadPath(relativeFile: string): string {
	const bundled = path.resolve(relativeFile);
	const custom = path.join(savedMediaWriteDirectory(), path.relative(savedMediaDirectory, relativeFile));
	return custom !== bundled && existsSync(custom) ? custom : bundled;
}