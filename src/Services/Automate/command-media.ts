import express from 'express';
import type { Request, Response } from 'express';
import {
	lstat,
	mkdir,
	mkdtemp,
	rename,
	rm,
	unlink,
	writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { probePeriodicVideo } from '../PeriodicStatus/video';
import type { CommandMediaSlot } from '../TenantActivation/dashboard-contracts';
import { pairingRoot } from '../TenantActivation/pairing';
import { AutomationError } from './bridge';
import { commandMediaSlots, type MediaSlot } from './command-media-catalog';

const maxStickerBytes = 480 * 1024;
const uploads = new Set<string>();
const isMissing = (error: unknown) =>
	(error as NodeJS.ErrnoException)?.code === 'ENOENT';
const unavailable = () =>
	new AutomationError(404, 'Mídia não encontrada.', 'media_not_found');
const invalidMedia = (message: string) =>
	new AutomationError(422, message, 'invalid_media');
const rawUpload = (limit: number) =>
	express.raw({ type: 'application/octet-stream', limit, inflate: false });

function readUpload(req: Request, res: Response, maxBytes: number): Promise<Buffer> {
	if (!req.is('application/octet-stream'))
		throw new AutomationError(
			415,
			'Envie o arquivo selecionado.',
			'invalid_media_type'
		);
	return new Promise((resolve, reject) => {
		rawUpload(maxBytes)(req, res, (error?: { status?: number }) => {
			if (error?.status === 413)
				return reject(
					new AutomationError(
						413,
						`O arquivo deve ter até ${maxBytes / 1024 ** 2} MB.`,
						'media_too_large'
					)
				);
			if (error || !Buffer.isBuffer(req.body) || !req.body.length)
				return reject(
					invalidMedia('O arquivo está vazio ou não pôde ser recebido.')
				);
			resolve(req.body);
		});
	});
}

async function prepareImage(bytes: Buffer, slot: MediaSlot) {
	const png = bytes
		.subarray(0, 8)
		.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
	const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
	const webp =
		bytes.toString('ascii', 0, 4) === 'RIFF' &&
		bytes.toString('ascii', 8, 12) === 'WEBP';
	if (!png && !jpeg && !webp)
		throw invalidMedia('Escolha uma imagem PNG, JPEG ou WebP.');
	try {
		const image = sharp(bytes, {
			animated: true,
			limitInputPixels: 32_000_000,
			failOn: 'warning',
		});
		const {
			format,
			pages = 1,
			width = 0,
			height = 0,
			pageHeight = height,
		} = await image.metadata();
		if (format !== (png ? 'png' : jpeg ? 'jpeg' : 'webp')) throw new Error();
		if (pages > 1) {
			if (slot.kind !== 'sticker')
				throw invalidMedia('Escolha uma imagem sem animação para este horário.');
			if (
				!webp ||
				width !== 512 ||
				pageHeight !== 512 ||
				bytes.length > maxStickerBytes
			)
				throw invalidMedia(
					'Use uma figurinha animada WebP de 512 × 512 e até 480 KB.'
				);
			await image.stats();
			return bytes;
		}
		if (slot.kind === 'sticker') {
			const sticker = await image
				.rotate()
				.resize(512, 512, { fit: 'contain', background: '#00000000' })
				.webp({ quality: 82 })
				.toBuffer();
			if (sticker.length > maxStickerBytes)
				throw invalidMedia('A figurinha ficou muito grande. Escolha outra imagem.');
			return sticker;
		}
		const normalized = image.rotate();
		return await (
			slot.filename.endsWith('.png')
				? normalized.png()
				: normalized.flatten({ background: 'white' }).jpeg({ quality: 90 })
		).toBuffer();
	} catch (error) {
		if (error instanceof AutomationError) throw error;
		throw invalidMedia('A imagem está danificada ou tem dimensões grandes demais.');
	}
}

export function createCommandMedia(id: string) {
	if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
		throw unavailable();
	const root = path.join(pairingRoot(), id, 'bot');
	const slotFor = (slotId: string) => {
		const slot = commandMediaSlots.find(item => item.id === slotId);
		if (!slot) throw unavailable();
		return slot;
	};
	async function configuredFile(slot: MediaSlot) {
		for (const filename of slot.legacy
			? [slot.filename, slot.legacy]
			: [slot.filename]) {
			const file = path.join(root, filename);
			const info = await lstat(file).catch(error => {
				if (!isMissing(error)) throw error;
				return null;
			});
			if (info?.isFile() && info.size) return file;
		}
		return null;
	}
	async function change<T>(slot: MediaSlot, action: () => Promise<T>) {
		const key = path.join(root, slot.filename);
		if (uploads.has(key) || uploads.size >= 2)
			throw new AutomationError(
				429,
				'Aguarde o outro envio terminar e tente novamente.',
				'media_busy'
			);
		uploads.add(key);
		try {
			await action();
			return { configured: Boolean(await configuredFile(slot)) };
		} finally {
			uploads.delete(key);
		}
	}
	return {
		list: (): Promise<CommandMediaSlot[]> =>
			Promise.all(
				commandMediaSlots.map(async slot => ({
					id: slot.id,
					command: slot.command,
					label: slot.label,
					kind: slot.kind,
					maxBytes: slot.maxBytes,
					trimToSeconds: slot.trimToSeconds,
					configured: Boolean(await configuredFile(slot)),
				}))
			),
		async preview(slotId: string) {
			const file = await configuredFile(slotFor(slotId));
			if (!file) throw unavailable();
			return file;
		},
		upload(slotId: string, req: Request, res: Response, authorize: () => void) {
			const slot = slotFor(slotId);
			return change(slot, async () => {
				const bytes = await readUpload(req, res, slot.maxBytes);
				const filename = path.join(root, slot.filename);
				const data = slot.kind === 'video' ? bytes : await prepareImage(bytes, slot);
				if (data.length > slot.maxBytes)
					throw invalidMedia(
						'A mídia ficou grande demais. Escolha um arquivo menor.'
					);
				if (slot.kind === 'video' && bytes.toString('ascii', 4, 8) !== 'ftyp')
					throw invalidMedia('Escolha um vídeo MP4.');
				await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
				const directory = await mkdtemp(
					path.join(path.dirname(filename), '.upload-')
				);
				try {
					const staged = path.join(directory, path.basename(filename));
					await writeFile(staged, data, { mode: 0o600 });
					if (slot.kind === 'video') {
						const info = await probePeriodicVideo(staged).catch(() => {
							throw invalidMedia(
								'O vídeo MP4 está danificado ou não tem uma faixa de vídeo.'
							);
						});
						if (!info.compatible)
							throw invalidMedia('Use MP4 com vídeo H.264 e, se houver áudio, AAC.');
					}
					authorize();
					if (!res.destroyed) await rename(staged, filename);
				} finally {
					await rm(directory, { recursive: true, force: true });
				}
			});
		},
		remove(slotId: string) {
			const slot = slotFor(slotId);
			return change(slot, async () => {
				for (const filename of slot.legacy
					? [slot.legacy, slot.filename]
					: [slot.filename]) {
					await unlink(path.join(root, filename)).catch(error => {
						if (!isMissing(error)) throw error;
					});
				}
			});
		},
	};
}
