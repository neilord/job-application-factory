import { JafError } from "../errors.js";

export class Cdp {
  private id = 0;

  private constructor(private readonly socket: WebSocket) {}

  get url(): string {
    return this.socket.url;
  }

  static async connect(url: string, signal?: AbortSignal): Promise<Cdp> {
    signal?.throwIfAborted();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const socket = new WebSocket(url);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), {
          once: true,
          ...options,
        });
        socket.addEventListener(
          "error",
          () =>
            reject(
              new JafError("BROWSER", "Could not connect to Chrome DevTools."),
            ),
          { once: true, ...options },
        );
        const timeout = AbortSignal.timeout(3_000);
        (signal
          ? AbortSignal.any([signal, timeout])
          : timeout
        ).addEventListener(
          "abort",
          () =>
            reject(
              new JafError("BROWSER", "Chrome DevTools connection timed out."),
            ),
          { once: true, ...options },
        );
      });
      return new Cdp(socket);
    } catch (error) {
      socket.close();
      throw error;
    } finally {
      listeners.abort();
    }
  }

  async send<T>(
    method: string,
    params: object = {},
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const id = ++this.id;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const failure = (reason: string) =>
      new JafError(
        "BROWSER",
        `Chrome DevTools did not complete ${method}: ${reason}.`,
      );
    try {
      return await new Promise<T>((resolve, reject) => {
        this.socket.addEventListener(
          "message",
          ({ data }) => {
            if (typeof data !== "string") return;
            const response = JSON.parse(data) as {
              id?: number;
              result?: T;
              error?: { message?: string };
            };
            if (response.id !== id) return;
            if (response.error !== undefined)
              reject(failure(response.error.message ?? "protocol error"));
            else if (response.result === undefined)
              reject(failure("missing result"));
            else resolve(response.result);
          },
          options,
        );
        this.socket.addEventListener(
          "close",
          () => reject(failure("connection closed")),
          options,
        );
        this.socket.addEventListener(
          "error",
          () => reject(failure("connection error")),
          options,
        );
        const timeout = AbortSignal.timeout(5_000);
        (signal
          ? AbortSignal.any([signal, timeout])
          : timeout
        ).addEventListener(
          "abort",
          () => reject(failure("timed out")),
          options,
        );
        this.socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    } finally {
      listeners.abort();
    }
  }

  close(): void {
    this.socket.close();
  }
}
