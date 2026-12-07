/**
 * Turns a dropped, pasted or chosen file into an attachment: images, PDFs and
 * any UTF-8 text file. Images that exceed the API's limits are scaled down
 * here; everything else is checked and sent unchanged.
 */
import { ATTACHMENT_LIMITS, IMAGE_TYPES, type Attachment, type ImageType } from '../../shared/attachments';
import { api } from './api';

/** `source`: where it came from when not from the person's own files, e.g. an image in a ticket's description. */
export type Pending = Attachment & { id: string; bytes: number; note?: string; source?: string };

const MB = 1024 * 1024;
const fmt = (n: number) => (n < 1024 ? `${n} B` : n < MB ? `${Math.round(n / 1024)} KB` : `${(n / MB).toFixed(1)} MB`);
export { fmt as formatBytes };

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Text if it decodes as UTF-8 and has no NUL bytes (binary formats almost always do). */
function asText(buf: ArrayBuffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}

async function scaleDown(file: File, type: 'image/png' | 'image/jpeg', quality = 0.9): Promise<{ blob: Blob; type: ImageType; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  // Claude scales images whose long edge is over 1568 px down to that anyway, so nothing it would see is lost.
  const scale = Math.min(1, 1568 / longest);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not scale the image'))), type, quality));
  return { blob, type, width: canvas.width, height: canvas.height };
}

/** Throws an Error whose message is meant for the person. */
export async function readAttachment(file: File): Promise<Pending> {
  const id = crypto.randomUUID();
  const name = file.name || (file.type.startsWith('image/') ? 'Pasted image' : 'Pasted file');
  if ((IMAGE_TYPES as readonly string[]).includes(file.type)) {
    let blob: Blob = file;
    let mediaType = file.type as ImageType;
    let note: string | undefined;
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) throw new Error(`${name} could not be read as an image.`);
    const tooLarge = Math.max(bitmap.width, bitmap.height) > ATTACHMENT_LIMITS.imageEdge || file.size > ATTACHMENT_LIMITS.imageBytes;
    bitmap.close();
    // GIFs are sent as they are (scaling would drop the animation); only oversized stills are scaled.
    if (tooLarge && file.type !== 'image/gif') {
      // PNG keeps screenshots crisp; anything still too large falls back to JPEG at decreasing quality.
      let scaled = await scaleDown(file, file.type === 'image/png' ? 'image/png' : 'image/jpeg');
      for (const quality of [0.85, 0.7, 0.5]) {
        if (scaled.blob.size <= ATTACHMENT_LIMITS.imageBytes) break;
        scaled = await scaleDown(file, 'image/jpeg', quality);
      }
      blob = scaled.blob;
      mediaType = scaled.type;
      note = `scaled to ${scaled.width}×${scaled.height}`;
    }
    if (blob.size > ATTACHMENT_LIMITS.imageBytes) throw new Error(`${name} is larger than ${fmt(ATTACHMENT_LIMITS.imageBytes)}, even scaled down.`);
    return { id, kind: 'image', name, mediaType, data: toBase64(await blob.arrayBuffer()), bytes: blob.size, note };
  }
  if (file.type.startsWith('image/')) throw new Error(`${name}: ${file.type.replace('image/', '').toUpperCase()} images can’t be sent. Use PNG, JPEG, GIF or WebP.`);
  const buf = await file.arrayBuffer();
  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    if (file.size > ATTACHMENT_LIMITS.pdfBytes) throw new Error(`${name} is larger than ${fmt(ATTACHMENT_LIMITS.pdfBytes)}.`);
    return { id, kind: 'pdf', name, mediaType: 'application/pdf', data: toBase64(buf), bytes: file.size };
  }
  const text = asText(buf);
  if (text === null) throw new Error(`${name} isn’t text, an image or a PDF, so Claude can’t read it as an attachment.`);
  if (text.length > ATTACHMENT_LIMITS.textChars) throw new Error(`${name} is too long to attach (${fmt(file.size)}).`);
  return { id, kind: 'text', name, text, bytes: file.size };
}

/** Whether one more file fits in a message with these; throws an Error meant for the person if not. */
export function checkFits(cur: Pending[], p: Pending) {
  if (cur.length >= ATTACHMENT_LIMITS.count) throw new Error(`At most ${ATTACHMENT_LIMITS.count} attachments per message.`);
  if (cur.reduce((n, f) => n + f.bytes, 0) + p.bytes > ATTACHMENT_LIMITS.totalBytes) throw new Error(`Attachments can total at most ${fmt(ATTACHMENT_LIMITS.totalBytes)}.`);
}

/** Uploads a file to Linear and returns the Markdown that puts it in a ticket: an image as an image, anything else as a link. */
export async function uploadToLinear(a: Attachment): Promise<string> {
  const name = a.name.replace(/[[\]\n]/g, ' ');
  const mediaType = a.kind === 'text' ? 'text/plain' : a.mediaType;
  const data = a.kind === 'text' ? toBase64(new TextEncoder().encode(a.text).buffer) : a.data;
  const { url } = await api<{ url: string }>('/tickets/uploads', { method: 'POST', body: { name, mediaType, data } });
  return `${a.kind === 'image' ? '!' : ''}[${name}](${url})`;
}

/** The payload sent to Vactory: the attachment without the browser-only fields. */
export function toPayload(p: Pending): Attachment {
  if (p.kind === 'text') return { kind: 'text', name: p.name, text: p.text };
  return { kind: p.kind, name: p.name, mediaType: p.mediaType, data: p.data } as Attachment;
}
