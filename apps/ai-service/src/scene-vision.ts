import { createHash } from 'node:crypto';

import type {
  DeterministicMockRule,
  ImageAttachmentLoader,
  ModelGateway,
  ToolExecutionContext,
} from '@dianping/ai-core';
import type { ImageAttachment } from '@dianping/contracts';
import type { z } from 'zod';

export const REVIEW_VISION_PROMPT = 'Dianping image observation extraction.';
export const MENU_VISION_PROMPT = 'Dianping menu image transcription.';

export interface SceneVision {
  read<T>(
    context: ToolExecutionContext,
    attachments: readonly ImageAttachment[],
    systemPrompt: string,
    output: z.ZodType<T>,
  ): Promise<T | undefined>;
}

export function createSceneVision(
  loader: ImageAttachmentLoader,
  gateway: ModelGateway,
  selfCheck: boolean,
): SceneVision {
  return {
    async read(context, attachments, systemPrompt, output) {
      const images = await loader.load(attachments, context.signal);
      try {
        const result = await gateway.run({
          runId: context.runId,
          userId: context.userId,
          sceneId: context.sceneId,
          strategy: 'grounded_agent_loop',
          modelTier: 'balanced',
          input:
            'Extract only what these images show. Use null or empty arrays for missing evidence.',
          images,
          systemPrompt,
          maxTurns: 1,
          maxToolCalls: 0,
          maxTokens: 2_048,
          usageScope: 'vision',
          estimatedCostUsd: selfCheck ? 0 : 0.02,
          signal: context.signal,
        });
        const raw: unknown = JSON.parse(
          result.text
            .trim()
            .replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''),
        );
        const parsed = output.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
      } catch (error) {
        if (context.signal?.aborted) throw error;
        return undefined;
      }
    },
  };
}

/** Self-check only transcribes the exact fixture bytes verified by the upload driver. */
export function createDeterministicVisionRule(): DeterministicMockRule {
  return {
    when: (request) =>
      request.systemPrompt?.startsWith(MENU_VISION_PROMPT) === true ||
      request.systemPrompt?.startsWith(REVIEW_VISION_PROMPT) === true,
    respond: (request) => {
      const hashes = request.messages.flatMap((message) =>
        message.role === 'user'
          ? (message.images ?? []).map((image) =>
              createHash('sha256')
                .update(Buffer.from(image.data, 'base64'))
                .digest('hex'),
            )
          : [],
      );
      if (request.systemPrompt?.startsWith(MENU_VISION_PROMPT)) {
        const items = hashes.includes(
          '9c2e207d53bfb067c3976f014c958858a01ca45d7b9eb7479433bbb7a3f23088',
        )
          ? [
              {
                name: '菌菇豆腐',
                priceCents: 6000,
                printedIngredients: ['豆腐', '香菇'],
              },
              {
                name: '海鲜虾盘',
                priceCents: 4500,
                printedIngredients: ['虾', '鱿鱼'],
              },
              {
                name: '辣椒鸡丁',
                priceCents: 5200,
                printedIngredients: ['辣椒', '鸡肉'],
              },
              { name: '当日小菜', priceCents: 2000, printedIngredients: null },
            ]
          : [];
        return { text: JSON.stringify({ items }) };
      }
      const observations = hashes.includes(
        'df4766c5faff5292cfb0ff53d6c728275e8b628602bc44b90bb91436a84ce6dc',
      )
        ? [
            {
              kind: 'dish',
              description: '白盘里摆着几块金黄色方形食物和绿色点缀',
            },
            { kind: 'plating', description: '白色圆盘放在棕色桌面上' },
          ]
        : [];
      return { text: JSON.stringify({ observations }) };
    },
  };
}
