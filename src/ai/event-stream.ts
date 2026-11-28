/**
 * D8：拉取式事件流。
 *
 * PI 源码对照：packages/ai/src/utils/event-stream.ts 的 EventStream<T, R>。
 * 生产者 push 事件，消费者用 for-await 拉取；终态事件由 isComplete 判定，
 * result() 返回终态提取的最终结果。教学版额外提供 fail() 显式传播错误。
 */

type WaiterResult<T> = IteratorResult<T> | { readonly done: true };

export class EventStream<T, R = T> implements AsyncIterable<T> {
  private readonly queue: T[] = [];
  private readonly waiters: Array<(result: WaiterResult<T>) => void> = [];
  private done = false;
  private error: Error | undefined;
  private readonly finalResultPromise: Promise<R>;
  private resolveFinalResult!: (result: R) => void;
  private rejectFinalResult!: (error: Error) => void;

  constructor(
    private readonly isComplete: (event: T) => boolean,
    private readonly extractResult: (event: T) => R,
  ) {
    this.finalResultPromise = new Promise<R>((resolve, reject) => {
      this.resolveFinalResult = resolve;
      this.rejectFinalResult = reject;
    });
    // fail() 可能早于消费者调用 result()；静默挂一个处理器避免 unhandled rejection，
    // result() 拿到的仍是同一个 reject 的 Promise
    this.finalResultPromise.catch(() => {});
  }

  /** 生产一个事件；终态事件会同时结算 result()。结束后再 push 被静默忽略。 */
  push(event: T): void {
    if (this.done) {
      return;
    }
    if (this.isComplete(event)) {
      this.done = true;
      this.resolveFinalResult(this.extractResult(event));
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: event, done: false });
    } else {
      this.queue.push(event);
    }
  }

  /** 无终态事件时主动收尾（例如传输正常结束）。 */
  end(result?: R): void {
    if (this.done) {
      return;
    }
    this.done = true;
    if (result !== undefined) {
      this.resolveFinalResult(result);
    }
    this.flushWaiters();
  }

  /** 以错误收尾：迭代器停止，result() 以该错误 reject。 */
  fail(error: Error): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.error = error;
    this.rejectFinalResult(error);
    this.flushWaiters();
  }

  get isDone(): boolean {
    return this.done;
  }

  /** 最终结果；流失败时 reject。 */
  result(): Promise<R> {
    return this.finalResultPromise;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) {
      const queued = this.queue.shift();
      if (queued !== undefined) {
        yield queued;
        continue;
      }
      if (this.done) {
        if (this.error) {
          throw this.error;
        }
        return;
      }
      const next = await new Promise<WaiterResult<T>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (next.done) {
        if (this.error) {
          throw this.error;
        }
        return;
      }
      yield next.value;
    }
  }

  private flushWaiters(): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ done: true });
    }
  }
}
