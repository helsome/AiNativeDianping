import { ZERO_USAGE, cloneUsage } from './usage-ledger.js';
import type {
  ChatMessage,
  ChatProvider,
  ChatRequest,
  ChatResponse,
  ChatStopReason,
  ChatToolCall,
  TokenUsage,
} from './types.js';

export interface DeterministicMockStep {
  text?: string | undefined;
  toolCalls?: readonly ChatToolCall[] | undefined;
  usage?: Partial<TokenUsage> | undefined;
  stopReason?: ChatStopReason | undefined;
  error?: string | undefined;
}

export interface DeterministicMockRule {
  when: RegExp | string | ((request: ChatRequest) => boolean);
  respond:
    DeterministicMockStep | ((request: ChatRequest) => DeterministicMockStep);
}

export interface DeterministicMockProviderOptions {
  id?: string | undefined;
  responses?: readonly DeterministicMockStep[] | undefined;
  rules?: readonly DeterministicMockRule[] | undefined;
  defaultText?: string | undefined;
  estimateUsage?:
    ((request: ChatRequest, text: string) => TokenUsage) | undefined;
}

export class MockProviderError extends Error {
  readonly code = 'mock_provider_error';

  constructor(message: string) {
    super(message);
    this.name = 'MockProviderError';
  }
}

export class DeterministicMockProvider implements ChatProvider {
  readonly id: string;
  private readonly queue: DeterministicMockStep[];
  private readonly rules: readonly DeterministicMockRule[];
  private readonly defaultText: string | undefined;
  private readonly estimateUsage: (
    request: ChatRequest,
    text: string,
  ) => TokenUsage;
  private calls = 0;

  constructor(options: DeterministicMockProviderOptions = {}) {
    this.id = options.id ?? 'deterministic';
    this.queue = [...(options.responses ?? [])];
    this.rules = options.rules ?? [];
    this.defaultText = options.defaultText;
    this.estimateUsage = options.estimateUsage ?? estimateFromCharacters;
  }

  get callCount(): number {
    return this.calls;
  }

  setResponses(responses: readonly DeterministicMockStep[]): void {
    this.queue.length = 0;
    this.queue.push(...responses);
  }

  enqueue(step: DeterministicMockStep): void {
    this.queue.push(step);
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const callIndex = this.calls;
    this.calls += 1;

    const step =
      this.queue.shift() ??
      this.matchRule(request) ??
      this.defaultStep(request);
    if (step.error !== undefined) {
      throw new MockProviderError(step.error);
    }

    const text = step.text ?? '';
    const toolCalls = (step.toolCalls ?? []).map((call, index) => ({
      id: call.id === '' ? `mock-${callIndex}-${index}` : call.id,
      name: call.name,
      arguments: { ...call.arguments },
    }));
    const usage =
      step.usage === undefined
        ? this.estimateUsage(request, text)
        : mergeUsage(ZERO_USAGE, step.usage);
    const stopReason =
      step.stopReason ?? (toolCalls.length > 0 ? 'tool_use' : 'stop');

    return {
      text,
      toolCalls,
      usage,
      provider: this.id,
      model: request.model,
      stopReason,
    };
  }

  private matchRule(request: ChatRequest): DeterministicMockStep | undefined {
    const lastUser = lastUserContent(request);
    for (const rule of this.rules) {
      if (!matches(rule.when, request, lastUser)) continue;
      return typeof rule.respond === 'function'
        ? rule.respond(request)
        : rule.respond;
    }
    return undefined;
  }

  private defaultStep(request: ChatRequest): DeterministicMockStep {
    if (this.defaultText !== undefined) {
      return { text: this.defaultText };
    }
    const lastUser = lastUserContent(request);
    return {
      text:
        lastUser === undefined
          ? 'Deterministic response.'
          : `Deterministic response to: ${lastUser}`,
    };
  }
}

function matches(
  when: DeterministicMockRule['when'],
  request: ChatRequest,
  lastUser: string | undefined,
): boolean {
  if (typeof when === 'function') return when(request);
  if (typeof when === 'string') return (lastUser ?? '').includes(when);
  return when.test(lastUser ?? '');
}

function lastUserContent(request: ChatRequest): string | undefined {
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    const message: ChatMessage | undefined = request.messages[index];
    if (message?.role === 'user') return message.content;
  }
  return undefined;
}

function estimateFromCharacters(
  request: ChatRequest,
  text: string,
): TokenUsage {
  const input = lastUserContent(request) ?? '';
  const imageCount = request.messages.reduce(
    (count, message) =>
      count + (message.role === 'user' ? (message.images?.length ?? 0) : 0),
    0,
  );
  return {
    inputTokens: Math.ceil(input.length / 4) + imageCount * 85,
    outputTokens: Math.ceil(text.length / 4),
    cacheReadTokens: 0,
    costUsd: 0,
  };
}

function mergeUsage(
  base: TokenUsage,
  partial: Partial<TokenUsage>,
): TokenUsage {
  const merged = cloneUsage(base);
  if (partial.inputTokens !== undefined)
    merged.inputTokens = partial.inputTokens;
  if (partial.outputTokens !== undefined)
    merged.outputTokens = partial.outputTokens;
  if (partial.cacheReadTokens !== undefined)
    merged.cacheReadTokens = partial.cacheReadTokens;
  if (partial.costUsd !== undefined) merged.costUsd = partial.costUsd;
  return merged;
}
