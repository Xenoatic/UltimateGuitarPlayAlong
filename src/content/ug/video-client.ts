// VideoBridge client on the UG page (PRODUCT.md §7.2): answers the YouTube frame's
// hello with a MessageChannel port, then sends commands and fans out events.

import { PROTOCOL_VERSION, isYouTubeOrigin, type ConnectMessage, type HelloMessage, type VideoCommand, type VideoEvent } from '../../shared/protocol';

export type ClientEvent = VideoEvent | { t: 'connected' } | { t: 'detached' };

export class VideoClient {
  private port: MessagePort | null = null;
  private frame: HTMLIFrameElement | null = null;
  private readonly listeners = new Set<(event: ClientEvent) => void>();

  constructor() {
    window.addEventListener('message', this.onWindowMessage);
  }

  /** Points the client at a new player iframe (or none), dropping any old connection. */
  setFrame(frame: HTMLIFrameElement | null): void {
    this.port?.close();
    this.port = null;
    this.frame = frame;
    this.emit({ t: 'detached' });
  }

  get connected(): boolean {
    return this.port !== null;
  }

  send(cmd: VideoCommand): void {
    this.port?.postMessage(cmd);
  }

  on(listener: (event: ClientEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: ClientEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private readonly onWindowMessage = (e: MessageEvent): void => {
    if (!this.frame || e.source !== this.frame.contentWindow || !isYouTubeOrigin(e.origin)) return;
    const data = e.data as Partial<HelloMessage> | null;
    if (data?.ugpa !== 'hello') return;
    if (data.v !== PROTOCOL_VERSION) {
      this.emit({ t: 'error', detail: `Protocol mismatch (frame v${data.v}, page v${PROTOCOL_VERSION}): reload the extension, then the page.` });
      return;
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (ev: MessageEvent<VideoEvent>) => this.emit(ev.data);
    this.port?.close();
    this.port = channel.port1;
    const connect: ConnectMessage = { ugpa: 'connect', v: PROTOCOL_VERSION };
    (e.source as Window).postMessage(connect, { targetOrigin: e.origin, transfer: [channel.port2] });
    this.emit({ t: 'connected' });
  };
}
