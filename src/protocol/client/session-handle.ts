import type { ModelRef, ResultForCommand, ServerEvent, SessionSnapshot, ThinkingLevel } from "../schemas.ts";
import type { Unsubscribe } from "./types.ts";

type SessionCommand = Extract<import("../schemas.ts").Command, { sessionId: string }>;
export type SessionLeaseMode = "shared" | "exclusive";
export interface AcquireSessionOptions { mode: SessionLeaseMode; }
export interface SessionHandleCallbacks {
  isAttached(): boolean;
  getSnapshot(): SessionSnapshot | undefined;
  subscribe(listener: (snapshot: SessionSnapshot) => void): Unsubscribe;
  onEvent(listener: (event: ServerEvent) => void): Unsubscribe;
  detach(): Promise<void>;
  dispose(): Promise<void>;
  request<const TCommand extends SessionCommand>(command: TCommand): Promise<ResultForCommand<TCommand>>;
}

export class SessionHandle implements AsyncDisposable {
  constructor(readonly id: string, private readonly callbacks: SessionHandleCallbacks) {}
  get attached(): boolean { return this.callbacks.isAttached(); }
  get active(): boolean { return this.attached; }
  get snapshot(): SessionSnapshot | undefined { return this.callbacks.getSnapshot(); }
  subscribe(listener: (snapshot: SessionSnapshot) => void): Unsubscribe { return this.callbacks.subscribe(listener); }
  onEvent(listener: (event: ServerEvent) => void): Unsubscribe { return this.callbacks.onEvent(listener); }
  detach(): Promise<void> { return this.callbacks.detach(); }
  dispose(): Promise<void> { return this.callbacks.dispose(); }
  [Symbol.asyncDispose](): Promise<void> { return this.dispose(); }
  async prompt(text: string): Promise<SessionSnapshot> { const result: ResultForCommand<{ command: "prompt"; sessionId: string; text: string }> = await this.request({ command: "prompt", sessionId: this.id, text }); return result.session; }
  async steer(text: string): Promise<SessionSnapshot> { const result: ResultForCommand<{ command: "steer"; sessionId: string; text: string }> = await this.request({ command: "steer", sessionId: this.id, text }); return result.session; }
  async abort(): Promise<SessionSnapshot> { const result: ResultForCommand<{ command: "abort"; sessionId: string }> = await this.request({ command: "abort", sessionId: this.id }); return result.session; }
  async setModel(model: ModelRef): Promise<SessionSnapshot> { const result: ResultForCommand<{ command: "set_model"; sessionId: string; model: ModelRef }> = await this.request({ command: "set_model", sessionId: this.id, model }); return result.session; }
  async setThinking(thinkingLevel: ThinkingLevel): Promise<SessionSnapshot> { const result: ResultForCommand<{ command: "set_thinking"; sessionId: string; thinkingLevel: ThinkingLevel }> = await this.request({ command: "set_thinking", sessionId: this.id, thinkingLevel }); return result.session; }
  private request<const TCommand extends SessionCommand>(command: TCommand): Promise<ResultForCommand<TCommand>> { return this.callbacks.request(command); }
}
