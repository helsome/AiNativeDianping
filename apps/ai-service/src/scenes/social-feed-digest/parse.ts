import {
  feedDigestMetadataSchema,
  type FeedDigestToolInput,
} from './schema.js';

export const FEED_DIGEST_INVALID_CODE = 'social_feed_digest_input_invalid';

export class FeedDigestInputError extends Error {
  readonly status = 400;

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FeedDigestInputError';
  }
}

export function parseFeedDigestInput(
  _input: string,
  rawMetadata: unknown,
): FeedDigestToolInput {
  const parsed = feedDigestMetadataSchema.safeParse(rawMetadata ?? {});
  if (!parsed.success) {
    throw new FeedDigestInputError(
      FEED_DIGEST_INVALID_CODE,
      `metadata 无效：${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  const metadata = parsed.data;
  return {
    minTime: metadata.cursor?.minTime ?? null,
    offset: metadata.cursor?.offset ?? 0,
    authorId: metadata.authorId ?? null,
  };
}
