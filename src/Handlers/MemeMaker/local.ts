import { escape } from 'he';
import sharp from 'sharp';
import type { Media } from 'kozz-types';

export async function renderLocalMeme(media: Media, top: string, bottom: string) {
	if (media.transportType !== 'b64' || media.data.length > 32 * 1024 * 1024)
		throw new Error('A imagem precisa estar disponível e ter até 24 MB.');
	if (top.length > 120 || bottom.length > 120)
		throw new Error('Use até 120 caracteres em cada texto.');
	const image = await sharp(Buffer.from(media.data, 'base64'), {
		limitInputPixels: 16_000_000,
	})
		.rotate()
		.resize(960, 960, { fit: 'inside' })
		.jpeg()
		.toBuffer({ resolveWithObject: true });
	const { width, height } = image.info;
	const fontSize = Math.max(12, Math.min(52, Math.floor(width / 18)));
	const padding = Math.max(3, Math.floor(fontSize / 4));
	const overlays: sharp.OverlayOptions[] = [];
	for (const [text, lower] of [
		[top, false],
		[bottom, true],
	] as const) {
		if (!text.trim()) continue;
		const caption = await sharp({
			text: {
				text: `<span foreground="white" background="black">${escape(text)}</span>`,
				font: `Sans Bold ${fontSize}`,
				width: Math.max(1, width - 2 * padding),
				height: Math.max(1, Math.floor(height / 3)),
				align: 'centre',
				rgba: true,
			},
		})
			.png()
			.toBuffer({ resolveWithObject: true });
		overlays.push({
			input: caption.data,
			left: Math.max(0, Math.floor((width - caption.info.width) / 2)),
			top: lower
				? Math.max(0, height - caption.info.height - padding)
				: Math.min(padding, height - caption.info.height),
		});
	}
	return sharp(image.data).composite(overlays).jpeg().toBuffer();
}
