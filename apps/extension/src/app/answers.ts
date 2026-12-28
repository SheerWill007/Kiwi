import { useEffect, useState } from 'react';

import type { ActivityEntry, Answer, Fields, PricesView, RequestName } from '../protocol.ts';
import { send } from './client.ts';
import { useWallet } from './wallet.ts';

/** Where the user is. Answers about another account or network must never be shown here. */
export const usePlace = () =>
  useWallet(({ state }) =>
    state?.status === 'unlocked' ? `${String(state.network)} ${state.selected}` : '',
  );

interface Known<T> {
  readonly key: string;
  /** Absent until there is a first answer. It stays while Kiwi asks again. */
  readonly answer: T | undefined;
  /** Whether the last attempt brought nothing. */
  readonly hasFailed: boolean;
}

interface When {
  /** Asks again after so many milliseconds. */
  readonly every?: number;
  /** Asks again when the wallet has changed, or when there is news. */
  readonly followsWallet?: boolean;
  /** Asks nothing while this is false. */
  readonly isOn?: boolean;
}

/** Asks something that needs a server. */
export function useAnswer<N extends RequestName>(
  name: N,
  fields: Fields<N>,
  { every, followsWallet = false, isOn = true }: When = {},
): Omit<Known<Answer<N>>, 'key'> {
  const question = JSON.stringify(fields);
  const key = `${usePlace()} ${question}`;
  // Every change of the wallet brings a new state.
  const reason = useWallet(({ state }) => (followsWallet ? state : undefined));
  const [known, setKnown] = useState<Known<Answer<N>>>();
  useEffect(() => {
    if (!isOn) return;
    let isCurrent = true;
    const ask = () => {
      send(name, JSON.parse(question) as Fields<N>).then(
        (answer) => {
          if (isCurrent) setKnown({ key, answer, hasFailed: false });
        },
        () => {
          if (!isCurrent) return;
          setKnown((before) => ({
            key,
            answer: before?.key === key ? before.answer : undefined,
            hasFailed: true,
          }));
        },
      );
    };
    ask();
    const timer =
      every === undefined
        ? undefined
        : setInterval(() => {
            if (document.visibilityState === 'visible') ask();
          }, every);
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [name, question, key, every, isOn, reason]);
  return isOn && known?.key === key ? known : { answer: undefined, hasFailed: false };
}

const FOLLOW_EVERY = 4_000;

/** What Kiwi sent on this network, the newest first. While something is waiting, this follows it. */
export function useActivity(): {
  entries: readonly ActivityEntry[] | undefined;
  latestBlock: number | undefined;
} {
  // Every change of the wallet brings a new state, also when a transaction gets its result.
  const state = useWallet((store) => store.state);
  const [entries, setEntries] = useState<readonly ActivityEntry[]>();
  const [latestBlock, setLatestBlock] = useState<number>();
  const isWaiting = entries?.some(({ status }) => status === 'pending') ?? false;

  useEffect(() => {
    let isCurrent = true;
    send('getActivity', {}).then(
      (found) => {
        if (isCurrent) setEntries(found);
      },
      // The wallet was locked in the meantime, and the page already says so.
      () => undefined,
    );
    return () => {
      isCurrent = false;
    };
  }, [state]);

  useEffect(() => {
    let isCurrent = true;
    const follow = () => {
      send('followActivity', {}).then(
        (block) => {
          if (isCurrent) setLatestBlock(block);
        },
        // No server answers. The dashboard says so, and this tries again.
        () => undefined,
      );
    };
    follow();
    const timer = isWaiting ? setInterval(follow, FOLLOW_EVERY) : undefined;
    return () => {
      isCurrent = false;
      clearInterval(timer);
    };
  }, [isWaiting]);

  return { entries, latestBlock };
}

const PRICES_EVERY = 60_000;

/**
 * What things are worth on the network in use. `off` if there is no server that could say so, and for test money.
 * Kiwi then shows no value at all, instead of one that is made up.
 */
export function usePrices(): PricesView | 'off' | 'loading' {
  const isOn = useWallet(({ state }) => {
    if (state?.status !== 'unlocked' || !state.services) return false;
    return state.networks.some(({ chainId, isTest }) => chainId === state.network && !isTest);
  });
  const { answer, hasFailed } = useAnswer('getPrices', {}, { every: PRICES_EVERY, isOn });
  if (!isOn) return 'off';
  // Without an answer nothing has a price, and the screen says that.
  return answer ?? (hasFailed ? {} : 'loading');
}
