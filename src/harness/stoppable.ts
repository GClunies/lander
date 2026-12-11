/**
 * Gives the values of `run` as an async iterable whose `return` ends `run` at once, also while `run` waits for its next value. An async
 * generator takes a `return` only at a `yield`, so `run` gets a promise that ends at the `return`, and each wait of `run` ends on that
 * promise too. Then the `finally` of `run` stops its processes.
 */
export function stoppable<T>(run: (stopped: Promise<void>) => AsyncGenerator<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const stop = Promise.withResolvers<void>();
      const values = run(stop.promise);
      return {
        next: () => values.next(),
        return: () => {
          stop.resolve();
          return values.return(undefined);
        },
      };
    },
  };
}
