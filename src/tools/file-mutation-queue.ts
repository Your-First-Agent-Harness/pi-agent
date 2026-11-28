/**
 * D35：文件变更队列。
 *
 * PI 源码对照：packages/agent/src/harness/tools/file-mutation-queue.ts。
 * 并行工具调用可能同时修改同一文件；队列按路径串行化变更，不同路径仍可并发，
 * 失败的变更记录错误但不阻塞队列，最终顺序可重放。
 */

export interface Mutation {
  path: string;
  apply: () => Promise<void>;
}

export interface MutationOutcome {
  path: string;
  ok: boolean;
  error?: string;
}

export class FileMutationQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly outcomes: MutationOutcome[] = [];

  /** 排在同路径上一个变更之后执行；不同路径不互相等待。 */
  enqueue(mutation: Mutation): Promise<void> {
    const previous = this.tails.get(mutation.path) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // 前一个失败不应阻塞后续变更
      })
      .then(async () => {
        try {
          await mutation.apply();
          this.outcomes.push({ path: mutation.path, ok: true });
        } catch (error) {
          this.outcomes.push({
            path: mutation.path,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    this.tails.set(mutation.path, next);
    return next;
  }

  /** 等待所有已入队变更完成。 */
  async flush(): Promise<MutationOutcome[]> {
    await Promise.all(this.tails.values());
    return [...this.outcomes];
  }

  get length(): number {
    return this.outcomes.length;
  }
}
