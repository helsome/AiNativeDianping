import { afterEach, describe, expect, it, vi } from 'vitest';
import { followRun, parseAiEvent, parseSse } from './sse';

const runId = 'c90e1f88-b539-4c32-9fa0-05e85ead9852';
const eventId = '16f02637-dfd1-4a54-beb8-6c085f5473cc';
const lastId = 'd49c64af-dbf9-4225-808d-e23e02e67a42';
const event = {
  eventId,
  runId,
  sequence: 1,
  occurredAt: '2026-11-24T12:00:00.000Z',
  eventType: 'route_decided',
  payload: {
    sceneId: 'lbs.quick_find',
    strategy: 'fast_tool_route',
    reason: '确定性查店',
    degraded: false,
  },
};
const wire = (body: unknown, id = eventId, type = 'route_decided') =>
  `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(body)}\n\n`;
function stream(chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  });
}
async function collect(text: string, chunkSize = 1) {
  const bytes = new TextEncoder().encode(text);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize)
    chunks.push(bytes.slice(i, i + chunkSize));
  return readAll(parseSse(stream(chunks)));
}
async function readAll<T>(input: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of input) items.push(item);
  return items;
}
function response(text: string) {
  return new Response(text, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SSE parser', () => {
  it('parses fragmented UTF-8, split CRLF boundaries, comments and multiline data', async () => {
    const frames = await collect(
      ': heartbeat\r\nid: one\r\nevent: sample\r\ndata: 中文\r\ndata: 第二行\r\n\r\n',
      1,
    );
    expect(frames).toEqual([
      { id: 'one', event: 'sample', data: '中文\n第二行' },
    ]);
  });
  it('supports LF and CR line delimiters without dispatching incomplete frames', async () => {
    expect(
      await collect('data: first\r\rdata: second\n\ndata: partial'),
    ).toEqual([
      { event: 'message', data: 'first' },
      { event: 'message', data: 'second' },
    ]);
  });
  it('ignores empty/comment frames and accepts an empty data field', async () => {
    expect(await collect(':comment\n\ndata:\n\n')).toEqual([
      { event: 'message', data: '' },
    ]);
  });
  it('validates the existing contract and rejects inconsistent run / event identity', () => {
    const frame = {
      id: eventId,
      event: 'route_decided',
      data: JSON.stringify(event),
    };
    expect(parseAiEvent(frame, runId)).toEqual(event);
    expect(() => parseAiEvent(frame, lastId)).toThrow('不匹配');
    expect(() => parseAiEvent({ ...frame, id: lastId }, runId)).toThrow(
      '不匹配',
    );
    expect(() =>
      parseAiEvent({ ...frame, event: 'run_finished' }, runId),
    ).toThrow('不匹配');
  });
  it('does not treat stream.error or malformed JSON as successful output', () => {
    expect(() =>
      parseAiEvent({ event: 'stream.error', data: '{}' }, runId),
    ).toThrow('中断');
    expect(() =>
      parseAiEvent({ event: 'route_decided', data: '{' }, runId),
    ).toThrow();
  });
  it('bounds untrusted event frames and cancels the reader on termination', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`data: ${'x'.repeat(2_000_001)}`),
        );
      },
      cancel,
    });
    await expect(readAll(parseSse(body))).rejects.toThrow('大小限制');
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('run event subscription', () => {
  it('reconnects with Last-Event-ID and suppresses replay duplicates', async () => {
    vi.useFakeTimers();
    const finished = {
      ...event,
      eventId: lastId,
      sequence: 2,
      eventType: 'run_finished',
      payload: { status: 'completed' },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(wire(event)))
      .mockResolvedValueOnce(
        response(wire(event) + wire(finished, lastId, 'run_finished')),
      );
    vi.stubGlobal('fetch', fetcher);
    const received = vi.fn();
    const progress = vi.fn();
    const work = followRun(
      runId,
      new AbortController().signal,
      received,
      progress,
    );
    await vi.runAllTimersAsync();
    await work;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({
      'Last-Event-ID': eventId,
    });
    expect(received.mock.calls.map(([value]) => value.eventId)).toEqual([
      eventId,
      lastId,
    ]);
    expect(progress).toHaveBeenLastCalledWith('已同步到结束或等待人工处理状态');
  });
  it('does not retry forbidden user scope responses', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: { message: 'Forbidden' } }, { status: 403 }),
      );
    vi.stubGlobal('fetch', fetcher);
    await expect(
      followRun(runId, new AbortController().signal, vi.fn(), vi.fn()),
    ).rejects.toThrow('Forbidden');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('stops retrying after three reconnect attempts', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Network unavailable'));
    vi.stubGlobal('fetch', fetcher);
    const work = expect(
      followRun(runId, new AbortController().signal, vi.fn(), vi.fn()),
    ).rejects.toThrow('Network unavailable');
    await vi.runAllTimersAsync();
    await work;
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('cancels pending reconnect work on abort', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(''));
    vi.stubGlobal('fetch', fetcher);
    const work = followRun(runId, abort.signal, vi.fn(), () => {
      if (fetcher.mock.calls.length) queueMicrotask(() => abort.abort());
    });
    await work;
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('drains full historical replay past awaiting_confirmation through run_finished', async () => {
    const id2 = '11111111-1111-4111-8111-111111111112';
    const id3 = '11111111-1111-4111-8111-111111111113';
    const id4 = '11111111-1111-4111-8111-111111111114';
    const paused = {
      ...event,
      eventId: id2,
      sequence: 2,
      eventType: 'run.status',
      payload: { status: 'awaiting_confirmation' },
    };
    const completed = {
      ...event,
      eventId: id3,
      sequence: 3,
      eventType: 'run.completed',
      payload: { output: { ok: true } },
    };
    const finished = {
      ...event,
      eventId: id4,
      sequence: 4,
      eventType: 'run_finished',
      payload: { status: 'completed' },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(
          wire(event) +
            wire(paused, id2, 'run.status') +
            wire(completed, id3, 'run.completed') +
            wire(finished, id4, 'run_finished'),
        ),
      );
    vi.stubGlobal('fetch', fetcher);
    const received: string[] = [];
    await followRun(
      runId,
      new AbortController().signal,
      (e) => received.push(e.eventType),
      vi.fn(),
    );
    expect(received).toEqual([
      'route_decided',
      'run.status',
      'run.completed',
      'run_finished',
    ]);
  });
});
