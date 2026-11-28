/**
 * D20：取消与超时。
 *
 * PI 源码对照：packages/agent/src/agent.ts 的 abort/waitForIdle、
 * packages/ai/src/utils/abort.ts。
 * 规则：外部 AbortSignal 与超时信号取并集；不传外部信号时超时信号独立生效。
 */

/** 合并外部取消信号与超时信号，返回循环内统一使用的信号。 */
export function withTimeout(
  external: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return external ? AbortSignal.any([external, timeoutSignal]) : timeoutSignal;
}

/** 判断信号原因是否为超时（TimeoutError），用于区分用户取消与自动超时。 */
export function isTimeoutReason(reason: unknown): boolean {
  return reason instanceof Error && reason.name === "TimeoutError";
}
