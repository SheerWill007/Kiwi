import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as core from '@kiwi-wallet/wallet-core';

import { type Answer, CODES, type SiteMessage, type SiteReply } from '../page/wire.ts';
import type { SiteRequestView, SiteView, SiteWish } from '../protocol.ts';
import { type Handlers, type InTurn, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import type { KnownPage, SitePage, SiteRequest, Wish } from './site-memory.ts';
import { checkName, describeMessage, describeTypedData, toBytes } from './site-messages.ts';
import {
  asksUser,
  notAllowed,
  readWish,
  requireOnlyAccounts,
  unsupported,
} from './site-methods.ts';
import { examinePermit, examineTransaction, type Findings, type Place } from './site-review.ts';
import { findSite, forgetSite, saveSite, type Site, type Sites } from './site-settings.ts';
import type { SiteWindows } from './site-windows.ts';
import type { WalletStorage } from './storage.ts';
import { type Outcome, plainToken } from './transfers.ts';

type SiteRequests = Pick<
  Handlers,
  | 'acceptSiteRequest'
  | 'disconnectAllSites'
  | 'disconnectSite'
  | 'examineSiteRequest'
  | 'getSiteInTab'
  | 'getSiteRequest'
  | 'getSites'
  | 'rejectSiteRequest'
  | 'setSiteAccount'
  | 'showSiteRequest'
>;

interface Needs {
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

type Asked = Extract<SiteMessage, { kind: 'ask' }>;

const MINUTE = 60_000;
/** The network that a website sees until it is connected. The one in use would tell something about the user. */
const DEFAULT_NETWORK = 1;
/** Far more websites than anybody could decide about. */
const MAX_WAITING = 20;
/** Longer than anybody could read. All of it has to fit into the memory that Chrome gives an extension. */
const MAX_WISH = 250_000;
/** How long an answer is kept for a page that cannot get it right now. */
const KEEP_ANSWERS = 10 * MINUTE;
/** A website that asks again this soon after a no is insistent, and the user can make it quiet. */
const INSISTENT = 10 * MINUTE;
/** After this many times no, an insistent website cannot open the window any more. */
const PATIENCE = 3;
const IGNORE_FOR = 60 * MINUTE;

const WAITING = { isWaiting: true } as const;
const done = (result: unknown): Answer => ({ result });
const refused = (code: number, message: string): Answer => ({ error: { code, message } });
const saidNo = () => refused(CODES.rejected, 'The user said no.');
const unclear = () =>
  refused(CODES.failed, 'Kiwi was locked. Its activity says whether this was sent.');

const isWaiting = ({ decided }: SiteRequest) => decided === undefined;
const isInFront = (request: SiteRequest) => isWaiting(request) && request.isInFront;
const toHex = (chainId: number) => `0x${chainId.toString(16)}`;

/**
 * Everything between websites and the wallet. A website can ask, and gets an answer right away if there is nothing to
 * decide. Everything else waits in memory until the user decides in Kiwi's own window. The browser can stop the
 * service worker at any moment, so no step relies on the one before it having been finished.
 */
export function siteRequests(needs: Needs) {
  const { storage, connections, windows, inTurn, now, requireOpen, update, sendDraft } = needs;

  // ---- What Kiwi knows

  async function look() {
    const view = await core.viewWallet(await requireOpen());
    return {
      view,
      networks: readPart(view, 'networks'),
      sites: readPart(view, 'sites'),
    };
  }
  type Here = Awaited<ReturnType<typeof look>>;
  /** `undefined` while the wallet is locked. A website then sees the same as if it had never been connected. */
  const lookIfOpen = (): Promise<Here | undefined> => look().catch(() => undefined);

  /** What the user has allowed a website, as far as it still makes sense. */
  function siteAt({ view, networks, sites }: Here, origin: string): Site | undefined {
    const site = findSite(sites, origin);
    if (!site || !view.accounts.some(({ address }) => address === site.account)) return undefined;
    const hasNetwork = sdk.listNetworks(networks).some(({ chainId }) => chainId === site.chainId);
    return hasNetwork ? site : { ...site, chainId: DEFAULT_NETWORK };
  }

  const changeSites = (change: (sites: Sites) => Sites) =>
    update((wallet) => changePart(wallet, 'sites', change));

  const recallRequests = async () => (await storage.recall('requests')) ?? [];
  /** The answers that are on their way right now, by the ID of their request. */
  const underway = new Map<string | undefined, Promise<void>>();

  async function saveRequests(all: readonly SiteRequest[]): Promise<void> {
    const recent = all.filter(({ decided }) => !decided || now() - decided.at < KEEP_ANSWERS);
    await storage.remember('requests', recent);
    await windows.count(recent.filter(isWaiting).length);
    await storage.markChange();
  }

  /** Remembers a page, so that it hears about changes. Returns the network that it sees. */
  async function notePage(page: SitePage, site: Site | undefined, isOpen: boolean) {
    const pages = (await storage.recall('pages')) ?? {};
    const known = pages[String(page.tab)];
    const isSame = known?.document === page.document;
    // While the wallet is locked, nobody can say which network it was. The page keeps the one that it knows.
    const chainId = isOpen
      ? (site?.chainId ?? DEFAULT_NETWORK)
      : isSame
        ? known.chainId
        : DEFAULT_NETWORK;
    if (!isSame || known.chainId !== chainId) {
      const next: KnownPage = { ...page, chainId };
      await storage.remember('pages', { ...pages, [String(page.tab)]: next });
    }
    return chainId;
  }

  // ---- What websites ask

  async function answer(page: SitePage, asked: Asked): Promise<SiteReply | Later<SiteReply>> {
    const { id, method } = asked;
    // The relay asks again if it got no answer. Kiwi may have been stopped before its window was there.
    const known = await findOwn(page, id);
    if (known?.decided) return known.decided.answer;
    if (known) return (await mayOpen(page, asked.isInUse)) ? show(known, WAITING) : WAITING;

    const here = await lookIfOpen();
    const site = here && siteAt(here, page.origin);
    const chainId = await notePage(page, site, here !== undefined);
    const params = Array.isArray(asked.params) ? (asked.params as unknown[]) : [asked.params];

    switch (method) {
      case 'eth_accounts':
        return done(site ? [site.account] : []);
      case 'eth_chainId':
        return done(toHex(chainId));
      case 'net_version':
        return done(String(chainId));
      case 'web3_clientVersion':
        return done('Kiwi Wallet');
      case 'wallet_getPermissions':
        return done(site ? permissionsOf(page.origin, site) : []);
      case 'eth_requestAccounts':
        if (site) return done([site.account]);
        return wait(page, asked, { kind: 'connect', answer: 'accounts' });
      case 'wallet_requestPermissions':
        requireOnlyAccounts(params);
        return wait(page, asked, { kind: 'connect', answer: 'permissions' });
    }

    const isRevocation = method === 'wallet_revokePermissions';
    if (!isRevocation && !asksUser(method) && !sdk.isRead(method)) throw unsupported(method);
    if (!here || !site) throw notAllowed();
    if (isRevocation) {
      requireOnlyAccounts(params);
      await changeSites((sites) => forgetSite(sites, page.origin));
      return done(null);
    }
    if (sdk.isRead(method)) {
      const ask = connections.to(sdk.findNetwork(here.networks, site.chainId));
      return new Later(async () => done(await sdk.readFor(ask, method, params)));
    }
    const wish = readWish(method, params, site, here.networks);
    return wish ? wait(page, asked, wish) : done(null);
  }

  /** A request of this very page. Nobody else gets its answer. */
  const findOwn = async ({ document }: SitePage, id: string) =>
    (await recallRequests()).find(
      ({ ids, page }) => page.document === document && ids.includes(id),
    );

  /**
   * Whether a page may open the window by itself: only if somebody has used it, and not if its website has been refused
   * again and again. A page can pretend that the user has just come back to it, so that needs the same check.
   */
  async function mayOpen({ origin }: SitePage, isInUse: boolean): Promise<boolean> {
    const refusal = (await storage.recall('refusals'))?.[origin];
    const isTiring = refusal && now() - refusal.at < INSISTENT && refusal.count >= PATIENCE;
    return isInUse && !isTiring;
  }

  /** Keeps a request until the user has decided, and opens the window for that. */
  async function wait(page: SitePage, { id, isInUse }: Asked, wish: Wish) {
    const { origin, document } = page;
    const refusal = (await storage.recall('refusals'))?.[origin];
    if (refusal && refusal.ignoredUntil > now()) return saidNo();
    if (JSON.stringify(wish).length > MAX_WISH) {
      return refused(CODES.invalidParams, 'This is too long for anybody to read.');
    }
    const mayShow = await mayOpen(page, isInUse);

    const all = await recallRequests();
    const own = all.find((request) => request.page.origin === origin && isWaiting(request));
    if (own) {
      const isSame = own.wish.kind === 'connect' && wish.kind === 'connect';
      if (!isSame || own.page.document !== document) {
        const busy = refused(CODES.busy, 'The user has not decided about the last request yet.');
        return mayShow ? show(own, busy) : busy;
      }
      const joined = { ...own, ids: [...own.ids, id] };
      await saveRequests(all.map((request) => (request === own ? joined : request)));
      return mayShow ? show(joined, WAITING) : WAITING;
    }
    if (all.filter(isWaiting).length >= MAX_WAITING) {
      return refused(CODES.limit, 'Too many websites are waiting.');
    }
    const request = { ids: [id], page, wish, isInFront: false };
    await saveRequests([...all, request]);
    // Without a window, the number on Kiwi's icon still says that somebody is waiting.
    return mayShow ? show(request, WAITING) : WAITING;
  }

  /** Puts a request into the window, and the window in front of the user. */
  async function show({ ids }: SiteRequest, reply: SiteReply): Promise<Later<SiteReply>> {
    const all = await recallRequests();
    await saveRequests(
      all.map((request) => (request.ids[0] === ids[0] ? { ...request, isInFront: true } : request)),
    );
    return new Later(async () => {
      await windows.show().catch(() => undefined);
      return reply;
    });
  }

  // ---- What the user decides

  async function findRequest(id: string): Promise<SiteRequest | undefined> {
    const request = (await recallRequests()).find(({ ids }) => ids[0] === id);
    return request && isWaiting(request) ? request : undefined;
  }

  /** Stores a decision, then tells the page. If the browser stops in between, the page asks again later. */
  async function decide({ ids }: SiteRequest, answer: Answer): Promise<void> {
    const decided = { answer, at: now() };
    const all = await recallRequests();
    const request = all.find((one) => one.ids[0] === ids[0]);
    if (!request || !isWaiting(request)) return;
    await saveRequests(all.map((one) => (one === request ? { ...one, decided } : one)));
    void deliver({ ...request, decided });
  }

  /**
   * Brings an answer to its page. This never fails. If the page does not take the answer, it stays in memory: Kiwi tries
   * again after the next change, and the page asks by itself.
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

  /** Waits until a website has its answer, or cannot take it right now. */
  async function arrival(id: string | undefined): Promise<null> {
    await underway.get(id);
    return null;
  }

  async function handOver({ ids, page }: SiteRequest, answer: Answer): Promise<void> {
    // What has changed comes first, so that a website finds it in place when it gets its answer.
    const here = await lookIfOpen();
    const known = await inTurn(() => updatePages(here));
    const own = known.find((one) => one.document === page.document);
    // Whoever does not hear that will not hear the answer either.
    if (own && !(await tellPage(own, here))) return;
    const got = await Promise.all(ids.map((id) => windows.push(page, { id, ...answer })));
    if (!got.every(Boolean)) return;
    await inTurn(async () => {
      const all = await recallRequests();
      await saveRequests(all.filter((one) => one.ids[0] !== ids[0]));
    });
  }

  /** Whether a request has become pointless while it was waiting, and what its answer is then. */
  function settledAnswer({ page, wish }: SiteRequest, here: Here): Answer | undefined {
    const site = siteAt(here, page.origin);
    if (wish.kind === 'connect') {
      return site && wish.answer === 'accounts' ? done([site.account]) : undefined;
    }
    if (!site || ('account' in wish && wish.account !== site.account)) {
      return refused(CODES.unauthorized, 'The user no longer allows this.');
    }
    if (wish.kind === 'switch-network') {
      return wish.chainId === site.chainId ? done(null) : undefined;
    }
    const isElsewhere = 'chainId' in wish && wish.chainId !== site.chainId;
    return isElsewhere
      ? refused(CODES.unauthorized, 'The website now uses another network.')
      : undefined;
  }

  /** Answers what has become clear by itself. */
  async function settle(here: Here): Promise<void> {
    for (const request of (await recallRequests()).filter(isWaiting)) {
      const answer = settledAnswer(request, here);
      if (answer) await decide(request, answer);
    }
  }

  /** What the window shows next, or `null` if nothing is left for it. */
  async function nextRequest(): Promise<SiteRequestView | null> {
    const here = await look();
    await settle(here);
    const [request, ...others] = (await recallRequests()).filter(isInFront);
    if (!request) return null;
    const { origin } = request.page;
    const lastNo = (await storage.recall('refusals'))?.[origin]?.at;
    return {
      ...viewRequest(request, here, siteAt(here, origin)),
      more: others.length,
      isInsistent: lastNo !== undefined && now() - lastNo < INSISTENT,
    };
  }

  const requests: SiteRequests = {
    async getSiteRequest() {
      const next = await nextRequest();
      if (next) return new Later(() => Promise.resolve(next));
      // The window would close now. But if the browser stopped Kiwi right after that, nobody would be left who starts it
      // again. So the window stays until all websites have their answers, and asks once more if it gets none itself.
      const decided = (await recallRequests()).filter((request) => !isWaiting(request));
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
      const site = request && siteAt(here, request.page.origin);
      if (!request || !site) throw isOver();
      const { wish, page } = request;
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
          reviewWith('', await examinePermit(placeOn(site.chainId), wish.data)),
        );
      }
      if (wish.kind !== 'transaction') throw isOver();
      const { chainId, call, account } = wish;
      return new Later(async () => {
        const nonce = sdk.nextNonce(activity, chainId, account);
        const { priced, token, names, findings } = await examineTransaction(
          placeOn(chainId),
          sdk.readCall(call),
          nonce,
        );
        return inTurn(async () => {
          // The wallet may have been locked since, or the page may be gone.
          await requireOpen();
          if (!(await findRequest(id))) throw isOver();
          const draft = {
            id: crypto.randomUUID(),
            transaction: sdk.packTransaction(priced.transaction),
            token: token && plainToken(token),
            ...(names && { names }),
            site: page.origin,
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
      const { wish, page } = request;
      const { origin } = page;
      const here = await look();
      const clear = settledAnswer(request, here);
      if (clear) {
        await decide(request, clear);
        return finished;
      }
      const site = siteAt(here, origin);

      if (wish.kind === 'connect') {
        const account = here.view.accounts.find(({ address }) => address === choice)?.address;
        if (!account) throw new ServiceError('bad-request', 'Choose one of your accounts.');
        const chainId = site?.chainId ?? here.networks.selected;
        const connected = { account, chainId, connectedAt: now() };
        await changeSites((sites) => saveSite(sites, origin, connected));
        const isList = wish.answer === 'accounts';
        await decide(request, done(isList ? [account] : permissionsOf(origin, connected)));
        return finished;
      }
      if (!site) throw isOver();
      const useNetwork = (chainId: number) =>
        changeSites((sites) => saveSite(sites, origin, { ...site, chainId }));

      switch (wish.kind) {
        case 'message': {
          const { account, message } = wish;
          const signature = await core.signMessage(await requireOpen(), account, toBytes(message));
          await decide(request, done(signature));
          return finished;
        }
        case 'typed-data': {
          // wallet-core refuses data for another network than the one that the website uses.
          const { account, data } = wish;
          const wallet = await requireOpen();
          const signature = await core.signTypedData(wallet, account, data, site.chainId);
          await decide(request, done(signature));
          return finished;
        }
        case 'switch-network':
          await useNetwork(wish.chainId);
          await decide(request, done(null));
          return finished;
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
                  // The wallet itself stays where it is. Only the website uses the new network.
                  const { selected } = networks;
                  return isThere ? networks : { ...sdk.addNetwork(networks, network), selected };
                }),
              );
              await useNetwork(chainId);
              await decide(request, done(null));
            });
            return arrival(id);
          });
        }
        case 'transaction': {
          // What gets signed has to be what this website asked for.
          const draft = await storage.recall('siteDraft');
          if (draft && draft.site !== origin) throw isOver();
          // From here on, closing the window no longer means no.
          await noteApproval(id, choice);
          try {
            const { rest } = await finishSending(request, choice, site.chainId);
            return new Later(() => rest);
          } catch (error) {
            await noteApproval(id, undefined);
            throw error;
          }
        }
      }
    },

    async rejectSiteRequest({ id, isIgnored }) {
      const request = await findRequest(id);
      // Too late for a transaction that is on its way. The website has to hear about that one.
      if (request && request.approved === undefined) await sayNo(request, isIgnored);
      return null;
    },
    async showSiteRequest() {
      const all = await recallRequests();
      if (!all.some(isWaiting)) return null;
      // The user wants to see all of them, also those of pages that nobody is looking at.
      await saveRequests(all.map((request) => ({ ...request, isInFront: true })));
      await windows.show();
      return null;
    },

    async getSites() {
      const here = await look();
      return Object.keys(here.sites)
        .flatMap((origin) => viewSite(here, origin) ?? [])
        .sort((one, other) => other.connectedAt - one.connectedAt);
    },
    async getSiteInTab({ tab }) {
      const page = (await storage.recall('pages'))?.[String(tab)];
      const here = await look();
      // Only the page itself can say that it is still there, and not another website in the same tab.
      if (!page || !(await tellPage(page, here))) return null;
      return { origin: page.origin, site: viewSite(here, page.origin) };
    },
    async setSiteAccount({ origin, address }) {
      const { view, sites } = await look();
      const account = view.accounts.find((one) => one.address === address)?.address;
      const site = findSite(sites, origin);
      if (!account || !site) throw new ServiceError('bad-request', 'This is not connected.');
      return changeSites((all) => saveSite(all, origin, { ...site, account }));
    },
    disconnectSite: ({ origin }) => changeSites((sites) => forgetSite(sites, origin)),
    disconnectAllSites: () => changeSites(() => ({})),
  };

  /** Sends what the user has approved, and tells the website. Signing happens right away, and the rest takes a while. */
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
    const all = (await recallRequests()).map((request): SiteRequest => {
      if (request.ids[0] !== id) return request;
      const { ids, page, wish, isInFront: inFront } = request;
      const rest = { ids, page, wish, isInFront: inFront };
      return approved === undefined ? rest : { ...rest, approved };
    });
    await storage.remember('requests', all);
  }

  function viewSite(here: Here, origin: string): SiteView | null {
    const site = siteAt(here, origin);
    if (!site) return null;
    return { origin, ...site, network: sdk.findNetwork(here.networks, site.chainId).name };
  }

  async function sayNo(request: SiteRequest, isIgnored: boolean): Promise<void> {
    const { origin } = request.page;
    const refusals = (await storage.recall('refusals')) ?? {};
    const last = refusals[origin];
    const count = last && now() - last.at < INSISTENT ? last.count + 1 : 1;
    const refusal = { at: now(), count, ignoredUntil: isIgnored ? now() + IGNORE_FOR : 0 };
    await storage.remember('refusals', { ...refusals, [origin]: refusal });
    await decide(request, saidNo());
  }

  // ---- What changes without anybody asking

  /** Tells a page what it may see now. The relay passes on only what is new for the page. */
  async function tellPage({ chainId, ...page }: KnownPage, here: Here | undefined) {
    const site = here && siteAt(here, page.origin);
    const gotIt = await Promise.all([
      windows.push(page, { event: 'chainChanged', value: toHex(chainId) }),
      windows.push(page, { event: 'accountsChanged', value: site ? [site.account] : [] }),
    ]);
    return gotIt.includes(true);
  }

  /**
   * All pages with the networks that they use now. While the wallet is locked, a page sees no account, but its network
   * stays the same: websites like to start over when it changes.
   */
  async function updatePages(here: Here | undefined): Promise<readonly KnownPage[]> {
    const before = (await storage.recall('pages')) ?? {};
    if (!here) return Object.values(before);
    const pages = Object.fromEntries(
      Object.entries(before).map(([tab, page]) => [
        tab,
        { ...page, chainId: siteAt(here, page.origin)?.chainId ?? DEFAULT_NETWORK },
      ]),
    );
    if (JSON.stringify(pages) !== JSON.stringify(before)) await storage.remember('pages', pages);
    return Object.values(pages);
  }

  /** Something may have changed: an account, a network, a permission, or the lock. */
  async function refreshSites(): Promise<void> {
    if (!(await storage.recall('pages'))) return;
    // Answers that got stuck, because the browser stopped the service worker at that very moment.
    for (const request of await recallRequests()) void deliver(request);
    const { here, pages } = await inTurn(async () => {
      const found = await lookIfOpen();
      if (found) await settle(found);
      return { here: found, pages: await updatePages(found) };
    });
    const gone = await Promise.all(
      pages.map(async (page) => ((await tellPage(page, here)) ? [] : [page.document])),
    );
    const documents = gone.flat();
    if (documents.length === 0) return;
    await inTurn(async () => {
      const known = Object.entries((await storage.recall('pages')) ?? {});
      const left = known.filter(([, { document }]) => !documents.includes(document));
      await storage.remember('pages', Object.fromEntries(left));
    });
  }

  return {
    requests,
    refreshSites,
    /** Answers a website. Errors are for the listener, which knows how to say them. */
    async answerSite(page: SitePage, message: SiteMessage): Promise<SiteReply | Later<SiteReply>> {
      if (message.kind === 'ask') return answer(page, message);
      if (message.kind === 'leave') {
        const all = await recallRequests();
        const isPointless = (request: SiteRequest) =>
          request.page.document === page.document && request.approved === undefined;
        const left = all.filter((request) => !isPointless(request));
        if (left.length < all.length) await saveRequests(left);
        return done(null);
      }
      const request = await findOwn(page, message.id);
      if (!request) return refused(CODES.failed, 'Kiwi no longer knows this. Please try again.');
      if (request.decided) return request.decided.answer;
      // The user has come back to a page that was waiting quietly.
      const isNew = !request.isInFront && (await mayOpen(page, message.isInUse));
      return isNew ? show(request, WAITING) : WAITING;
    },
    /** The website that has been waiting longest. */
    async waitingSite(): Promise<string | null> {
      const all = await recallRequests();
      return (all.find(isInFront) ?? all.find(isWaiting))?.page.origin ?? null;
    },
    /** Closing the window where the user decides means no to everything that waits there. */
    async windowClosed(window: number): Promise<void> {
      if ((await storage.recall('window')) !== window) return;
      await storage.forget('window');
      const waiting = (await recallRequests()).filter(isInFront);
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

const isOver = () => new ServiceError('expired', 'The website is no longer waiting for this.');

/** What a website gets if it asks for permissions as in EIP-2255. */
const permissionsOf = (origin: string, { account, connectedAt }: Site) => [
  {
    invoker: origin,
    parentCapability: 'eth_accounts',
    caveats: [{ type: 'restrictReturnedAccounts', value: [account] }],
    date: connectedAt,
  },
];

function viewRequest(
  { ids: [id = ''], page: { origin }, wish }: SiteRequest,
  { view, networks }: { view: core.WalletView; networks: sdk.NetworkSettings },
  site: Site | undefined,
): Omit<SiteRequestView, 'more' | 'isInsistent'> {
  const nameOf = (chainId: number) => {
    const { name, isTest } = sdk.findNetwork(networks, chainId);
    return { chainId, name, isTest };
  };
  const chainId = site?.chainId ?? networks.selected;
  const { name } = nameOf(chainId);
  const account = site?.account ?? view.selected;
  return {
    id,
    origin,
    account,
    network: { chainId, name },
    wish: viewWish(),
  };

  function viewWish(): SiteWish {
    switch (wish.kind) {
      case 'connect':
        return { kind: 'connect', cautions: checkName(origin) };
      case 'message':
        return describeMessage(wish.message, origin, wish.account);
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
