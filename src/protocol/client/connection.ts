import { DEFAULT_MAX_FRAME_LENGTH, encodeClientMessage, PROTOCOL_VERSION, ProtocolValidationError, ServerMessageDecoder } from "../index.ts";
import type { ServerMessage, ServerSnapshot } from "../schemas.ts";
import { PiDisconnectedError, PiServerError, toDisconnectedError, toError } from "./errors.ts";
import { createPromiseResolvers, type PromiseResolvers } from "./promise.ts";
import type { ByteTransport, ByteTransportFactory, ByteTransportHandlers } from "./transport.ts";
import type { ConnectionState, ConnectionStateChange } from "./types.ts";

const MAX_UINT32 = 0xffff_ffff;
type Lifecycle = { state: "disconnected" } | { state: "connecting"; id: number; decoder: ServerMessageDecoder; handshake: PromiseResolvers<ServerSnapshot> } | { state: "connected"; id: number; decoder: ServerMessageDecoder; transport: ByteTransport; handshake?: PromiseResolvers<ServerSnapshot> };
interface Options { transportFactory: ByteTransportFactory; maxFrameLength?: number; onHandshake(snapshot: ServerSnapshot): void; onMessage(message: Exclude<ServerMessage, { type: "hello" | "hello_error" }>): void; onStateChange(change: ConnectionStateChange): void; }

export class Connection {
  private lifecycle: Lifecycle = { state: "disconnected" };
  private sequence = 0;
  readonly maxFrameLength: number;
  constructor(private readonly options: Options) {
    this.maxFrameLength = options.maxFrameLength ?? DEFAULT_MAX_FRAME_LENGTH;
    if (!Number.isSafeInteger(this.maxFrameLength) || this.maxFrameLength <= 0 || this.maxFrameLength > MAX_UINT32) throw new TypeError(`maxFrameLength must be between 1 and ${MAX_UINT32}`);
  }
  get state(): ConnectionState { return this.lifecycle.state; }
  connect(): Promise<ServerSnapshot> {
    if (this.lifecycle.state !== "disconnected") return Promise.reject(new PiDisconnectedError(`Already ${this.lifecycle.state}`));
    const id = ++this.sequence; const handshake = createPromiseResolvers<ServerSnapshot>();
    this.lifecycle = { state: "connecting", id, decoder: new ServerMessageDecoder({ maxFrameLength: this.maxFrameLength }), handshake };
    this.options.onStateChange({ state: "connecting" });
    const handlers: ByteTransportHandlers = { onData: (chunk) => this.handleData(id, chunk), onClose: () => { if (this.isCurrent(id)) this.handleClose(); }, onError: (error) => { if (this.isCurrent(id)) this.failAndClose(toDisconnectedError(error)); } };
    void this.open(id, handlers);
    return handshake.promise;
  }
  disconnect(reason: string | Error = "Client disconnected"): void { if (this.lifecycle.state !== "disconnected") this.failAndClose(typeof reason === "string" ? new PiDisconnectedError(reason) : reason); }
  send(frame: Uint8Array): void {
    if (this.lifecycle.state !== "connected") throw new PiDisconnectedError();
    const transport = this.lifecycle.transport;
    void transport.send(frame).catch((error: unknown) => { if (this.lifecycle.state === "connected" && this.lifecycle.transport === transport) this.failAndClose(toDisconnectedError(error)); });
  }
  fail(error: Error): void { this.transitionFail(error); }
  private async open(id: number, handlers: ByteTransportHandlers): Promise<void> {
    let transport: ByteTransport;
    try { transport = await this.options.transportFactory(handlers); } catch (error) { if (this.isCurrent(id)) this.transitionFail(toDisconnectedError(error)); return; }
    if (this.lifecycle.state !== "connecting" || this.lifecycle.id !== id) { transport.close(); return; }
    this.lifecycle = { ...this.lifecycle, state: "connected", transport };
    try { await transport.send(encodeClientMessage({ type: "hello", version: PROTOCOL_VERSION }, { maxFrameLength: this.maxFrameLength })); }
    catch (error) { if (this.isCurrent(id)) this.failAndClose(toDisconnectedError(error)); }
  }
  private handleData(id: number, chunk: Uint8Array): void {
    const lifecycle = this.lifecycle;
    if (lifecycle.state === "disconnected" || lifecycle.id !== id) return;
    let messages: ServerMessage[];
    try { messages = lifecycle.decoder.push(chunk); } catch (error) { this.failAndClose(toError(error)); return; }
    for (const message of messages) { if (this.lifecycle.state === "disconnected") return; this.handleMessage(message); }
  }
  private handleMessage(message: ServerMessage): void {
    const lifecycle = this.lifecycle;
    if (lifecycle.state === "connected" && message.type !== "hello" && message.type !== "hello_error") { this.options.onMessage(message); return; }
    if (lifecycle.state !== "connected") return;
    if (message.type === "hello_error") { this.failAndClose(new PiServerError(message.error)); return; }
    if (message.type !== "hello") { this.failAndClose(new ProtocolValidationError("Expected server hello")); return; }
    this.options.onHandshake(message.snapshot);
    this.options.onStateChange({ state: "connected" });
    const handshake = lifecycle.handshake; this.lifecycle = { ...lifecycle, handshake: undefined }; handshake?.resolve(message.snapshot);
  }
  private handleClose(): void { const lifecycle = this.lifecycle; if (lifecycle.state === "disconnected") return; let error: Error = new PiDisconnectedError("Byte transport closed"); try { lifecycle.decoder.end(); } catch (decoderError) { error = toError(decoderError); } this.transitionFail(error); }
  private failAndClose(error: Error): void { const lifecycle = this.lifecycle; const transport = lifecycle.state === "connected" ? lifecycle.transport : undefined; this.fail(error); if (transport) transport.close(); }
  private transitionFail(error: Error): void { const lifecycle = this.lifecycle; if (lifecycle.state === "disconnected") return; this.lifecycle = { state: "disconnected" }; lifecycle.handshake?.reject(error); this.options.onStateChange({ state: "disconnected", error }); }
  private isCurrent(id: number): boolean { return this.lifecycle.state !== "disconnected" && this.lifecycle.id === id; }
}
