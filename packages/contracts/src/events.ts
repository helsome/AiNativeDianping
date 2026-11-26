import { z } from 'zod';

import { instantSchema, javaIdSchema, uuidSchema } from './primitives.js';

const eventEnvelopeShape = {
  schemaVersion: z.literal(1),
  eventId: uuidSchema,
  aggregateId: javaIdSchema,
  occurredAt: instantSchema,
  requestId: uuidSchema.optional(),
};

export const blogCreatedEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('blog.created'),
    aggregateType: z.literal('blog'),
    payload: z
      .object({
        blogId: javaIdSchema,
        userId: javaIdSchema,
        shopId: javaIdSchema,
      })
      .strict(),
  })
  .strict()
  .refine((event) => event.aggregateId === event.payload.blogId, {
    message: 'aggregateId must match payload.blogId',
    path: ['payload', 'blogId'],
  });

export const commentCreatedEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('comment.created'),
    aggregateType: z.literal('blog_comment'),
    payload: z
      .object({
        commentId: javaIdSchema,
        blogId: javaIdSchema,
        userId: javaIdSchema,
      })
      .strict(),
  })
  .strict()
  .refine((event) => event.aggregateId === event.payload.commentId, {
    message: 'aggregateId must match payload.commentId',
    path: ['payload', 'commentId'],
  });

export const voucherChangedEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('voucher.changed'),
    aggregateType: z.literal('voucher'),
    payload: z
      .object({
        voucherId: javaIdSchema,
        shopId: javaIdSchema,
        changeType: z.enum(['created', 'updated', 'seckill_configured']),
      })
      .strict(),
  })
  .strict()
  .refine((event) => event.aggregateId === event.payload.voucherId, {
    message: 'aggregateId must match payload.voucherId',
    path: ['payload', 'voucherId'],
  });

export const shopUpdatedEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('shop.updated'),
    aggregateType: z.literal('shop'),
    payload: z
      .object({
        shopId: javaIdSchema,
      })
      .strict(),
  })
  .strict()
  .refine((event) => event.aggregateId === event.payload.shopId, {
    message: 'aggregateId must match payload.shopId',
    path: ['payload', 'shopId'],
  });

export const kernelSelfCheckEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('kernel.self_check'),
    aggregateType: z.literal('kernel'),
    payload: z.object({ probe: z.literal('ai-service') }).strict(),
  })
  .strict();

export const orderCreatedEventSchema = z
  .object({
    ...eventEnvelopeShape,
    eventType: z.literal('order.created'),
    aggregateType: z.literal('voucher_order'),
    payload: z
      .object({
        orderId: javaIdSchema,
        voucherId: javaIdSchema,
        userId: javaIdSchema,
      })
      .strict(),
  })
  .strict()
  .refine((event) => event.aggregateId === event.payload.orderId, {
    message: 'aggregateId must match payload.orderId',
    path: ['payload', 'orderId'],
  });

export const dianpingDomainEventSchema = z.discriminatedUnion('eventType', [
  blogCreatedEventSchema,
  commentCreatedEventSchema,
  voucherChangedEventSchema,
  shopUpdatedEventSchema,
  kernelSelfCheckEventSchema,
  orderCreatedEventSchema,
]);

export type BlogCreatedEvent = z.output<typeof blogCreatedEventSchema>;
export type CommentCreatedEvent = z.output<typeof commentCreatedEventSchema>;
export type VoucherChangedEvent = z.output<typeof voucherChangedEventSchema>;
export type ShopUpdatedEvent = z.output<typeof shopUpdatedEventSchema>;
export type KernelSelfCheckEvent = z.output<typeof kernelSelfCheckEventSchema>;
export type OrderCreatedEvent = z.output<typeof orderCreatedEventSchema>;
export type DianpingDomainEvent = z.output<typeof dianpingDomainEventSchema>;
