import { lookup as resolveHost } from 'node:dns/promises';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { isAbsolute, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';

import { z } from 'zod';

import {
  IMAGE_MIME_TYPES,
  type ChatImage,
  type ImageMimeType,
} from './types.js';

export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_EDGE = 4096;
const MAX_IMAGE_PIXELS = 12_000_000;
const LOCAL_BLOG_IMAGE =
  /^\/blogs\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.(?:jpe?g|png|webp)$/i;
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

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

export class ImageAttachmentError extends Error {
  readonly status = 400;
  readonly code = 'image_attachment_invalid';
}

export function isImageMimeType(mimeType: string): mimeType is ImageMimeType {
  return IMAGE_MIME_TYPES.some((candidate) => candidate === mimeType);
}

export interface ImageAttachmentLoaderOptions {
  uploadDirectory?: string | undefined;
  remoteHosts?: readonly string[] | undefined;
}

type ImageSource =
  | { kind: 'upload'; path: string; mimeType: ImageMimeType }
  | { kind: 'remote'; url: URL; mimeType: ImageMimeType };

export class ImageAttachmentLoader {
  readonly #uploadDirectory: string | undefined;
  readonly #remoteHosts: ReadonlySet<string>;

  constructor(options: ImageAttachmentLoaderOptions = {}) {
    if (
      options.uploadDirectory !== undefined &&
      !isAbsolute(options.uploadDirectory)
    ) {
      throw new Error('AI_IMAGE_UPLOAD_DIRECTORY must be an absolute path');
    }
    this.#uploadDirectory = options.uploadDirectory;
    const hosts = (options.remoteHosts ?? []).map((host) =>
      host.trim().toLowerCase(),
    );
    if (hosts.some((host) => !HOSTNAME.test(host) || isIP(host) !== 0)) {
      throw new Error(
        'AI_IMAGE_ALLOWED_HOSTS must contain exact DNS hostnames',
      );
    }
    this.#remoteHosts = new Set(hosts);
  }

  validate(raw: unknown): ImageAttachment[] {
    const parsed = imageAttachmentsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ImageAttachmentError(
        '每次最多可上传 4 张 JPEG、PNG 或 WebP 图片，每张需提供 url 与 mimeType。',
      );
    }
    for (const attachment of parsed.data) this.#source(attachment);
    return parsed.data;
  }

  async load(raw: unknown, signal?: AbortSignal): Promise<ChatImage[]> {
    const sources = this.validate(raw).map((attachment) =>
      this.#source(attachment),
    );
    return Promise.all(
      sources.map(async (source) => {
        const deadline = AbortSignal.timeout(8_000);
        const abort =
          signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
        let bytes: Buffer;
        try {
          bytes =
            source.kind === 'upload'
              ? await this.#readUpload(source.path, abort)
              : await readRemote(source.url, source.mimeType, abort);
        } catch (error) {
          if (error instanceof ImageAttachmentError) throw error;
          throw new ImageAttachmentError('图片暂时无法读取，请重新上传。');
        }
        const dimensions = imageDimensions(bytes, source.mimeType);
        if (dimensions === undefined) {
          throw new ImageAttachmentError(
            '图片内容与声明的格式不匹配，或文件已经损坏。',
          );
        }
        const [width, height] = dimensions;
        if (
          width < 1 ||
          height < 1 ||
          width > MAX_IMAGE_EDGE ||
          height > MAX_IMAGE_EDGE ||
          width * height > MAX_IMAGE_PIXELS
        ) {
          throw new ImageAttachmentError('图片尺寸超出上限。');
        }
        return {
          type: 'image',
          data: bytes.toString('base64'),
          mimeType: source.mimeType,
        };
      }),
    );
  }

  #source(attachment: ImageAttachment): ImageSource {
    if (
      LOCAL_BLOG_IMAGE.test(attachment.url) &&
      !attachment.url.includes('\n')
    ) {
      if (this.#uploadDirectory === undefined) {
        throw new ImageAttachmentError('当前服务没有配置本地图片目录。');
      }
      return {
        kind: 'upload',
        path: attachment.url.slice(1),
        mimeType: attachment.mimeType,
      };
    }
    let url: URL;
    try {
      if (/[\u0000-\u0020\u007f\\]/u.test(attachment.url))
        throw new Error('invalid URL');
      url = new URL(attachment.url);
    } catch {
      throw new ImageAttachmentError(
        '图片地址须为 /blogs/ 上传路径或获准的 HTTPS 地址。',
      );
    }
    if (
      url.protocol !== 'https:' ||
      url.port !== '' ||
      url.username !== '' ||
      url.password !== '' ||
      url.hash !== '' ||
      !this.#remoteHosts.has(url.hostname)
    ) {
      throw new ImageAttachmentError('图片地址不在许可范围内。');
    }
    return { kind: 'remote', url, mimeType: attachment.mimeType };
  }

  async #readUpload(path: string, signal: AbortSignal): Promise<Buffer> {
    const root = await realpath(this.#uploadDirectory ?? '');
    const file = await realpath(resolve(root, path));
    if (!file.startsWith(root + sep)) {
      throw new ImageAttachmentError('上传图片路径无效。');
    }
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) {
        throw new ImageAttachmentError('图片不是常规文件或超过 4 MB。');
      }
      return await readBounded(
        handle.createReadStream({ autoClose: false, signal }),
      );
    } finally {
      await handle.close();
    }
  }
}

async function readRemote(
  url: URL,
  mimeType: ImageMimeType,
  signal: AbortSignal,
): Promise<Buffer> {
  const addresses = await resolveHost(url.hostname, { all: true });
  signal.throwIfAborted();
  const pinned = addresses[0];
  if (
    pinned === undefined ||
    addresses.some(({ address, family }) => !isPublicAddress(address, family))
  ) {
    throw new ImageAttachmentError('图片主机没有可用的公网地址。');
  }
  return new Promise((resolveResponse, reject) => {
    const request = httpsRequest(
      url,
      {
        agent: false,
        family: pinned.family,
        lookup: (_host, _options, callback) =>
          callback(null, pinned.address, pinned.family),
        signal,
        headers: { accept: mimeType },
      },
      (response) => {
        const contentType = response.headers['content-type']
          ?.split(';', 1)[0]
          ?.trim()
          .toLowerCase();
        const size = Number(response.headers['content-length']);
        if (
          response.statusCode !== 200 ||
          contentType !== mimeType ||
          size > MAX_IMAGE_BYTES
        ) {
          response.destroy();
          reject(new ImageAttachmentError('图片响应状态、格式或大小无效。'));
          return;
        }
        void readBounded(response).then(resolveResponse, reject);
      },
    );
    request.on('error', reject);
    request.end();
  });
}

const reserved = new BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  reserved.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  reserved.addSubnet(prefix, bits, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function isPublicAddress(address: string, family: number): boolean {
  if (family === 4) return !reserved.check(address, 'ipv4');
  return (
    family === 6 &&
    globalV6.check(address, 'ipv6') &&
    !reserved.check(address, 'ipv6')
  );
}

async function readBounded(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > MAX_IMAGE_BYTES) {
      throw new ImageAttachmentError('图片超过 4 MB。');
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, length);
}

function imageDimensions(
  bytes: Buffer,
  mimeType: ImageMimeType,
): [number, number] | undefined {
  if (mimeType === 'image/png') {
    return bytes.length >= 33 &&
      bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.readUInt32BE(8) === 13 &&
      bytes.toString('ascii', 12, 16) === 'IHDR'
      ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
      : undefined;
  }
  if (mimeType === 'image/jpeg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
      return undefined;
    let position = 2;
    while (position + 4 <= bytes.length && bytes[position] === 0xff) {
      while (bytes[position] === 0xff) position += 1;
      if (position + 3 > bytes.length) return undefined;
      const marker = bytes[position] ?? 0;
      const length = bytes.readUInt16BE(position + 1);
      if (
        length < 2 ||
        position + length >= bytes.length ||
        marker === 0xda ||
        marker === 0xd9
      )
        return undefined;
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker) &&
        length >= 8
      ) {
        return [
          bytes.readUInt16BE(position + 6),
          bytes.readUInt16BE(position + 4),
        ];
      }
      position += 1 + length;
    }
    return undefined;
  }
  if (
    bytes.length < 25 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP'
  )
    return undefined;
  switch (bytes.toString('ascii', 12, 16)) {
    case 'VP8X':
      return bytes.length >= 30
        ? [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
        : undefined;
    case 'VP8L': {
      if (bytes[20] !== 0x2f) return undefined;
      const dimensions = bytes.readUInt32LE(21);
      return [1 + (dimensions & 0x3fff), 1 + ((dimensions >>> 14) & 0x3fff)];
    }
    case 'VP8 ':
      return bytes.length >= 30 &&
        bytes.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))
        ? [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
        : undefined;
    default:
      return undefined;
  }
}
