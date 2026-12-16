const tails = new Map<string, Promise<unknown>>();

/** A stuck predecessor must not block a user for good. Saves stay safe without the queue. */
const MAX_WAIT_MS = 10_000;

/** Runs one piece of work at a time per account within this process, in the order of arrival. */
export function serialize<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(accountId);
  const current = previous ? waitFor(previous).then(work) : work();
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  tails.set(accountId, tail);
  void tail.then(() => {
    if (tails.get(accountId) === tail) tails.delete(accountId);
  });
  return current;
}

function waitFor(previous: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, MAX_WAIT_MS);
    void previous.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
