import { describe, expect, it } from "vitest";
import { InputQueue } from "../src/harness/input-queue.ts";
import { PhaseMachine, HarnessError } from "../src/harness/phase.ts";
import { userTextMessage } from "../src/ai/types.ts";

describe("InputQueue steering/follow-up (D46)", () => {
  it("defaults to one-at-a-time and releases one message per drain", () => {
    const queue = new InputQueue();
    expect(queue.mode).toBe("one-at-a-time");
    queue.enqueue(userTextMessage("steer-1"));
    queue.enqueue(userTextMessage("steer-2"));
    queue.enqueue(userTextMessage("steer-3"));

    const first = queue.drain();
    expect(first.map((message) => message.content[0])).toMatchObject([
      { type: "text", text: "steer-1" },
    ]);
    expect(queue.size).toBe(2);

    const second = queue.drain();
    expect(second).toHaveLength(1);
    expect(queue.size).toBe(1);
  });

  it("all mode drains the whole FIFO queue at once", () => {
    const queue = new InputQueue("all");
    queue.enqueue(userTextMessage("a"));
    queue.enqueue(userTextMessage("b"));

    const drained = queue.drain();
    expect(drained.map((message) => message.content[0]?.type)).toEqual(["text", "text"]);
    expect(queue.size).toBe(0);
    expect(queue.drain()).toEqual([]);
  });

  it("explicit drain mode overrides the configured mode for one call", () => {
    const queue = new InputQueue("one-at-a-time");
    queue.enqueue(userTextMessage("a"));
    queue.enqueue(userTextMessage("b"));
    expect(queue.drain("all")).toHaveLength(2);
    expect(queue.mode).toBe("one-at-a-time"); // 配置本身不变
  });

  it("restore puts drained messages back at the head in original order", () => {
    const queue = new InputQueue("all");
    queue.enqueue(userTextMessage("a"));
    queue.enqueue(userTextMessage("b"));
    queue.enqueue(userTextMessage("c"));

    const drained = queue.drain();
    expect(queue.size).toBe(0);
    queue.restore(drained);
    expect(queue.size).toBe(3);
    const again = queue.drain();
    expect(again.map((message) =>
      message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
    )).toEqual(["a", "b", "c"]);
  });

  it("setMode changes later drains while preserving queued messages", () => {
    const queue = new InputQueue();
    queue.enqueue(userTextMessage("a"));
    queue.enqueue(userTextMessage("b"));
    queue.setMode("all");
    expect(queue.drain()).toHaveLength(2);
  });

  it("phase guard rejects steering while idle and accepts it during a turn", () => {
    const machine = new PhaseMachine();
    const queue = new InputQueue();

    expect(() => {
      machine.assertBusy("steer");
      queue.enqueue(userTextMessage("late"));
    }).toThrow(HarnessError);
    expect(queue.size).toBe(0);

    const finish = machine.begin("turn");
    machine.assertBusy("steer"); // 不抛
    queue.enqueue(userTextMessage("mid-flight"));
    expect(queue.size).toBe(1);
    finish();
  });
});
