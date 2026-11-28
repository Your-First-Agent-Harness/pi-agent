/**
 * D57：内存会话仓库。
 *
 * PI 源码对照：packages/agent/src/harness/session/memory-repo.ts。
 * 零 I/O、毫秒级，契约测试与 faux 驱动的上层组件用它；
 * 行为与 JsonlSessionRepository 必须一致，差异只允许存在于持久化方式。
 */

import type { SessionTreeEntry } from "./types.ts";
import { BaseSessionRepository } from "./base-session-repository.ts";
import type { RepositoryIdOptions } from "./repository.ts";

export class InMemorySessionRepository extends BaseSessionRepository {
  static create(sessionId: string, options: RepositoryIdOptions = {}): InMemorySessionRepository {
    return new InMemorySessionRepository(sessionId, options);
  }

  protected async persistEntry(_entry: SessionTreeEntry): Promise<void> {
    // 条目已由基类保存在内存数组中，这里没有外部持久化
  }
}
