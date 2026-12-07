/**
 * Files attached to a message. They reach Claude Code as Messages-API content
 * blocks (image, PDF document, plain-text document), the same blocks the
 * terminal sends for a pasted image, so nothing is written to disk and no
 * permission changes. Other binary formats are not attachable.
 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/** What can be put in a ticket: the same kinds of files Claude can read. */
export const UPLOAD_TYPES = [...IMAGE_TYPES, 'application/pdf', 'text/plain'] as const;
export type UploadType = (typeof UPLOAD_TYPES)[number];

export const ATTACHMENT_LIMITS = {
  count: 10,
  imageBytes: 5 * 1024 * 1024, // the API's per-image limit
  imageEdge: 8000, // the API's per-image dimension limit
  pdfBytes: 20 * 1024 * 1024,
  textChars: 500_000,
  totalBytes: 30 * 1024 * 1024,
};

export type Attachment =
  | { kind: 'image'; name: string; mediaType: ImageType; data: string } // base64
  | { kind: 'pdf'; name: string; mediaType: 'application/pdf'; data: string } // base64
  | { kind: 'text'; name: string; text: string };

/** What a conversation keeps about an attachment: never its contents. */
export interface AttachmentMeta {
  kind: Attachment['kind'];
  name: string;
}

export const attachmentMeta = (a: Attachment): AttachmentMeta => ({ kind: a.kind, name: a.name });

/** Decoded size of a base64 string. */
export const base64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

export const attachmentBytes = (a: Attachment) => (a.kind === 'text' ? a.text.length : base64Bytes(a.data));
