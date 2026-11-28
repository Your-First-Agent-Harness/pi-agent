/**
 * D37：有状态 Agent 门面。
 *
 * PI 源码对照：packages/agent/src/agent.ts（588 行）。
 * 低层 agentLoop 是观察流；Agent 类持有状态、订阅者与取消控制器，
 * 提供 barrier 语义：订阅者按注册顺序 await，message_end 落库后才进入工具 preflight。
 */

import {
  agentLoop,
  agentLoopContinue,
  type AgentLoopConfig,
  type StreamFn,
} from "./agent-loop.ts";
import type { AgentEvent } from "./events.ts";
import type {
  AgentContext,
  AgentMessage,
  AgentTool,
} from "./types.ts";

export interface AgentOptions {
  systemPrompt: string;
  tools?: AgentTool[];
  streamFn: StreamFn;
  maxTurns?: number;
  maxToolErrors?: number;
  toolExecution?: AgentLoopConfig["toolExecution"];
}

export interface AgentSnapshot {
  systemPrompt: string;
  messages: AgentMessage[];
  isStreaming: boolean;
  toolNames: string[];
}

type Sink = (event: AgentEvent) => void | Promise<void>;

export class Agent {
  private readonly systemPrompt: string;
  private readonly tools: AgentTool[];
  private readonly streamFn: StreamFn;
  private readonly loopConfig: AgentLoopConfig;
  private readonly messages: AgentMessage[] = [];
  private readonly sinks = new Set<Sink>();
  private controller: AbortController | undefined;
  private idle: Promise<void> = Promise.resolve();

  constructor(options: AgentOptions) {
    this.systemPrompt = options.systemPrompt;
    this.tools = options.tools ?? [];
    this.streamFn = options.streamFn;
    this.loopConfig = {
      tools: this.tools,
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      ...(options.maxToolErrors !== undefined
        ? { maxToolErrors: options.maxToolErrors }
        : {}),
      ...(options.toolExecution ? { toolExecution: options.toolExecution } : {}),
    };
  }

  get state(): AgentSnapshot {
    return {
      systemPrompt: this.systemPrompt,
      messages: [...this.messages],
      isStreaming: this.controller !== undefined,
      toolNames: this.tools.map((tool) => tool.name),
    };
  }

  subscribe(sink: Sink): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  async prompt(prompts: AgentMessage[]): Promise<AgentMessage[]> {
    return this.run(() =>
      agentLoop(prompts, this.context(), this.loopConfig, this.signal(), this.streamFn),
    );
  }

  async continueRun(): Promise<AgentMessage[]> {
    return this.run(() =>
      agentLoopContinue(this.context(), this.loopConfig, this.signal(), this.streamFn),
    );
  }

  abort(): void {
    this.controller?.abort();
  }

  waitForIdle(): Promise<void> {
    return this.idle;
  }

  private context(): AgentContext {
    return { systemPrompt: this.systemPrompt, messages: this.messages };
  }

  private signal(): AbortSignal {
    if (!this.controller) {
      throw new Error("Agent run is not active");
    }
    return this.controller.signal;
  }

  private async run(
    factory: () => ReturnType<typeof agentLoop>,
  ): Promise<AgentMessage[]> {
    this.controller = new AbortController();
    const stream = factory();
    const run = (async () => {
      for await (const event of stream) {
        for (const sink of this.sinks) {
          // barrier：订阅者按注册顺序 await，慢订阅者会延迟后续事件处理
          await sink(event);
        }
      }
      const added = await stream.result();
      this.messages.push(...added);
      return added;
    })();

    this.idle = run.then(() => undefined, () => undefined);
    try {
      return await run;
    } finally {
      this.controller = undefined;
    }
  }
}
