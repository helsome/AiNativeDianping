import { aiStreamEventSchema, type AiStreamEvent } from '@dianping/contracts';
import { API_ROOT, checkedResponse } from './api';

export interface SseFrame {
  id?: string;
  event: string;
  data: string;
}

export async function* parseSse(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<SseFrame> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let frame: SseFrame = { event: 'message', data: '' };
  let lines: string[] = [];
  let frameSize = 0;
  const consume = (line: string): SseFrame | undefined => {
    if (line === '') {
      const result = lines.length
        ? { ...frame, data: lines.join('\n') }
        : undefined;
      frame = { event: 'message', data: '' };
      lines = [];
      frameSize = 0;
      return result;
    }
    frameSize += line.length;
    if (frameSize > 2_000_000) throw new Error('单个 SSE 事件超出大小限制。');
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const key = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (key === 'data') lines.push(value);
    else if (key === 'event') frame.event = value;
    else if (key === 'id' && !value.includes('\0')) frame.id = value;
    return;
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      while (true) {
        const match = /[\r\n]/.exec(buffer);
        if (!match) break;
        const position = match.index;
        if (
          !done &&
          buffer[position] === '\r' &&
          position === buffer.length - 1
        )
          break;
        const line = buffer.slice(0, position);
        const width =
          buffer[position] === '\r' && buffer[position + 1] === '\n' ? 2 : 1;
        buffer = buffer.slice(position + width);
        const result = consume(line);
        if (result) yield result;
      }
      if (buffer.length > 2_000_000) throw new Error('SSE 行超出大小限制。');
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function parseAiEvent(frame: SseFrame, runId: string): AiStreamEvent {
  if (frame.event === 'stream.error')
    throw new Error('服务端事件流中断，请重连读取已持久化事件。');
  const event = aiStreamEventSchema.parse(JSON.parse(frame.data));
  if (
    event.runId !== runId ||
    frame.id !== event.eventId ||
    frame.event !== event.eventType
  )
    throw new Error('事件与运行记录或 SSE 信封不匹配。');
  return event;
}

export async function followRun(
  runId: string,
  signal: AbortSignal,
  onEvent: (event: AiStreamEvent) => void,
  onConnection: (message: string) => void,
): Promise<void> {
  let cursor: string | undefined;
  let retries = 0;
  const seen = new Set<string>();
  while (!signal.aborted) {
    try {
      onConnection(cursor ? '正在从最后确认事件重连…' : '正在连接事件流…');
      const response = await checkedResponse(
        await fetch(`${API_ROOT}/runs/${encodeURIComponent(runId)}/events`, {
          cache: 'no-store',
          signal,
          ...(cursor ? { headers: { 'Last-Event-ID': cursor } } : {}),
        }),
      );
      if (
        !response.headers.get('content-type')?.includes('text/event-stream') ||
        !response.body
      )
        throw new Error('服务未返回 SSE 事件流。');
      onConnection('事件流已连接');
      let lastBoundary: 'terminal' | 'paused' | null = null;
      for await (const frame of parseSse(response.body)) {
        const event = parseAiEvent(frame, runId);
        if (!seen.has(event.eventId)) {
          onEvent(event);
          seen.add(event.eventId);
          if (seen.size > 2_000) seen.delete(seen.values().next().value!);
        }
        cursor = event.eventId;
        if (
          event.eventType === 'run_finished' ||
          event.eventType === 'run.completed' ||
          event.eventType === 'run.failed' ||
          (event.eventType === 'run.status' &&
            ['completed', 'failed', 'cancelled'].includes(event.payload.status))
        ) {
          lastBoundary = 'terminal';
          if (event.eventType === 'run_finished') {
            onConnection('已同步到结束或等待人工处理状态');
            return;
          }
        } else if (
          event.eventType === 'proposal_created' ||
          event.eventType === 'proposal.created' ||
          (event.eventType === 'run.status' &&
            ['awaiting_confirmation', 'awaiting_reauthentication'].includes(
              event.payload.status,
            ))
        ) {
          lastBoundary = 'paused';
        } else {
          lastBoundary = null;
        }
      }
      if (lastBoundary !== null) {
        onConnection('已同步到结束或等待人工处理状态');
        return;
      }
      throw new Error('事件流连接已关闭。');
    } catch (error) {
      if (signal.aborted) return;
      retries += 1;
      if (
        retries > 3 ||
        (error instanceof Error &&
          'status' in error &&
          [400, 401, 403, 404].includes(Number(error.status)))
      )
        throw error;
      onConnection(`连接中断，准备第 ${retries} 次重连…`);
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, retries * 1_000);
        signal.addEventListener('abort', finish, { once: true });
      });
    }
  }
}
