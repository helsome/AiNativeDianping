import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ImageAttachmentLoader,
  MAX_IMAGE_BYTES,
} from '../../src/gateway/image-attachments.js';

const network = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: network.lookup }));
vi.mock('node:https', () => ({ request: network.request }));

const png = fileURLToPath(
  new URL(
    '../../../../docs/verification/issue-25/menu-fixture.png',
    import.meta.url,
  ),
);
const pngAttachment = { url: '/blogs/1/menu.png', mimeType: 'image/png' };

describe('image attachment boundary', () => {
  let directory: string;
  let loader: ImageAttachmentLoader;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'dianping-vision-'));
    await mkdir(join(directory, 'blogs/1'), { recursive: true });
    loader = new ImageAttachmentLoader({
      uploadDirectory: directory,
      remoteHosts: ['images.example.org'],
    });
    network.lookup.mockReset();
    network.request.mockReset();
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('rejects private literals, traversal, unlisted hosts and invalid attachment envelopes before network dispatch', async () => {
    for (const url of [
      'http://127.0.0.1:8081/internal',
      'http://169.254.169.254/',
      'https://[::ffff:127.0.0.1]/x',
      'https://images.example.org@unknown.example.org/a.png',
      '/blogs/1/../menu.png',
      '/blogs/1/%2e%2e/menu.png',
    ]) {
      await expect(
        loader.load([{ ...pngAttachment, url }]),
      ).rejects.toMatchObject({
        status: 400,
        code: 'image_attachment_invalid',
      });
    }
    await expect(
      loader.load(Array(5).fill(pngAttachment)),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      loader.load([{ ...pngAttachment, mimeType: 'image/svg+xml' }]),
    ).rejects.toMatchObject({ status: 400 });
    expect(network.lookup).not.toHaveBeenCalled();
    expect(network.request).not.toHaveBeenCalled();
  });

  it('rejects an allowlisted DNS host if any resolution is private or IPv4 mapped', async () => {
    const attachment = {
      url: 'https://images.example.org/menu.png',
      mimeType: 'image/png',
    };
    for (const address of [
      { family: 4, address: '10.33.2.5' },
      { family: 4, address: '169.254.169.254' },
      { family: 6, address: '::ffff:127.0.0.1' },
    ]) {
      network.lookup.mockResolvedValue([
        { family: 4, address: '8.8.8.8' },
        address,
      ]);
      await expect(loader.load([attachment])).rejects.toMatchObject({
        status: 400,
      });
    }
    expect(network.request).not.toHaveBeenCalled();
  });

  it('reads actual uploaded bytes and rejects false content claims, oversized payloads and symlink escapes', async () => {
    const original = await readFile(png);
    await writeFile(join(directory, 'blogs/1/menu.png'), original);
    expect(await loader.load([pngAttachment])).toEqual([
      {
        type: 'image',
        mimeType: 'image/png',
        data: original.toString('base64'),
      },
    ]);
    await expect(
      loader.load([{ ...pngAttachment, mimeType: 'image/jpeg' }]),
    ).rejects.toMatchObject({ status: 400 });
    const oversized = Buffer.from(original);
    oversized.writeUInt32BE(4097, 16);
    await writeFile(join(directory, 'blogs/1/large.png'), oversized);
    await expect(
      loader.load([{ ...pngAttachment, url: '/blogs/1/large.png' }]),
    ).rejects.toMatchObject({ status: 400 });
    await writeFile(
      join(directory, 'blogs/1/heavy.png'),
      Buffer.alloc(MAX_IMAGE_BYTES + 1),
    );
    await expect(
      loader.load([{ ...pngAttachment, url: '/blogs/1/heavy.png' }]),
    ).rejects.toMatchObject({ status: 400 });
    await symlink(png, join(directory, 'blogs/1/escape.png'));
    await expect(
      loader.load([{ ...pngAttachment, url: '/blogs/1/escape.png' }]),
    ).rejects.toMatchObject({ status: 400 });
  });
});
