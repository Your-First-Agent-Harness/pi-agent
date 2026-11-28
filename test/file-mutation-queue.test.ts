import { describe, expect, it } from "vitest";
import { FileMutationQueue } from "../src/tools/file-mutation-queue.ts";

describe("FileMutationQueue (D35)", () => {
  it("serializes mutations of the same path in enqueue order", async () => {
    const queue = new FileMutationQueue();
    const order: string[] = [];

    void queue.enqueue({
      path: "a.txt",
      apply: () =>
        new Promise((resolve) =>
          setTimeout(() => {
            order.push("a1");
            resolve();
          }, 20),
        ),
    });
    void queue.enqueue({
      path: "a.txt",
      apply: async () => {
        order.push("a2");
      },
    });

    const outcomes = await queue.flush();
    expect(order).toEqual(["a1", "a2"]);
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
  });

  it("runs different paths concurrently", async () => {
    const queue = new FileMutationQueue();
    const running = new Set<string>();
    let maxConcurrent = 0;

    for (const path of ["a", "b"]) {
      void queue.enqueue({
        path,
        apply: () =>
          new Promise((resolve) => {
            running.add(path);
            maxConcurrent = Math.max(maxConcurrent, running.size);
            setTimeout(() => {
              running.delete(path);
              resolve();
            }, 15);
          }),
      });
    }
    await queue.flush();
    expect(maxConcurrent).toBe(2);
  });

  it("records failures without blocking later mutations", async () => {
    const queue = new FileMutationQueue();
    void queue.enqueue({ path: "a", apply: async () => {} });
    void queue.enqueue({
      path: "a",
      apply: async () => {
        throw new Error("disk full");
      },
    });
    void queue.enqueue({ path: "a", apply: async () => {} });

    const outcomes = await queue.flush();
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false, true]);
    expect(outcomes[1]?.error).toContain("disk full");
    expect(queue.length).toBe(3);
  });
});
