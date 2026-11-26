import type {
  ChatMessage,
  ChatRequest,
  DeterministicMockRule,
  DeterministicMockStep,
} from '@dianping/ai-core';

import {
  DINING_SMART_PLAN_PROMPT_MARKER,
  DINING_SMART_PLAN_TOOL_NAMES,
} from './schema.js';

const CALL_IDS = {
  constraints: '00000000-0000-4000-8000-000000000101',
  stageMemory: '00000000-0000-4000-8000-000000000102',
  search: '00000000-0000-4000-8000-000000000103',
  vouchers: '00000000-0000-4000-8000-000000000104',
  evidence: '00000000-0000-4000-8000-000000000105',
  compose: '00000000-0000-4000-8000-000000000106',
  submit: '00000000-0000-4000-8000-000000000107',
} as const;

const SCRIPT_USAGE = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
  costUsd: 0,
} as const;

export interface DiningSmartPlanDeterministicOptions {
  readonly maxRecommendations?: 1 | 2 | 3;
  readonly searchSize?: number;
  readonly stageMemory?: boolean;
}

/**
 * Deterministic provider rule for the real Pi ReAct loop in self-check mode.
 *
 * It drives the identical multi-turn sequence a live model must follow:
 * constraints -> optional pending memory -> Java search -> voucher reads ->
 * versioned evidence reads -> deterministic compose -> submit_structured_result.
 * Every argument after the first turn is derived from prior real tool output,
 * so the script cannot bypass the typed boundary or fabricate a card.
 */
export function createDiningSmartPlanDeterministicRule(
  options: DiningSmartPlanDeterministicOptions = {},
): DeterministicMockRule {
  return {
    when: (request) =>
      request.systemPrompt?.includes(DINING_SMART_PLAN_PROMPT_MARKER) === true,
    respond: (request) => nextDiningPlanStep(request, options),
  };
}

function nextDiningPlanStep(
  request: ChatRequest,
  options: DiningSmartPlanDeterministicOptions,
): DeterministicMockStep {
  const failed = lastFailedToolResult(request.messages);
  if (failed !== undefined) {
    return {
      text: `Dining plan stopped because tool ${failed.name} failed: ${failed.content}`,
    };
  }

  const constraints = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.constraints,
  );
  if (constraints === undefined) {
    const rawInput = lastUserContent(request.messages);
    if (rawInput === undefined) {
      return { text: 'Dining plan requires a user message.' };
    }
    return toolStep(
      DINING_SMART_PLAN_TOOL_NAMES.constraints,
      CALL_IDS.constraints,
      {
        rawInput,
      },
    );
  }

  const search = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.search,
  );
  const stage = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.stageMemory,
  );
  const explicitStatements = readExplicitStatementCount(constraints.content);
  if (
    options.stageMemory !== false &&
    explicitStatements > 0 &&
    stage === undefined &&
    search === undefined
  ) {
    return toolStep(
      DINING_SMART_PLAN_TOOL_NAMES.stageMemory,
      CALL_IDS.stageMemory,
      { confirmUserStatement: true },
    );
  }

  if (search === undefined) {
    return toolStep(DINING_SMART_PLAN_TOOL_NAMES.search, CALL_IDS.search, {
      ...(options.searchSize === undefined ? {} : { size: options.searchSize }),
    });
  }

  const vouchers = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.vouchers,
  );
  if (vouchers === undefined) {
    return toolStep(
      DINING_SMART_PLAN_TOOL_NAMES.vouchers,
      CALL_IDS.vouchers,
      {},
    );
  }

  const evidence = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.evidence,
  );
  if (evidence === undefined) {
    return toolStep(
      DINING_SMART_PLAN_TOOL_NAMES.evidence,
      CALL_IDS.evidence,
      {},
    );
  }

  const compose = toolResult(
    request.messages,
    DINING_SMART_PLAN_TOOL_NAMES.compose,
  );
  if (compose === undefined) {
    return toolStep(DINING_SMART_PLAN_TOOL_NAMES.compose, CALL_IDS.compose, {
      maxRecommendations: options.maxRecommendations ?? 3,
    });
  }

  const submit = toolResult(request.messages, 'submit_structured_result');
  if (submit === undefined) {
    const card = parseJsonObject(compose.content);
    if (card === null) {
      return {
        text: 'Dining plan compose returned a non-object card; refusing to submit fabricated output.',
      };
    }
    return toolStep('submit_structured_result', CALL_IDS.submit, card);
  }

  return {
    text: 'Dining plan already submitted its structured card.',
  };
}

function toolStep(
  name: string,
  id: string,
  arguments_: Record<string, unknown>,
): DeterministicMockStep {
  return {
    toolCalls: [{ id, name, arguments: arguments_ }],
    usage: SCRIPT_USAGE,
    stopReason: 'tool_use',
  };
}

function toolResult(
  messages: readonly ChatMessage[],
  name: string,
): Extract<ChatMessage, { role: 'tool' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'tool' && message.name === name) return message;
  }
  return undefined;
}

function lastFailedToolResult(
  messages: readonly ChatMessage[],
): Extract<ChatMessage, { role: 'tool' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'tool' && message.isError === true) return message;
  }
  return undefined;
}

function lastUserContent(messages: readonly ChatMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message.content;
  }
  return undefined;
}

function readExplicitStatementCount(content: string): number {
  const parsed = parseJsonObject(content);
  if (parsed === null) return 0;
  const statements = parsed['explicitSelfStatements'];
  return Array.isArray(statements) ? statements.length : 0;
}

function parseJsonObject(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
