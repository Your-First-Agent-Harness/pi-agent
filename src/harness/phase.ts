/**
 * D42：Harness phase 状态机与 typed error。
 *
 * PI 源码对照：packages/agent/src/harness/types.ts 的 AgentHarnessPhase（583 行）、
 * AgentHarnessError（258-266 行），agent-harness.ts 的 busy 拒绝（694、785 行）。
 *
 * 相位规则（对照 PI「Operation phases」）：
 * - 结构操作（prompt / compact / retry / 后续的 navigateTree）必须从 idle 起步，
 *   同步占用相位，忙时再进来直接抛 HarnessError("busy")
 * - 队列操作（steer / follow-up，D46）反过来：只允许在忙时入队，idle 时抛 invalid_state
 * - 任何失败路径都由 finally 复位到 idle，状态机不允许卡死在忙相位
 *
 * 教学版四个相位；PI 的第五个 "branch_summary" 在 D70 分支摘要日加入。
 */

export type HarnessPhase = "idle" | "turn" | "compaction" | "retry";

export type ActivePhase = Exclude<HarnessPhase, "idle">;

export type HarnessErrorCode = "busy" | "invalid_state" | "invalid_argument";

export class HarnessError extends Error {
  readonly code: HarnessErrorCode;

  constructor(code: HarnessErrorCode, message: string, cause?: Error) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "HarnessError";
    this.code = code;
  }
}

export class PhaseMachine {
  private current: HarnessPhase = "idle";

  get phase(): HarnessPhase {
    return this.current;
  }

  get isIdle(): boolean {
    return this.current === "idle";
  }

  /**
   * 同步占用一个忙相位，返回复位函数。结构操作入口先调它，
   * 保证「置 phase」这件事在任何 await 之前发生（PI 同样是同步赋值后才启动异步工作）。
   */
  begin(phase: ActivePhase): () => void {
    this.assertIdle(phase);
    this.current = phase;
    let finished = false;
    return () => {
      // 复位幂等：operation 的 finally 与手动 finish 重复调用也安全
      if (finished) {
        return;
      }
      finished = true;
      this.current = "idle";
    };
  }

  /** 结构操作模板：忙时拒绝，finally 必定复位，失败也要回 idle。 */
  async run<T>(phase: ActivePhase, operation: () => Promise<T>): Promise<T> {
    const finish = this.begin(phase);
    try {
      return await operation();
    } finally {
      finish();
    }
  }

  /** 结构操作守卫：只允许 idle 进入。 */
  assertIdle(operation: string): void {
    if (this.current !== "idle") {
      throw new HarnessError(
        "busy",
        `cannot start ${operation}: harness is busy (phase=${this.current})`,
      );
    }
  }

  /** 队列操作守卫：steer/follow-up 必须有在途轮次才能入队。 */
  assertBusy(operation: string): void {
    if (this.current === "idle") {
      throw new HarnessError(
        "invalid_state",
        `cannot ${operation} while harness is idle`,
      );
    }
  }
}
