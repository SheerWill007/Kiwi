import type { Arrived, Outgoing, Relay, RelayOptions } from '@kiwi-wallet/walletconnect';

/** What to listen to, and under which name. */
export interface Wanted {
  readonly seed: string;
  readonly topics: readonly string[];
}

export interface LinkedLine {
  /**
   * Listens to exactly these topics from now on, and connects for that if it has to. Without topics, it says goodbye to
   * the relay. `null` hangs up, and the relay keeps what comes until the next call.
   */
  listen(wanted: Wanted | null): Promise<void>;
  /** Sends a message. Done when the relay has it. */
  say(message: Outgoing): Promise<void>;
}

interface Needs {
  readonly open: (options: Pick<RelayOptions, 'seed' | 'onMessage' | 'onEnd'>) => Promise<Relay>;
  readonly onMessage: (arrived: Arrived) => Promise<void>;
}

/**
 * The one connection to WalletConnect's relay. It exists only while there is something to listen to. Everything here
 * happens in order, so that a message never leaves before the line for its answer is open.
 */
export function linkedLine({ open, onMessage }: Needs): LinkedLine {
  let current:
    { readonly seed: string; readonly relay: Relay; readonly topics: Set<string> } | undefined;
  let last: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(action: () => Promise<T>): Promise<T> => {
    const result = last.then(action);
    last = result.catch(() => undefined);
    return result;
  };

  function close(): void {
    current?.relay.close();
    current = undefined;
  }

  async function connect(seed: string) {
    const relay = await open({
      seed,
      onMessage,
      // The next time that somebody wants to listen, there is a new one.
      onEnd: () => {
        if (current?.relay === relay) current = undefined;
      },
    });
    return { seed, relay, topics: new Set<string>() };
  }

  return {
    listen: (wanted) =>
      inOrder(async () => {
        if (!wanted || current?.seed !== wanted.seed) close();
        if (!wanted || (!current && wanted.topics.length === 0)) return;
        const line = (current ??= await connect(wanted.seed));
        const missing = wanted.topics.filter((topic) => !line.topics.has(topic));
        if (missing.length > 0) {
          try {
            await line.relay.subscribe(missing);
          } catch (error) {
            // Whatever is wrong with this connection, the next one starts from the beginning.
            close();
            throw error;
          }
          for (const topic of missing) line.topics.add(topic);
        }
        for (const topic of [...line.topics].filter((one) => !wanted.topics.includes(one))) {
          line.topics.delete(topic);
          // Without an answer, a few more messages arrive that nobody can read any more.
          await line.relay.unsubscribe(topic).catch(() => undefined);
        }
        if (line.topics.size === 0) close();
      }),
    async say(message) {
      await last;
      if (!current) throw new Error('There is no connection.');
      await current.relay.publish(message);
    },
  };
}
