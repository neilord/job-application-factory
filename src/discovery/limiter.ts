export interface ConcurrencyLimits {
  /** Tasks in flight across all hosts. */
  global: number;
  /** Tasks in flight for any one host. */
  perHost: number;
}

/** Polite defaults for public ATS feeds; several providers share one API host. */
export const feedConcurrency: ConcurrencyLimits = { global: 12, perHost: 4 };

/**
 * Runs tasks with a global cap and a per-host cap. Queued tasks start in
 * submission order, except that a task whose host is saturated lets later
 * tasks for other hosts go first.
 */
export function createLimiter({ global, perHost }: ConcurrencyLimits) {
  if (!(global >= 1 && perHost >= 1))
    throw new RangeError("Concurrency limits must be at least 1.");
  let active = 0;
  const hosts = new Map<string, number>();
  const queue: { host: string; start: () => void }[] = [];

  const pump = () => {
    for (let index = 0; index < queue.length && active < global; ) {
      const item = queue[index] as (typeof queue)[number];
      if ((hosts.get(item.host) ?? 0) >= perHost) {
        index++;
        continue;
      }
      queue.splice(index, 1);
      active++;
      hosts.set(item.host, (hosts.get(item.host) ?? 0) + 1);
      item.start();
    }
  };

  return {
    run<T>(host: string, task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push({
          host,
          start: () => {
            Promise.resolve()
              .then(task)
              .then(resolve, reject)
              .finally(() => {
                active--;
                const count = (hosts.get(host) ?? 1) - 1;
                if (count) hosts.set(host, count);
                else hosts.delete(host);
                pump();
              });
          },
        });
        pump();
      });
    },
  };
}
