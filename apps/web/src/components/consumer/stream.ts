import { uuidSchema, type AiStreamEvent } from '@dianping/contracts';
import { parseAiEvent, parseSse } from '../../lib/sse';
import { checkedResponse } from '../../lib/api';
export const CONSUMER_API = '/api/consumer';
export const stopsStream = (event: AiStreamEvent) =>
  [
    'run_finished',
    'run.completed',
    'run.failed',
    'proposal_created',
    'proposal.created',
  ].includes(event.eventType) ||
  (event.eventType === 'run.status' &&
    [
      'awaiting_confirmation',
      'awaiting_reauthentication',
    ].includes(event.payload.status));

export async function consumeRun(
  initial: Response,
  signal: AbortSignal,
  onEvent: (event: AiStreamEvent) => void,
  onConnection: (message: string) => void,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const runId = uuidSchema.parse(initial.headers.get('x-run-id'));
  let cursor: string | undefined;
  let sequence = -1;
  let attempts = 0;
  while (!signal.aborted) {
    let invalidEvent = false;
    try {
      const response =
        attempts === 0
          ? initial
          : await fetcher(`${CONSUMER_API}/runs/${runId}/events`, {
              signal,
              cache: 'no-store',
              ...(cursor ? { headers: { 'Last-Event-ID': cursor } } : {}),
            });
      await checkedResponse(response);
      if (
        !response.headers.get('content-type')?.includes('text/event-stream') ||
        !response.body
      )
        throw new Error('服务未返回事件流。');
      onConnection(cursor ? '已从断点恢复' : '正在接收实时步骤');
      for await (const frame of parseSse(response.body)) {
        if (signal.aborted) return runId;
        let event: AiStreamEvent;
        try {
          event = parseAiEvent(frame, runId);
        } catch (error) {
          invalidEvent = frame.event !== 'stream.error';
          throw error;
        }
        if (event.sequence <= sequence) continue;
        onEvent(event);
        cursor = event.eventId;
        sequence = event.sequence;
        if (stopsStream(event)) return runId;
      }
      throw new Error('事件流已关闭');
    } catch (error) {
      if (signal.aborted) return runId;
      if (
        invalidEvent ||
        ++attempts > 3 ||
        (error instanceof Error &&
          'status' in error &&
          [400, 401, 403, 404].includes(Number(error.status)))
      )
        throw error;
      onConnection(`连接中断，正在重连 ${attempts}/3`);
    }
  }
  return runId;
}
