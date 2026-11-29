// The declarations shipped with saxes 6.0.0 fail strict declaration checking.
// Declare the namespace-aware parser surface used by discovery.
interface NamespaceEvents {
  doctype: string;
  error: Error;
  opentag: { name: string; local: string; uri: string };
  closetag: { name: string; local: string; uri: string };
  text: string;
  cdata: string;
}

export class SaxesParser {
  constructor(options: { xmlns: true });
  on<Event extends keyof NamespaceEvents>(
    event: Event,
    handler: (value: NamespaceEvents[Event]) => void,
  ): void;
  write(body: string): this;
  close(): this;
}
