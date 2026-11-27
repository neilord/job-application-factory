import { JafError } from "../errors.js";

export class Cdp {
  private id = 0;

  private constructor(private readonly socket: WebSocket) {}

  get url(): string {
    return this.socket.url;
  }

  static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener(
          "error",
          () =>
            reject(
              new JafError("BROWSER", "Could not connect to Chrome DevTools."),
            ),
          { once: true },
        );
        AbortSignal.timeout(3_000).addEventListener(
          "abort",
          () =>
            reject(
              new JafError("BROWSER", "Chrome DevTools connection timed out."),
            ),
          { once: true },
        );
      });
      return new Cdp(socket);
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  async send<T>(
    method: string,
    params: object = {},
    sessionId?: string,
  ): Promise<T> {
    const id = ++this.id;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const failure = () =>
      new JafError("BROWSER", `Chrome DevTools did not complete ${method}.`);
    try {
      return await new Promise<T>((resolve, reject) => {
        this.socket.addEventListener(
          "message",
          ({ data }) => {
            if (typeof data !== "string") return;
            const response = JSON.parse(data) as {
              id?: number;
              result?: T;
              error?: unknown;
            };
            if (response.id !== id) return;
            if (response.error !== undefined || response.result === undefined)
              reject(failure());
            else resolve(response.result);
          },
          options,
        );
        this.socket.addEventListener("close", () => reject(failure()), options);
        this.socket.addEventListener("error", () => reject(failure()), options);
        AbortSignal.timeout(5_000).addEventListener(
          "abort",
          () => reject(failure()),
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
