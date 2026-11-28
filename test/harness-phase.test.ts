import { describe, expect, it } from "vitest";
import { HarnessError, PhaseMachine, type ActivePhase } from "../src/harness/phase.ts";

describe("PhaseMachine (D42)", () => {
  it("starts idle and assigns phase synchronously before any await", async () => {
    const machine = new PhaseMachine();
    expect(machine.phase).toBe("idle");
    expect(machine.isIdle).toBe(true);

    const finish = machine.begin("turn");
    const observedDuring = machine.phase; // 同步可见，不能依赖 await 后才置位
    expect(observedDuring).toBe("turn");
    expect(machine.isIdle).toBe(false);
    finish();
    expect(machine.phase).toBe("idle");

    await machine.run("turn", async () => {
      expect(machine.phase).toBe("turn");
    });
    expect(machine.phase).toBe("idle");
  });

  it("rejects a second structural operation while busy with a typed busy error", async () => {
    const machine = new PhaseMachine();

    await machine.run("turn", async () => {
      expect(() => machine.begin("compaction")).toThrow(HarnessError);
      try {
        machine.assertIdle("compact");
        throw new Error("should not reach");
      } catch (error) {
        expect(error).toBeInstanceOf(HarnessError);
        expect((error as HarnessError).code).toBe("busy");
        expect((error as HarnessError).message).toContain("compact");
      }

      // 队列操作在忙时合法
      expect(() => machine.assertBusy("steer")).not.toThrow();
    });
  });

  it.each(["turn", "compaction", "retry"] as ActivePhase[])(
    "returns to idle after a failed %s operation",
    async (phase) => {
      const machine = new PhaseMachine();
      await expect(
        machine.run(phase, async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(machine.phase).toBe("idle");
      // 复位后新操作可以正常进入
      await expect(
        machine.run("turn", async () => machine.phase),
      ).resolves.toBe("turn");
    },
  );

  it("queue operations are invalid while idle", () => {
    const machine = new PhaseMachine();
    try {
      machine.assertBusy("steer");
      throw new Error("should not reach");
    } catch (error) {
      expect(error).toBeInstanceOf(HarnessError);
      expect((error as HarnessError).code).toBe("invalid_state");
    }
  });

  it("finish is idempotent so nested finally blocks cannot corrupt phase", async () => {
    const machine = new PhaseMachine();
    const finish = machine.begin("retry");
    finish();
    finish();
    expect(machine.phase).toBe("idle");

    // 前一个 finish 不能误复位后来的相位
    const other = machine.begin("turn");
    finish();
    expect(machine.phase).toBe("turn");
    other();
    expect(machine.phase).toBe("idle");
  });
});
