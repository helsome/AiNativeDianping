import {
  createModels,
  fauxProvider,
  type Api,
  type AssistantMessage,
  type Context as PiContext,
  type Message as PiMessage,
  type Model as PiModel,
  type Models as PiModels,
  type StreamOptions,
  type Tool as PiTool,
  type ToolCall as PiToolCall,
  type Usage as PiUsage,
} from '@earendil-works/pi-ai';

import type {
  ChatMessage,
  ChatProvider,
  ChatRequest,
  ChatResponse,
  ChatStopReason,
  ChatToolCall,
  ChatToolSpec,
  TokenUsage,
} from './types.js';

const ZERO_PI_USAGE: PiUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export type PiProviderName = 'openai' | 'anthropic' | 'deepseek' | 'openrouter';

export interface CreatePiAiProviderOptions {
  provider: PiProviderName;
  modelId: string;
}

export interface FauxPiAiProviderOptions {
  responses: readonly AssistantMessage[];
  provider?: string | undefined;
  model?: string | undefined;
}

export class PiAiProviderConfigurationError extends Error {
  readonly code = 'pi_ai_provider_configuration';

  constructor(message: string) {
    super(message);
    this.name = 'PiAiProviderConfigurationError';
  }
}

export class PiAiChatProvider implements ChatProvider {
  readonly id: string;
  readonly modelId: string;
  private readonly models: PiModels;
  private readonly model: PiModel<Api>;

  constructor(models: PiModels, model: PiModel<Api>) {
    this.models = models;
    this.model = model;
    this.id = `pi-ai:${model.provider}`;
    this.modelId = model.id;
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const context: PiContext = {
      messages: toPiMessages(request.messages, this.model),
      ...(request.systemPrompt !== undefined
        ? { systemPrompt: request.systemPrompt }
        : {}),
      ...(request.tools !== undefined
        ? { tools: request.tools.map(toPiTool) }
        : {}),
    };
    const options: StreamOptions = {
      ...(request.maxTokens !== undefined
        ? { maxTokens: request.maxTokens }
        : {}),
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    };
    const message = await this.models.complete(this.model, context, options);
    return toChatResponse(message);
  }
}

export async function createPiAiProvider(
  options: CreatePiAiProviderOptions,
): Promise<PiAiChatProvider> {
  const models = createModels();
  const provider = await loadPiProvider(options.provider);
  models.setProvider(provider);
  const model = models.getModel(provider.id, options.modelId);
  if (model === undefined) {
    throw new PiAiProviderConfigurationError(
      `pi-ai provider ${provider.id} has no model ${options.modelId}`,
    );
  }
  return new PiAiChatProvider(models, model);
}

export function createFauxPiAiProvider(
  options: FauxPiAiProviderOptions,
): PiAiChatProvider {
  const faux = fauxProvider({
    ...(options.provider !== undefined ? { provider: options.provider } : {}),
    ...(options.model !== undefined ? { models: [{ id: options.model }] } : {}),
  });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([...options.responses]);
  return new PiAiChatProvider(models, faux.getModel());
}

async function loadPiProvider(name: PiProviderName) {
  switch (name) {
    case 'openai':
      return (
        await import('@earendil-works/pi-ai/providers/openai')
      ).openaiProvider();
    case 'anthropic':
      return (
        await import('@earendil-works/pi-ai/providers/anthropic')
      ).anthropicProvider();
    case 'deepseek':
      return (
        await import('@earendil-works/pi-ai/providers/deepseek')
      ).deepseekProvider();
    case 'openrouter':
      return (
        await import('@earendil-works/pi-ai/providers/openrouter')
      ).openrouterProvider();
  }
}

function toPiMessages(
  messages: readonly ChatMessage[],
  model: PiModel<Api>,
): PiMessage[] {
  return messages.map((message) => {
    switch (message.role) {
      case 'system':
        return {
          role: 'system',
          content: message.content,
          timestamp: Date.now(),
        };
      case 'user':
        if (message.images?.length && !model.input.includes('image')) {
          throw new PiAiProviderConfigurationError(
            'Configured model does not support images',
          );
        }
        return {
          role: 'user',
          content: message.images?.length
            ? [{ type: 'text', text: message.content }, ...message.images]
            : message.content,
          timestamp: Date.now(),
        };
      case 'assistant': {
        const content: (PiToolCall | { type: 'text'; text: string })[] = [];
        if (message.content !== '')
          content.push({ type: 'text', text: message.content });
        for (const call of message.toolCalls ?? []) {
          content.push({
            type: 'toolCall',
            id: call.id,
            name: call.name,
            arguments: call.arguments as PiToolCall['arguments'],
          });
        }
        return {
          role: 'assistant',
          content,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: ZERO_PI_USAGE,
          stopReason: (message.toolCalls?.length ?? 0) > 0 ? 'toolUse' : 'stop',
          timestamp: Date.now(),
        };
      }
      case 'tool':
        return {
          role: 'toolResult',
          toolCallId: message.toolCallId,
          toolName: message.name,
          content: [{ type: 'text', text: message.content }],
          isError: message.isError ?? false,
          timestamp: Date.now(),
        };
    }
  });
}

function toPiTool(tool: ChatToolSpec): PiTool {
  return {
    name: tool.name,
    description: tool.description ?? '',
    parameters: tool.parameters,
  };
}

function toChatResponse(message: AssistantMessage): ChatResponse {
  let text = '';
  const toolCalls: ChatToolCall[] = [];
  for (const block of message.content) {
    if (block.type === 'text') {
      text += block.text;
    } else if (block.type === 'toolCall') {
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments: block.arguments as Record<string, unknown>,
      });
    }
  }
  const usage: TokenUsage = {
    inputTokens: message.usage.input,
    outputTokens: message.usage.output,
    cacheReadTokens: message.usage.cacheRead,
    costUsd: message.usage.cost.total,
  };
  return {
    text,
    toolCalls,
    usage,
    provider: message.provider,
    model: message.model,
    stopReason: mapStopReason(message.stopReason),
  };
}

function mapStopReason(reason: AssistantMessage['stopReason']): ChatStopReason {
  switch (reason) {
    case 'toolUse':
      return 'tool_use';
    case 'length':
      return 'length';
    case 'error':
    case 'aborted':
      return 'error';
    default:
      return 'stop';
  }
}
