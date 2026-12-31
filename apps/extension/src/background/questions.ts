import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import type { Address } from '@kiwi-wallet/shared-types';

import { type Answer, CODES, type SiteReply } from '../page/wire.ts';
import type { AskerView, SiteRequestView, SiteWish } from '../protocol.ts';
import { type Handlers, type InTurn, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import type { Asker, SiteRequest, Wish } from './site-memory.ts';
import { compareHint, describeLink } from './link-question.ts';
import { checkName, describeMessage, describeTypedData, toBytes } from './site-messages.ts';
import { examineSignature, examineTransaction, type Findings, type Place } from './site-review.ts';
import type { SiteWindows } from './site-windows.ts';
import type { WalletStorage } from './storage.ts';
import { type Outcome, plainToken } from './transfers.ts';

type QuestionRequests = Pick<
  Handlers,
  | 'acceptSiteRequest'
  | 'examineSiteRequest'
  | 'getSiteRequest'
  | 'rejectSiteRequest'
  | 'showSiteRequest'
>;

export interface QuestionNeeds {
  readonly storage: WalletStorage;
  readonly connections: sdk.Connections;
  readonly windows: SiteWindows;
  readonly inTurn: InTurn;
  readonly now: () => number;
  /** The open wallet, or an error if it is locked. */
  readonly requireOpen: () => Promise<core.OpenWallet>;
  /** Changes the wallet and stores it. */
  readonly update: (change: (wallet: core.OpenWallet) => Promise<core.OpenWallet>) => Promise<null>;
  /** Signs a transaction that the user has approved, and sends it once. */
  readonly sendDraft: (place: 'siteDraft', id: string, chainId: number) => Promise<Later<Outcome>>;
}

/** What the wallet knows at this moment. */
export interface Here {
  readonly view: core.WalletView;
  readonly networks: sdk.NetworkSettings;
}

/** What somebody may see and use. */
export interface Allowed {
  readonly account: Address;
  readonly chainId: number;
}

/** Where questions come from. Websites in this browser and apps on other devices differ in this, and in nothing else. */
export interface Source {
  /** Everything that counts as one: a website with all its pages, or an app with all its questions. */
  readonly key: string;
  /** What the user has allowed, or `undefined` if that is nothing. */
  readonly allowed: (here: Here) => Allowed | undefined;
  /** Whether a question has answered itself while it was waiting, and how. */
  readonly settled: (here: Here, wish: Wish) => Answer | undefined;
  /** Connects it with an account of the user, and says what it gets to hear. */
  readonly connect: (here: Here, wish: Wish, account: Address) => Promise<Answer>;
  readonly useNetwork: (chainId: number) => Promise<unknown>;
  /** The user has said yes to something. */
  readonly noteYes: () => Promise<unknown>;
  /** Brings an answer to whoever has asked, after everything that has changed. `false` if they cannot take it now. */
  readonly handOver: (request: SiteRequest, answer: Answer) => Promise<boolean>;
  /** How it is called on the screen. */
  readonly view: (here: Here, wish: Wish) => AskerView;
}

export type Questions = ReturnType<typeof questions>;

const MINUTE = 60_000;
/** Far more than anybody could decide about. */
const MAX_WAITING = 20;
/** Longer than anybody could read. All of it has to fit into the memory that Chrome gives an extension. */
const MAX_WISH = 250_000;
/** How long an answer is kept for somebody who cannot get it right now. */
const KEEP_ANSWERS = 10 * MINUTE;
/** Whoever asks again this soon after a no is insistent, and the user can make them quiet. */
const INSISTENT = 10 * MINUTE;
/** After this many times no, somebody insistent cannot open the window any more. */
const PATIENCE = 3;
const IGNORE_FOR = 60 * MINUTE;

/** What WalletConnect calls a question that has waited too long. */
const EXPIRED = 8000;

export const WAITING = { isWaiting: true } as const;
export const done = (result: unknown): Answer => ({ result });
export const refused = (code: number, message: string): Answer => ({ error: { code, message } });
export const tooLate = () => refused(EXPIRED, 'The user did not answer in time.');
const saidNo = () => refused(CODES.rejected, 'The user said no.');
const unclear = () =>
  refused(CODES.failed, 'Kiwi was locked. Its activity says whether this was sent.');

const isWaiting = ({ decided }: SiteRequest) => decided === undefined;
const isInFront = (request: SiteRequest) => isWaiting(request) && request.isInFront;
const isOver = () => new ServiceError('expired', 'Nobody is waiting for this any more.');

/**
 * What is waiting for a decision of the user, and what becomes of it. The user decides in Kiwi's own window. The browser
 * can stop the service worker at any moment, so everything is in memory, and no step relies on the one before it having
 * been finished.
 */
export function questions(needs: QuestionNeeds, sourceOf: (asker: Asker) => Source) {
  const { storage, connections, windows, inTurn, now, requireOpen, update, sendDraft } = needs;

  async function look(): Promise<Here> {
    const view = await core.viewWallet(await requireOpen());
    return { view, networks: readPart(view, 'networks') };
  }
  /** `undefined` while the wallet is locked. */
  const lookIfOpen = (): Promise<Here | undefined> => look().catch(() => undefined);

  const recall = async () => (await storage.recall('requests')) ?? [];
  /** The answers that are on their way right now, by the ID of their request. */
  const underway = new Map<string | undefined, Promise<void>>();

  async function save(all: readonly SiteRequest[]): Promise<void> {
    const recent = all.filter(({ decided }) => !decided || now() - decided.at < KEEP_ANSWERS);
    await storage.remember('requests', recent);
    await windows.count(recent.filter(isWaiting).length);
    await storage.markChange();
  }

  const refusalOf = async (key: string) => (await storage.recall('refusals'))?.[key];

  // ---- Before the user decides

  /**
   * Whether somebody may open the window by themselves: only if the user has just used the page, and not after being
   * refused again and again. A page can pretend that the user has come back to it, so that needs the same check.
   */
  async function mayOpen(asker: Asker, isInUse: boolean): Promise<boolean> {
    const refusal = await refusalOf(sourceOf(asker).key);
    const isTiring = refusal && now() - refusal.at < INSISTENT && refusal.count >= PATIENCE;
    return isInUse && !isTiring;
  }

  /** Keeps a request until the user has decided, and opens the window for that. */
  async function wait(
    asker: Asker,
    id: string,
    wish: Wish,
    { isInUse, ...more }: { readonly isInUse: boolean } & Pick<SiteRequest, 'expiresAt' | 'hint'>,
  ): Promise<SiteReply | Later<SiteReply>> {
    const { key } = sourceOf(asker);
    const refusal = await refusalOf(key);
    if (refusal && refusal.ignoredUntil > now()) return saidNo();
    if (JSON.stringify(wish).length > MAX_WISH) {
      return refused(CODES.invalidParams, 'This is too long for anybody to read.');
    }
    const mayShow = await mayOpen(asker, isInUse);

    const all = await recall();
    const own = all.find((one) => sourceOf(one.asker).key === key && isWaiting(one));
    if (own) {
      const isSame = own.wish.kind === 'connect' && wish.kind === 'connect';
      if (!isSame || !isSamePage(own.asker, asker)) {
        const busy = refused(CODES.busy, 'The user has not decided about the last request yet.');
        return mayShow ? show(own, busy) : busy;
      }
      const joined = { ...own, ids: [...own.ids, id] };
      await save(all.map((request) => (request === own ? joined : request)));
      return mayShow ? show(joined, WAITING) : WAITING;
    }
    if (all.filter(isWaiting).length >= MAX_WAITING) {
      return refused(CODES.limit, 'Too many others are waiting.');
    }
    const request = { ids: [id], asker, wish, isInFront: false, ...more };
    await save([...all, request]);
    // Without a window, the number on Kiwi's icon still says that somebody is waiting.
    return mayShow ? show(request, WAITING) : WAITING;
  }

  /** Puts a request into the window, and the window in front of the user. */
  async function show({ ids }: SiteRequest, reply: SiteReply): Promise<Later<SiteReply>> {
    const all = await recall();
    await save(
      all.map((request) => (request.ids[0] === ids[0] ? { ...request, isInFront: true } : request)),
    );
    return new Later(async () => {
      await windows.show().catch(() => undefined);
      return reply;
    });
  }

  // ---- What the user decides

  async function findRequest(id: string): Promise<SiteRequest | undefined> {
    const request = (await recall()).find(({ ids }) => ids[0] === id);
    return request && isWaiting(request) ? request : undefined;
  }

  /** Stores a decision, then passes it on. If the browser stops in between, that happens later. */
  async function decide({ ids }: SiteRequest, answer: Answer): Promise<void> {
    const decided = { answer, at: now() };
    const all = await recall();
    const request = all.find((one) => one.ids[0] === ids[0]);
    if (!request || !isWaiting(request)) return;
    await save(all.map((one) => (one === request ? { ...one, decided } : one)));
    void deliver({ ...request, decided });
  }

  /**
   * Brings an answer to whoever has asked. This never fails. If they do not take the answer, it stays in memory: Kiwi
   * tries again after the next change, and a page asks by itself.
   */
  function deliver(request: SiteRequest): Promise<void> {
    const { decided } = request;
    if (!decided) return Promise.resolve();
    const [id] = request.ids;
    const running = underway.get(id);
    if (running) return running;
    const delivery = handOver(request, decided.answer)
      .catch(() => undefined)
      .finally(() => underway.delete(id));
    underway.set(id, delivery);
    return delivery;
  }

  /** Waits until somebody has their answer, or cannot take it right now. */
  async function arrival(id: string | undefined): Promise<null> {
    await underway.get(id);
    return null;
  }

  async function handOver(request: SiteRequest, answer: Answer): Promise<void> {
    if (!(await sourceOf(request.asker).handOver(request, answer))) return;
    await inTurn(async () => {
      const all = await recall();
      await save(all.filter((one) => one.ids[0] !== request.ids[0]));
    });
  }

  /** Whether a request has become pointless while it was waiting, and what its answer is then. */
  function settledAnswer(
    { asker, wish, expiresAt, approved }: SiteRequest,
    here: Here,
  ): Answer | undefined {
    // Its transaction is on the way, and whoever has asked has to hear about that one.
    if (approved !== undefined) return undefined;
    if (expiresAt !== undefined && expiresAt <= now()) return tooLate();
    return sourceOf(asker).settled(here, wish);
  }

  /** Answers what has become clear by itself. */
  async function settle(here: Here): Promise<void> {
    for (const request of (await recall()).filter(isWaiting)) {
      const answer = settledAnswer(request, here);
      if (answer) await decide(request, answer);
    }
  }

  /** What the window shows next, or `null` if nothing is left for it. */
  async function nextRequest(): Promise<SiteRequestView | null> {
    const here = await look();
    await settle(here);
    const [request, ...others] = (await recall()).filter(isInFront);
    if (!request) return null;
    const source = sourceOf(request.asker);
    const lastNo = (await refusalOf(source.key))?.at;
    return {
      ...viewRequest(request, here, source),
      more: others.length,
      isInsistent: lastNo !== undefined && now() - lastNo < INSISTENT,
    };
  }

  const requests: QuestionRequests = {
    async getSiteRequest() {
      const next = await nextRequest();
      if (next) return new Later(() => Promise.resolve(next));
      // The window would close now. But if the browser stopped Kiwi right after that, nobody would be left who starts it
      // again. So the window stays until everybody has their answers, and asks once more if it gets none itself.
      const decided = (await recall()).filter((request) => !isWaiting(request));
      return new Later(async () => {
        await Promise.all(decided.map(deliver));
        return inTurn(async () => {
          const another = await nextRequest();
          // Whoever asks from here on needs a new window, and is not refused because this one closes.
          if (!another) await storage.forget('window');
          return another;
        });
      });
    },

    async examineSiteRequest({ id }) {
      const request = await findRequest(id);
      const here = await look();
      if (!request || settledAnswer(request, here)) throw isOver();
      const { wish, asker } = request;
      const { view, networks } = here;
      const activity = readPart(view, 'activity');
      const placeOn = (chainId: number): Place => {
        const network = sdk.findNetwork(networks, chainId);
        return {
          network,
          ask: connections.to(network),
          tokens: sdk.listTokens(readPart(view, 'tokens'), chainId),
          people: [...view.accounts.map(({ address }) => address), ...sdk.recipientsOf(activity)],
        };
      };
      const reviewWith = (reviewId: string, findings: Findings) => ({ id: reviewId, ...findings });
      if (wish.kind === 'typed-data') {
        return new Later(async () =>
          reviewWith('', await examineSignature(placeOn(wish.chainId), wish.data, wish.account)),
        );
      }
      if (wish.kind !== 'transaction') throw isOver();
      const { chainId, call, account } = wish;
      const wantedBy = nameForActivity(sourceOf(asker).view(here, wish));
      return new Later(async () => {
        const nonce = sdk.nextNonce(activity, chainId, account);
        const { priced, token, names, findings } = await examineTransaction(
          placeOn(chainId),
          sdk.readCall(call),
          nonce,
        );
        return inTurn(async () => {
          // The wallet may have been locked since, or nobody waits any more.
          await requireOpen();
          if (!(await findRequest(id))) throw isOver();
          const draft = {
            id: crypto.randomUUID(),
            transaction: sdk.packTransaction(priced.transaction),
            token: token && plainToken(token),
            ...(names && { names }),
            ...wantedBy,
            question: id,
            createdAt: now(),
          };
          await storage.remember('siteDraft', draft);
          return reviewWith(draft.id, findings);
        });
      });
    },

    async acceptSiteRequest({ id, choice }) {
      const finished = new Later(() => arrival(id));
      const request = await findRequest(id);
      // Decided already. The answer got lost, because the browser can stop the service worker at any moment.
      if (!request) return finished;
      const { wish, asker } = request;
      const source = sourceOf(asker);
      const here = await look();
      const clear = settledAnswer(request, here);
      if (clear) {
        await decide(request, clear);
        return finished;
      }
      if (wish.kind === 'connect' || wish.kind === 'link') {
        const account = here.view.accounts.find(({ address }) => address === choice)?.address;
        if (!account) throw new ServiceError('bad-request', 'Choose one of your accounts.');
        await decide(request, await source.connect(here, wish, account));
        return finished;
      }

      switch (wish.kind) {
        case 'message': {
          const { account, message } = wish;
          const signature = await core.signMessage(await requireOpen(), account, toBytes(message));
          await decide(request, done(signature));
          break;
        }
        case 'typed-data': {
          // wallet-core refuses data for another network than the one that was asked about.
          const { account, data, chainId } = wish;
          const wallet = await requireOpen();
          await decide(request, done(await core.signTypedData(wallet, account, data, chainId)));
          break;
        }
        case 'switch-network':
          await source.useNetwork(wish.chainId);
          await decide(request, done(null));
          break;
        case 'add-network': {
          const { network } = wish;
          // Nobody has talked to this server so far. A website must not be able to make Kiwi do that.
          return new Later(async () => {
            const chainId = await connections.identify(network.server);
            if (chainId !== network.chainId) {
              throw new sdk.NetworkError('server-chain', 'This server is on another network.');
            }
            await inTurn(async () => {
              // The user may have closed the window in the meantime, which means no.
              if (!(await findRequest(id))) throw isOver();
              await update((wallet) =>
                changePart(wallet, 'networks', (networks) => {
                  const isThere = sdk.listNetworks(networks).some((one) => one.chainId === chainId);
                  // The wallet itself stays where it is. Only whoever has asked uses the new network.
                  const { selected } = networks;
                  return isThere ? networks : { ...sdk.addNetwork(networks, network), selected };
                }),
              );
              await source.useNetwork(chainId);
              await decide(request, done(null));
              await source.noteYes();
            });
            return arrival(id);
          });
        }
        case 'transaction': {
          // What gets signed has to be what was asked here.
          const draft = await storage.recall('siteDraft');
          if (draft && draft.question !== id) throw isOver();
          // From here on, closing the window no longer means no.
          await noteApproval(id, choice);
          try {
            const { rest } = await finishSending(request, choice, wish.chainId);
            await source.noteYes();
            return new Later(() => rest);
          } catch (error) {
            await noteApproval(id, undefined);
            throw error;
          }
        }
      }
      await source.noteYes();
      return finished;
    },

    async rejectSiteRequest({ id, isIgnored }) {
      const request = await findRequest(id);
      // Too late for a transaction that is on its way. Whoever has asked has to hear about that one.
      if (request && request.approved === undefined) await sayNo(request, isIgnored);
      return null;
    },
    async showSiteRequest() {
      const all = await recall();
      if (!all.some(isWaiting)) return null;
      // The user wants to see all of them, also those of pages that nobody is looking at.
      await save(all.map((request) => ({ ...request, isInFront: true })));
      await windows.show();
      return null;
    },
  };

  /** Sends what the user has approved, and says so. Signing happens right away, and the rest takes a while. */
  async function finishSending(request: SiteRequest, approval: string, chainId: number) {
    const sending = await sendDraft('siteDraft', approval, chainId);
    const finish = async () => {
      const { hash, isRefused } = await sending.run(inTurn);
      const failure = refused(CODES.failed, 'The network did not take this transaction.');
      await inTurn(() => decide(request, isRefused ? failure : done(hash)));
      return arrival(request.ids[0]);
    };
    return { rest: finish() };
  }

  async function noteApproval(id: string, approved: string | undefined): Promise<void> {
    const all = (await recall()).map((request): SiteRequest => {
      if (request.ids[0] !== id) return request;
      const rest = Object.fromEntries(
        Object.entries(request).filter(([name]) => name !== 'approved'),
      ) as unknown as SiteRequest;
      return approved === undefined ? rest : { ...rest, approved };
    });
    await storage.remember('requests', all);
  }

  async function sayNo(request: SiteRequest, isIgnored: boolean): Promise<void> {
    const { key } = sourceOf(request.asker);
    const refusals = (await storage.recall('refusals')) ?? {};
    const last = refusals[key];
    const count = last && now() - last.at < INSISTENT ? last.count + 1 : 1;
    const refusal = { at: now(), count, ignoredUntil: isIgnored ? now() + IGNORE_FOR : 0 };
    await storage.remember('refusals', { ...refusals, [key]: refusal });
    await decide(request, saidNo());
  }

  return {
    requests,
    look,
    lookIfOpen,
    mayOpen,
    wait,
    show,
    settle,
    /** Finds a request by any of its IDs. */
    find: async (id: string) => (await recall()).find(({ ids }) => ids.includes(id)),
    /** Forgets what nobody waits for any more, and does not answer it. */
    async drop(isPointless: (asker: Asker) => boolean): Promise<void> {
      const all = await recall();
      const left = all.filter(
        ({ asker, approved }) => !isPointless(asker) || approved !== undefined,
      );
      if (left.length < all.length) await save(left);
    },
    /** Answers that got stuck, because the browser stopped the service worker at that very moment. */
    async deliverAll(): Promise<void> {
      await Promise.all((await recall()).map(deliver));
    },
    /** Who has been waiting longest. Nothing is known about apps while the wallet is locked. */
    async waiting(): Promise<AskerView | null> {
      const all = await recall();
      const first = all.find(isInFront) ?? all.find(isWaiting);
      if (!first) return null;
      if (!('topic' in first.asker)) return { kind: 'site', origin: first.asker.origin };
      const here = await lookIfOpen();
      return here
        ? sourceOf(first.asker).view(here, first.wish)
        : { kind: 'app', name: '', origin: null };
    },
    /** Closing the window where the user decides means no to everything that waits there. */
    async windowClosed(window: number): Promise<void> {
      if ((await storage.recall('window')) !== window) return;
      await storage.forget('window');
      const waiting = (await recall()).filter(isInFront);
      const here = await lookIfOpen();
      const activity = here && readPart(here.view, 'activity');
      for (const request of waiting) {
        const { approved } = request;
        // The user has already said yes, and the activity knows whether Kiwi got as far as signing it.
        const sent = activity?.find(({ approval }) => approval === approved);
        if (sent) {
          const { rest } = await finishSending(request, sent.approval, sent.chainId);
          rest.catch(() => undefined);
        } else if (approved !== undefined && !activity) await decide(request, unclear());
        else await sayNo(request, false);
      }
    },
  };
}

const isSamePage = (one: Asker, other: Asker) =>
  'document' in one && 'document' in other && one.document === other.document;

/** Who wanted a transaction, for the activity. */
const nameForActivity = (asker: AskerView) =>
  asker.kind === 'site'
    ? { site: asker.origin }
    : { site: asker.origin ?? asker.name, isClaimed: true as const };

function viewRequest(
  { ids: [id = ''], wish, hint }: SiteRequest,
  here: Here,
  source: Source,
): Omit<SiteRequestView, 'more' | 'isInsistent'> {
  const { view, networks } = here;
  const nameOf = (chainId: number) => {
    const { name, isTest } = sdk.findNetwork(networks, chainId);
    return { chainId, name, isTest };
  };
  const allowed = source.allowed(here);
  const chainId = allowed?.chainId ?? networks.selected;
  const account = allowed?.account ?? view.selected;
  const asker = source.view(here, wish);
  return {
    id,
    asker,
    account,
    network: { chainId, name: nameOf(chainId).name },
    cautions: hint ? compareHint(asker.origin, hint) : [],
    wish: viewWish(),
  };

  function viewWish(): SiteWish {
    switch (wish.kind) {
      case 'connect':
        return { kind: 'connect', cautions: asker.origin === null ? [] : checkName(asker.origin) };
      case 'link':
        return describeLink(wish.proposal, networks);
      case 'message':
        return describeMessage(wish.message, asker, wish.account);
      case 'typed-data':
        return describeTypedData(wish.data, chainId);
      case 'transaction':
        return { kind: 'transaction' };
      case 'switch-network':
        return { kind: 'switch-network', to: nameOf(wish.chainId) };
      case 'add-network':
        return { kind: 'add-network', network: wish.network };
    }
  }
}
