import { Services } from '@kiwi-wallet/blockchain-sdk';
import { act, configure, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, vi } from 'vitest';

import { App } from '../src/app/App.tsx';
import { refresh, useWallet } from '../src/app/wallet.ts';
import { createListener } from '../src/background/listener.ts';
import { takeTurns } from '../src/background/requests.ts';
import { createWalletService } from '../src/background/service.ts';
import { createSiteListener } from '../src/background/site-listener.ts';
import type { Answer, SiteReply } from '../src/page/wire.ts';
import type { Reply, RequestName } from '../src/protocol.ts';
import { fakeInternet } from './fake-internet.ts';
import { fakeServices } from './fake-services.ts';
import { fakeWalletConnect } from './fake-walletconnect.ts';
import { fakeWindows } from './fake-windows.ts';
import { memoryStorage } from './memory-storage.ts';

// A click can set a lot in motion, and a busy computer needs more than the usual second for that.
configure({ asyncUtilTimeout: 5_000 });

export const PASSWORD = 'a long enough password';
export const PHRASE = `${'test '.repeat(11)}junk`;
/** The first account of that phrase, and the one Kiwi 3.0 gave the number 2. */
export const FIRST = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
export const KIWI3_SECOND = '0x98e503f35D0a019cB0a251aD243a4cCFCF371F46';
export const KEY = '46'.repeat(32);

const OWN = { id: 'kiwi', origin: 'chrome-extension://kiwi' };

/** A browser in memory, with the real service worker behind it. Tests only replace what Chrome provides. */
export function openBrowser({ hasWalletConnect = false } = {}) {
  const world = memoryStorage();
  const now = () => world.clock.now;
  const internet = fakeInternet(now);
  /** The optional server. Nothing is connected to it until a test does that. */
  const server = fakeServices(now);
  const windows = fakeWindows();
  const walletConnect = fakeWalletConnect(now);
  const inTurn = takeTurns();
  const service = createWalletService({
    storage: world.storage,
    connections: internet.connections,
    windows,
    inTurn,
    now,
    openServices: (address) => new Services(address, { fetch: server.fetch }),
    walletConnect: hasWalletConnect ? walletConnect.way : null,
  });
  const listen = createListener(service, OWN, inTurn);
  const listenToSites = createSiteListener(service, OWN.id, inTurn);
  world.watchers.add(() => void service.refreshSites());
  const requests: string[] = [];
  const unanswered = new Set<Promise<Reply>>();
  const lost = new Set<string>();
  /** Runs when a page closes its own window. */
  const closed = vi.fn();
  /** What Chrome would answer if Kiwi asked whether it may show messages. */
  const messages = { isAllowed: false, willAllow: true };
  /** The tab behind the popup. */
  const tab = { id: 7 };
  vi.stubGlobal('close', closed);
  /** The files of the pictures that a page has painted. Here, everything is always in view, and nothing gets drawn. */
  const painted: Blob[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly #tell: (entries: readonly { isIntersecting: boolean }[]) => void;
      constructor(tell: (entries: readonly { isIntersecting: boolean }[]) => void) {
        this.#tell = tell;
      }
      observe() {
        this.#tell([{ isIntersecting: true }]);
      }
      disconnect() {
        // There is nothing to stop.
      }
    },
  );
  vi.stubGlobal('createImageBitmap', (file: Blob) => {
    painted.push(file);
    return Promise.resolve({ width: 4, height: 3, close: vi.fn() });
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.stubGlobal('chrome', {
    tabs: { query: () => Promise.resolve([tab]) },
    permissions: {
      contains: () => Promise.resolve(messages.isAllowed),
      request: () => {
        messages.isAllowed ||= messages.willAllow;
        return Promise.resolve(messages.isAllowed);
      },
    },
    runtime: {
      sendMessage: (message: { name: string }) => {
        requests.push(message.name);
        const reply = new Promise<Reply>((resolve) =>
          listen(structuredClone(message), OWN, resolve),
        );
        unanswered.add(reply);
        void reply.then(() => unanswered.delete(reply));
        if (!lost.delete(message.name)) return reply;
        // What Chrome says when a service worker stops before it has answered.
        return reply.then(() => Promise.reject(new Error('The message channel closed.')));
      },
    },
    storage: {
      local: {
        onChanged: {
          addListener: (watcher: () => void) => world.watchers.add(watcher),
          removeListener: (watcher: () => void) => world.watchers.delete(watcher),
        },
      },
    },
  });

  /** Opens a page of the extension at one of its screens. */
  async function open(path = '/', view: 'popup' | 'request' | 'tab' = 'tab') {
    document.documentElement.dataset['view'] = view;
    window.location.hash = path;
    useWallet.setState(useWallet.getInitialState(), true);
    const page = render(<App />);
    await act(refresh);
    return { ...page, user: userEvent.setup() };
  }

  /** A website asks for something. The returned function says what it got for that, once somebody has decided. */
  async function askAs(origin: string, method: string, params: unknown = []) {
    const id = crypto.randomUUID();
    const sender = {
      id: OWN.id,
      origin,
      frameId: 0,
      documentId: origin,
      tab: tab as chrome.tabs.Tab,
    };
    const message = { from: 'site', kind: 'ask', id, method, params, isInUse: true };
    await act(() => new Promise<SiteReply>((resolve) => listenToSites(message, sender, resolve)));
    return (): Answer | undefined => {
      const push = windows.notes.told.get(origin)?.find((one) => 'id' in one && one.id === id);
      return push && !('event' in push) ? push : undefined;
    };
  }

  /** Waits for every answer. One that arrives later would end up in the next test. */
  async function finish() {
    while (unanswered.size > 0) await act(() => Promise.all(unanswered));
  }

  /** The next request of this kind is carried out, but the page never hears about it. */
  const loseAnswer = (name: RequestName) => lost.add(name);

  return {
    ...world,
    internet,
    server,
    windows,
    walletConnect,
    closed,
    tab,
    messages,
    service,
    inTurn,
    requests,
    painted,
    askAs,
    open,
    finish,
    loseAnswer,
  };
}

export const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
export const shows = (title: string) =>
  waitFor(() => {
    expect(heading()).toBe(title);
  });
export const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
export const button = (name: string | RegExp) => screen.getByRole('button', { name });
export const link = (name: string | RegExp) => screen.getByRole('link', { name });
