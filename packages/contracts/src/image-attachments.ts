import { z } from 'zod';

export const MAX_IMAGE_ATTACHMENTS = 4;
export const IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type ImageMimeType = (typeof IMAGE_MIME_TYPES)[number];

export const imageAttachmentSchema = z
  .object({
    url: z.string().min(1).max(2048),
    mimeType: z.enum(IMAGE_MIME_TYPES),
  })
  .strict();

export const imageAttachmentsSchema = z
  .array(imageAttachmentSchema)
  .max(MAX_IMAGE_ATTACHMENTS);
export type ImageAttachment = z.output<typeof imageAttachmentSchema>;

export function isImageMimeType(mimeType: string): mimeType is ImageMimeType {
  return IMAGE_MIME_TYPES.some((candidate) => candidate === mimeType);
}
