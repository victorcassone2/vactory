import { z } from 'zod';
import { ATTACHMENT_LIMITS, attachmentBytes, base64Bytes, IMAGE_TYPES, type Attachment, type ImageType, type UploadType } from '../shared/attachments';
import { badRequest } from './errors';

const name = z.string().trim().min(1).max(255);
const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Attachment data is not base64');

export const AttachmentInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), name, mediaType: z.enum(IMAGE_TYPES), data: base64 }).strict(),
  z.object({ kind: z.literal('pdf'), name, mediaType: z.literal('application/pdf'), data: base64 }).strict(),
  z.object({ kind: z.literal('text'), name, text: z.string().max(ATTACHMENT_LIMITS.textChars) }).strict(),
]);
export const AttachmentsInput = z.array(AttachmentInput).max(ATTACHMENT_LIMITS.count).default([]);

/** Leading bytes each declared type must start with; the API rejects mismatches mid-turn otherwise. */
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

/** Which supported image type these bytes are, judged by their leading bytes alone. */
export function sniffImage(b: Buffer): ImageType | null {
  return IMAGE_TYPES.find((t) => MAGIC[t](b)) ?? null;
}

/** Whether these bytes are what they are said to be: an image or PDF by its leading bytes, text if it is UTF-8 without NUL bytes. */
export function isType(b: Buffer, mediaType: UploadType): boolean {
  if (mediaType !== 'text/plain') return MAGIC[mediaType](b);
  try {
    return !new TextDecoder('utf-8', { fatal: true }).decode(b).includes('\0');
  } catch {
    return false;
  }
}

/** Checks sizes and content types; the browser checks too, but the server never relies on it. */
export function checkAttachments(list: Attachment[]): Attachment[] {
  let total = 0;
  for (const a of list) {
    const bytes = attachmentBytes(a);
    total += bytes;
    if (a.kind === 'text') continue;
    const max = a.kind === 'image' ? ATTACHMENT_LIMITS.imageBytes : ATTACHMENT_LIMITS.pdfBytes;
    if (base64Bytes(a.data) > max) throw badRequest(`${a.name} is larger than ${max / 1024 / 1024} MB`);
    if (!MAGIC[a.mediaType](Buffer.from(a.data.slice(0, 24), 'base64'))) throw badRequest(`${a.name} is not a valid ${a.mediaType} file`);
  }
  if (total > ATTACHMENT_LIMITS.totalBytes) throw badRequest(`Attachments are larger than ${ATTACHMENT_LIMITS.totalBytes / 1024 / 1024} MB in total`);
  return list;
}
