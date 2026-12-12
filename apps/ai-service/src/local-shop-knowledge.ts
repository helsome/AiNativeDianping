import type {
  JavaBridgeClient,
  WeKnoraAdapter,
  WikiSource,
} from '@dianping/ai-core';
import {
  blogSchema,
  blogCommentListResponseSchema,
  javaResultSchema,
} from '@dianping/contracts';
import { z } from 'zod';

import {
  renderBlogSource,
  renderCommentSource,
  sourcesOfDocument,
  type WikiRevisionReader,
} from './scenes/ugc-async-governance/wiki.js';

const hotBlogs = javaResultSchema(z.array(blogSchema));
type Blog = z.output<typeof blogSchema>;

// Existing public rows predate the event consumer. Never replay their domain
// events, run moderation, or publish anything on behalf of an author.
export async function bootstrapLocalShopKnowledge(options: {
  bridge: JavaBridgeClient;
  adapter: WeKnoraAdapter;
  reader: WikiRevisionReader;
  clock: () => Date;
}) {
  const { bridge, adapter, reader, clock } = options;
  const signal = AbortSignal.timeout(10_000);
  const shops = new Map<string, Map<string, Blog>>();
  let indexed = 0;
  let failedReads = 0;
  for (let current = 1; current <= 3 && !signal.aborted; current++) {
    try {
      const response = await bridge.request({
        method: 'GET',
        path: '/blog/hot',
        query: { current },
        signal,
      });
      const { success, data } = hotBlogs.parse(response.body);
      if (!success || !data) throw new Error('Missing public blogs');
      for (const blog of data) {
        const group = shops.get(blog.shopId) ?? new Map<string, Blog>();
        group.set(blog.id, blog);
        shops.set(blog.shopId, group);
      }
      if (data.length < 10) break;
    } catch {
      failedReads++;
      break;
    }
  }
  for (const [shopId, blogs] of shops) {
    const previous = await reader.getActive(shopId);
    if (previous?.invalidatedAt || previous?.sourceBlogIds.length) continue;
    const capturedAt = clock().toISOString();
    const sources = new Map<string, WikiSource>();
    for (const blog of blogs.values()) {
      sources.set(
        'blog:' + blog.id,
        renderBlogSource({ ...blog, blogId: blog.id }, capturedAt),
      );
      if (signal.aborted) continue;
      try {
        const response = await bridge.request({
          method: 'GET',
          path: '/blog-comments/of/blog/' + blog.id,
          query: { current: 1, size: 10 },
          signal,
        });
        const { success, data } = blogCommentListResponseSchema.parse(
          response.body,
        );
        if (!success || !data) throw new Error('Missing public comments');
        for (const comment of data) {
          if (comment.blogId !== blog.id || (comment.status ?? 0) !== 0)
            continue;
          sources.set(
            'comment:' + comment.id,
            renderCommentSource(
              { ...comment, commentId: comment.id, status: 0 },
              capturedAt,
            ),
          );
        }
      } catch {
        failedReads++;
      }
    }
    const outcome = await adapter.mutateShopWiki(shopId, (active) => {
      // Recheck the head after HTTP reads and on each CAS conflict. The event
      // consumer owns any newer source, invalidation or deletion.
      if (
        active?.invalidatedAt ||
        active?.sourceBlogIds.length ||
        active?.docVersionHash !== previous?.docVersionHash
      )
        return undefined;
      const existing = sourcesOfDocument(active);
      const ids = new Set(
        existing.map((source) => source.sourceType + ':' + source.sourceId),
      );
      return [
        ...existing,
        ...Array.from(sources)
          .filter(([key]) => !ids.has(key))
          .map(([, source]) => source),
      ];
    });
    if (outcome.document) indexed++;
  }
  return { shops: shops.size, indexed, failedReads, timedOut: signal.aborted };
}
