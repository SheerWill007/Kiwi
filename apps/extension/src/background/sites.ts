import * as sdk from '@kiwi-wallet/blockchain-sdk';

import { type Answer, CODES, type SiteMessage, type SiteReply } from '../page/wire.ts';
import type { SiteView } from '../protocol.ts';
import {
  done,
  type Here,
  type QuestionNeeds,
  type Questions,
  refused,
  type Source,
  WAITING,
} from './questions.ts';
import { type Handlers, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import type { KnownPage, SitePage, SiteRequest, Wish } from './site-memory.ts';
import {
  asksUser,
  notAllowed,
  readWish,
  requireOnlyAccounts,
  unsupported,
} from './site-methods.ts';
import { findSite, forgetSite, saveSite, type Site, type Sites } from './site-settings.ts';

type SiteRequests = Pick<
  Handlers,
  'disconnectAllSites' | 'disconnectSite' | 'getSiteInTab' | 'getSites' | 'setSiteAccount'
>;

type Asked = Extract<SiteMessage, { kind: 'ask' }>;

/** The network that a website sees until it is connected. The one in use would tell something about the user. */
const DEFAULT_NETWORK = 1;

const toHex = (chainId: number) => `0x${chainId.toString(16)}`;

/**
 * Everything between websites in this browser and the wallet. A website can ask, and gets an answer right away if there
 * is nothing to decide. Everything else goes to the questions for the user.
 */
export function siteRequests(needs: QuestionNeeds, queue: Questions) {
  const { storage, connections, windows, inTurn, now, update } = needs;
  const { look, lookIfOpen } = queue;

  // ---- What Kiwi knows

  /** What the user has allowed a website, as far as it still makes sense. */
  function siteAt({ view, networks }: Here, origin: string): Site | undefined {
    const site = findSite(readPart(view, 'sites'), origin);
    if (!site || !view.accounts.some(({ address }) => address === site.account)) return undefined;
    const hasNetwork = sdk.listNetworks(networks).some(({ chainId }) => chainId === site.chainId);
    return hasNetwork ? site : { ...site, chainId: DEFAULT_NETWORK };
  }

  const changeSites = (change: (sites: Sites) => Sites) =>
    update((wallet) => changePart(wallet, 'sites', change));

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
    const { id, method, isInUse } = asked;
    // The relay asks again if it got no answer. Kiwi may have been stopped before its window was there.
    const known = await findOwn(page, id);
    if (known?.decided) return known.decided.answer;
    if (known) return (await queue.mayOpen(page, isInUse)) ? queue.show(known, WAITING) : WAITING;

    const here = await lookIfOpen();
    const site = here && siteAt(here, page.origin);
    const chainId = await notePage(page, site, here !== undefined);
    const params = Array.isArray(asked.params) ? (asked.params as unknown[]) : [asked.params];
    const wait = (wish: Wish) => queue.wait(page, id, wish, { isInUse });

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
        return wait({ kind: 'connect', answer: 'accounts' });
      case 'wallet_requestPermissions':
        requireOnlyAccounts(params);
        return wait({ kind: 'connect', answer: 'permissions' });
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
    return wish ? wait(wish) : done(null);
  }

  /** A request of this very page. Nobody else gets its answer. */
  async function findOwn({ document }: SitePage, id: string): Promise<SiteRequest | undefined> {
    const request = await queue.find(id);
    const isOwn = request && 'document' in request.asker && request.asker.document === document;
    return isOwn ? request : undefined;
  }

  /** What differs for a website when the user decides. */
  const sourceOf = (page: SitePage): Source => ({
    key: page.origin,
    allowed: (here) => siteAt(here, page.origin),
    settled(here, wish) {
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
    },
    async connect(here, wish, account) {
      const { origin } = page;
      const chainId = siteAt(here, origin)?.chainId ?? here.networks.selected;
      const connected = { account, chainId, connectedAt: now() };
      await changeSites((sites) => saveSite(sites, origin, connected));
      const isList = wish.kind === 'connect' && wish.answer === 'accounts';
      return done(isList ? [account] : permissionsOf(origin, connected));
    },
    useNetwork: (chainId) =>
      changeSites((sites) => {
        const site = findSite(sites, page.origin);
        return site ? saveSite(sites, page.origin, { ...site, chainId }) : sites;
      }),
    // A website stays connected until the user changes that.
    noteYes: () => Promise.resolve(),
    handOver: ({ ids }, result) => handOver(page, ids, result),
    view: () => ({ kind: 'site', origin: page.origin }),
  });

  async function handOver(page: SitePage, ids: readonly string[], answer: Answer) {
    // What has changed comes first, so that a website finds it in place when it gets its answer.
    const here = await lookIfOpen();
    const known = await inTurn(() => updatePages(here));
    const own = known.find((one) => one.document === page.document);
    // Whoever does not hear that will not hear the answer either.
    if (own && !(await tellPage(own, here))) return false;
    const got = await Promise.all(ids.map((id) => windows.push(page, { id, ...answer })));
    return got.every(Boolean);
  }

  const requests: SiteRequests = {
    async getSites() {
      const here = await look();
      return Object.keys(readPart(here.view, 'sites'))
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
      const { view } = await look();
      const account = view.accounts.find((one) => one.address === address)?.address;
      const site = findSite(readPart(view, 'sites'), origin);
      if (!account || !site) throw new ServiceError('bad-request', 'This is not connected.');
      return changeSites((all) => saveSite(all, origin, { ...site, account }));
    },
    disconnectSite: ({ origin }) => changeSites((sites) => forgetSite(sites, origin)),
    disconnectAllSites: () => changeSites(() => ({})),
  };

  function viewSite(here: Here, origin: string): SiteView | null {
    const site = siteAt(here, origin);
    if (!site) return null;
    return { origin, ...site, network: sdk.findNetwork(here.networks, site.chainId).name };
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
    const { here, pages } = await inTurn(async () => {
      const found = await lookIfOpen();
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
    sourceOf,
    refreshSites,
    /** Answers a website. Errors are for the listener, which knows how to say them. */
    async answerSite(page: SitePage, message: SiteMessage): Promise<SiteReply | Later<SiteReply>> {
      if (message.kind === 'ask') return answer(page, message);
      if (message.kind === 'leave') {
        await queue.drop((asker) => 'document' in asker && asker.document === page.document);
        return done(null);
      }
      const request = await findOwn(page, message.id);
      if (!request) return refused(CODES.failed, 'Kiwi no longer knows this. Please try again.');
      if (request.decided) return request.decided.answer;
      // The user has come back to a page that was waiting quietly.
      const isNew = !request.isInFront && (await queue.mayOpen(page, message.isInUse));
      return isNew ? queue.show(request, WAITING) : WAITING;
    },
  };
}

/** What a website gets if it asks for permissions as in EIP-2255. */
const permissionsOf = (origin: string, { account, connectedAt }: Site) => [
  {
    invoker: origin,
    parentCapability: 'eth_accounts',
    caveats: [{ type: 'restrictReturnedAccounts', value: [account] }],
    date: connectedAt,
  },
];
