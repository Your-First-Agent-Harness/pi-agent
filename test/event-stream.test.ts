import { describe, expect, it } from "vitest";
import { EventStream } from "../src/ai/event-stream.ts";

interface NumberedEvent {
  seq: number;
  terminal?: boolean;
}

function createStream(): EventStream<NumberedEvent, number> {
  return new EventStream(
    (event) => event.terminal === true,
    (event) => event.seq,
  );
}

describe("EventStream", () => {
  it("buffers pushed events and replays them in order", async () => {
    const stream = createStream();
    stream.push({ seq: 1 });
    stream.push({ seq: 2 });
    stream.push({ seq: 3, terminal: true });

    const collected: number[] = [];
    for await (const event of stream) {
      collected.push(event.seq);
    }
    expect(collected).toEqual([1, 2, 3]);
    expect(await stream.result()).toBe(3);
    expect(stream.isDone).toBe(true);
  });

  it("supports backpressure: consumer waits before producer pushes", async () => {
    const stream = createStream();
    const consumed: number[] = [];

    const consumer = (async () => {
      for await (const event of stream) {
        consumed.push(event.seq);
      }
    })();

    stream.push({ seq: 10 });
    stream.push({ seq: 20, terminal: true });
    await consumer;

    expect(consumed).toEqual([10, 20]);
  });

  it("end() closes iteration and resolves result with an explicit value", async () => {
    const stream = createStream();
    stream.push({ seq: 1 });
    stream.end(99);

    const collected: NumberedEvent[] = [];
    for await (const event of stream) {
      collected.push(event);
    }
    expect(collected).toHaveLength(1);
    expect(await stream.result()).toBe(99);
  });

  it("fail() rejects result() and throws from the iterator", async () => {
    const stream = createStream();
    const failure = new Error("boom");
    stream.push({ seq: 1 });
    stream.fail(failure);

    await expect(stream.result()).rejects.toThrow("boom");

    const collected: NumberedEvent[] = [];
    await expect(
      (async () => {
        for await (const event of stream) {
          collected.push(event);
        }
      })(),
    ).rejects.toThrow("boom");
    expect(collected).toEqual([{ seq: 1 }]);
  });

  it("ignores pushes and repeated terminal calls after completion", async () => {
    const stream = createStream();
    stream.push({ seq: 1, terminal: true });
    stream.push({ seq: 2 });
    stream.fail(new Error("too late"));
    stream.end(123);

    const collected: number[] = [];
    for await (const event of stream) {
      collected.push(event.seq);
    }
    expect(collected).toEqual([1]);
    expect(await stream.result()).toBe(1);
  });
});
