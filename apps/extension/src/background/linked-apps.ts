import * as sdk from '@kiwi-wallet/blockchain-sdk';
import * as wc from '@kiwi-wallet/walletconnect';

import { type Answer, CODES, type SiteReply } from '../page/wire.ts';
import { introduce, sharedNetworks } from './link-question.ts';
import { linkedLine, type Wanted } from './linked-line.ts';
import {
  changeApp,
  findApp,
  forgetApp,
  leaveApp,
  type LinkedApp,
  type LinkedSettings,
  MAX_APPS,
  NO_APPS,
  noteFarewell,
  saveApp,
} from './linked-settings.ts';
import {
  done,
  type Here,
  type QuestionNeeds,
  type Questions,
  refused,
  type Source,
  tooLate,
} from './questions.ts';
import { type Handlers, Later, ServiceError } from './requests.ts';
import { changePart, readPart } from './settings.ts';
import { toProblem } from './site-listener.ts';
import type { AppQuestion, OpenLink } from './site-memory.ts';
import { readWish } from './site-methods.ts';

type LinkedRequests = Pick<
  Handlers,
  'getLinkedApps' | 'linkApp' | 'setLinkedAppAccount' | 'unlinkApp'
>;

/** The way to WalletConnect's servers. Tests use a fake one. */
export interface WalletConnectWay {
  readonly open: (
    options: Pick<wc.RelayOptions, 'seed' | 'onMessage' | 'onEnd'>,
  ) => Promise<wc.Relay>;
  readonly loadHintKey: () => Promise<wc.HintKey>;
  /**
   * Whether somebody has to look after the connection from now on. The browser then calls `refresh` again and again,
   * also after it has stopped the service worker, because nobody else would notice that.
   */
  readonly keepWatch: (isNeeded: boolean) => void;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** WalletConnect allows no more. */
const WEEK = 7 * DAY;
/** An app waits this long to hear that it is connected. */
const FIRST_WORD = 5 * MINUTE;
/** An app that is there answers at once. */
const PATIENCE = 20_000;
/** More links than anybody follows at the same time. */
const MAX_LINKS = 5;
/** The beginning of an envelope is different for every message, because it is random. */
const MARK = 24;
const MAX_HEARD = 300;
/** A person cannot decide faster, so whoever says more does not talk to a person. */
const MAX_PER_MINUTE = 60;

/** How Kiwi introduces itself to apps. */
const KIWI: wc.WalletName = {
  name: 'Kiwi Wallet',
  description: 'A wallet in your browser',
  url: 'https://github.com/SheerWill007/Kiwi',
  icons: [],
};

/**
 * Apps that are not in this browser, and talk to Kiwi through WalletConnect. They may ask the same as a website, and the
 * user decides in the same window. What was decided is stored first, and the app hears about it afterwards. So nothing
 * gets lost if the browser stops the service worker in between.
 */
export function linkedApps(needs: QuestionNeeds, way: WalletConnectWay | null, queue: Questions) {
  const { storage, inTurn, now, update } = needs;
  const { look, lookIfOpen } = queue;

  // ---- What Kiwi knows

  const linkedIn = ({ view }: Here): LinkedSettings => readPart(view, 'linked');
  const changeLinked = (change: (linked: LinkedSettings) => LinkedSettings) =>
    update((wallet) => changePart(wallet, 'linked', change));

  /** The networks of an app that still exist. */
  function networksOf({ networks }: Here, { chainIds }: LinkedApp): number[] {
    const known = sdk.listNetworks(networks).map(({ chainId }) => chainId);
    return chainIds.filter((chainId) => known.includes(chainId));
  }

  const recallLinks = async (): Promise<readonly OpenLink[]> =>
    ((await storage.recall('links')) ?? []).filter(({ expiresAt }) => expiresAt > now());
  const findLink = async (topic: string) =>
    (await recallLinks()).find((link) => link.topic === topic);
  const forgetLink = (topic: string) =>
    inTurn(async () => {
      const links = await recallLinks();
      await storage.remember(
        'links',
        links.filter((link) => link.topic !== topic),
      );
    });

  let lastNumber = 0;
  /** A number for a message. Apps ignore one that is lower than the last. */
  const nextNumber = () => (lastNumber = Math.max(lastNumber + 1, now() * 1000));

  // ---- The connection

  const line = linkedLine({
    open: (options) =>
      way ? way.open(options) : Promise.reject(new Error('There is no WalletConnect here.')),
    onMessage: take,
  });

  /** Tidies up, and says on which lines somebody could still have something to say. */
  async function plan(): Promise<Wanted | null> {
    const here = await lookIfOpen();
    if (!here) return null;
    const before = linkedIn(here);
    let linked = before;
    for (const [topic, app] of Object.entries(before.apps)) {
      const isUnheard = app.told === null && app.connectedAt + FIRST_WORD <= now();
      const hasAccount = here.view.accounts.some(({ address }) => address === app.account);
      if (isUnheard || app.expiresAt <= now()) linked = forgetApp(linked, topic);
      else if (!hasAccount || networksOf(here, app).length === 0) {
        linked = leaveApp(linked, topic, now());
      }
    }
    // The relay keeps a goodbye for a day. After that, nobody waits for it any more.
    for (const [topic, { since }] of Object.entries(before.leaving)) {
      if (since + DAY <= now()) linked = noteFarewell(linked, topic);
    }
    // Without a name there is nobody that the relay could talk to. That is so after another wallet was made here.
    const links = linked.seed === '' ? [] : (await recallLinks()).map(({ topic }) => topic);
    const topics = [...Object.keys(linked.apps), ...Object.keys(linked.leaving), ...links];
    // Next time, the relay gets to know this wallet under another name.
    if (topics.length === 0) linked = NO_APPS;
    if (JSON.stringify(linked) !== JSON.stringify(before)) await changeLinked(() => linked);
    return { seed: before.seed, topics };
  }

  /** Tells apps what has changed for them. What an app has heard is stored after that, so it hears it at least once. */
  async function tellApps(): Promise<void> {
    const here = await lookIfOpen();
    if (!here) return;
    const { apps, leaving } = linkedIn(here);
    for (const [topic, { key }] of Object.entries(leaving)) {
      await line.say(wc.goodbye({ topic, key }, nextNumber()));
      await inTurn(() => changeLinked((linked) => noteFarewell(linked, topic)));
    }
    for (const [topic, app] of Object.entries(apps)) await tellApp(here, topic, app);
  }

  async function tellApp(here: Here, topic: string, app: LinkedApp): Promise<void> {
    const { key, publicKey, account, needs: wants, expiresAt, told } = app;
    const channel = { topic, key };
    const chainIds = networksOf(here, app);
    const agreement = { account, chainIds, needs: wants };
    const first = told?.first ?? nextNumber();
    const next = { account, chainIds, expiresAt, first };
    if (JSON.stringify(told) === JSON.stringify(next)) return;
    if (!told) {
      await line.say(wc.settle(channel, first, { publicKey, wallet: KIWI, agreement, expiresAt }));
    } else {
      if (told.account !== account || told.chainIds.join() !== chainIds.join()) {
        await line.say(wc.change(channel, nextNumber(), agreement));
      }
      const [chainId] = chainIds;
      if (told.account !== account && chainId !== undefined) {
        await line.say(wc.tellAccount(channel, nextNumber(), account, chainId));
      }
      if (told.expiresAt !== expiresAt) await line.say(wc.extend(channel, nextNumber(), expiresAt));
    }
    await inTurn(() =>
      changeLinked((linked) => changeApp(linked, topic, (one) => ({ ...one, told: next }))),
    );
  }

  let running: Promise<void> | undefined;
  let isStale = false;
  /** Brings the connection and the apps up to date. Something may have changed: an account, a network, or the lock. */
  function refresh(): Promise<void> {
    isStale = true;
    running ??= (async () => {
      while (isStale) {
        isStale = false;
        try {
          const wanted = await inTurn(plan);
          way?.keepWatch(wanted !== null && wanted.topics.length > 0);
          await line.listen(wanted);
          await tellApps();
        } catch {
          // Without a network, for example. What is left to do stays in the wallet until the next time.
        }
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  }

  // ---- What apps say

  /** How often each app has said something lately. */
  const visits = new Map<string, { readonly since: number; readonly count: number }>();
  function isFlooding(topic: string): boolean {
    const last = visits.get(topic);
    const isRecent = last !== undefined && now() - last.since < MINUTE;
    const visit = isRecent ? { ...last, count: last.count + 1 } : { since: now(), count: 1 };
    visits.set(topic, visit);
    return visit.count > MAX_PER_MINUTE;
  }

  /**
   * Takes a message. If this fails, for example because the wallet was locked, the relay brings it again. The relay can
   * also bring one twice.
   */
  async function take({ topic, message, attestation }: wc.Arrived): Promise<void> {
    const mark = message.slice(0, MARK);
    const heard = async () => (await storage.recall('heard')) ?? [];
    if (isFlooding(topic) || (await heard()).includes(mark)) return;
    const hint = attestation === undefined ? undefined : await readHint(attestation, message);
    const rest = await inTurn(() => hear(topic, message, hint));
    await rest?.();
    await inTurn(async () => {
      await storage.remember('heard', [...(await heard()), mark].slice(-MAX_HEARD));
    });
  }

  /** What WalletConnect's server says about the app that has sent a message. */
  async function readHint(attestation: string, message: string): Promise<wc.Hint | undefined> {
    const known = await storage.recall('hintKey');
    if (known && known.expiresAt > now()) {
      const hint = await wc.readHint(attestation, message, known, now());
      // An app could make Kiwi ask for the key again and again.
      if (hint || known.askedAt > now() - MINUTE) return hint;
    }
    const key = await way?.loadHintKey().catch(() => undefined);
    if (!key) return undefined;
    await storage.remember('hintKey', { ...key, askedAt: now() });
    return wc.readHint(attestation, message, key, now());
  }

  /** Understands a message, and stores what it changes. Returns what is left to do without holding up others. */
  async function hear(
    topic: string,
    message: string,
    hint: wc.Hint | undefined,
  ): Promise<(() => Promise<unknown>) | undefined> {
    const here = await look();
    const app = findApp(linkedIn(here), topic);
    if (app) {
      const channel = { topic, key: app.key };
      const incoming = wc.readIncoming(wc.open(channel, message) ?? {}, now());
      switch (incoming.kind) {
        case 'request':
          return hearQuestion(here, channel, app, incoming, hint);
        case 'ping':
          return () => line.say(wc.pong(channel, incoming.id));
        case 'goodbye':
          await changeLinked((linked) => forgetApp(linked, topic));
          return () => line.say(wc.goodbyeSeen(channel, incoming.id));
        case 'refusal':
          // Then the app has never been connected.
          if (incoming.id === app.told?.first) {
            await changeLinked((linked) => forgetApp(linked, topic));
          }
          return undefined;
        case 'unknown': {
          const error = { code: CODES.unsupported, message: 'Only the wallet can change this.' };
          return () => line.say(wc.answer(channel, incoming.id, { error }));
        }
        default:
          return undefined;
      }
    }
    const link = await findLink(topic);
    if (!link) return undefined;
    const incoming = wc.readIncoming(wc.open(link, message) ?? {}, now());
    if (incoming.kind === 'ping') return () => line.say(wc.pong(link, incoming.id));
    return incoming.kind === 'proposal' ? hearProposal(here, link, incoming, hint) : undefined;
  }

  const idOf = (topic: string, number: number) => `${topic} ${String(number)}`;

  /** Opens the window if there is something to decide. Otherwise the app gets its answer. */
  const follow =
    (reply: SiteReply | Later<SiteReply>, say: (answer: Answer) => Promise<unknown>) =>
    async () => {
      const result = reply instanceof Later ? await reply.run(inTurn) : reply;
      return 'isWaiting' in result ? undefined : say(result);
    };

  /** A question that a website could ask as well. The rules are the same. */
  async function hearQuestion(
    here: Here,
    channel: wc.Channel,
    app: LinkedApp,
    { id: number, method, params, chainId, expiresAt }: Extract<wc.Incoming, { kind: 'request' }>,
    hint: wc.Hint | undefined,
  ) {
    const id = idOf(channel.topic, number);
    // It is waiting already, or its answer is on the way.
    if (await queue.find(id)) return undefined;
    const say = (answer: Answer) => line.say(wc.answer(channel, number, answer));
    if (expiresAt <= now()) return () => say(tooLate());
    try {
      const networks = networksOf(here, app);
      if (chainId === undefined || !networks.includes(chainId)) {
        return () => say(refused(CODES.unauthorized, 'The user has not allowed this network.'));
      }
      const list = Array.isArray(params) ? (params as unknown[]) : [params];
      const wish = readWish(method, list, { account: app.account, chainId }, here.networks);
      const isThere = wish?.kind === 'switch-network' && networks.includes(wish.chainId);
      if (!wish || isThere) return () => say(done(null));
      const asker = { topic: channel.topic, number, chainId };
      const more = { expiresAt, ...(hint && { hint }) };
      return follow(await queue.wait(asker, id, wish, { isInUse: true, ...more }), say);
    } catch (error) {
      const { code, message } = toProblem(error);
      return () => say(refused(code, message));
    }
  }

  /** Those who wait for an app to answer on the line of a link. */
  const listeners = new Map<string, (isUnderstood: boolean) => void>();

  async function hearProposal(
    here: Here,
    link: OpenLink,
    { id: number, proposal }: Extract<wc.Incoming, { kind: 'proposal' }>,
    hint: wc.Hint | undefined,
  ) {
    const id = idOf(link.topic, number);
    if (await queue.find(id)) return undefined;
    const say = (answer: Answer) => sayAtFirst(link, number, answer, true);
    listeners.get(link.topic)?.(proposal !== undefined);
    if (!proposal) {
      return () => say(refused(CODES.invalidParams, 'Kiwi does not understand this proposal.'));
    }
    const asker = { topic: link.topic, number, chainId: here.networks.selected };
    const expiresAt = Math.min(link.expiresAt, proposal.expiresAt);
    const more = { expiresAt, ...(hint && { hint }) };
    const wish = { kind: 'link', proposal } as const;
    return follow(await queue.wait(asker, id, wish, { isInUse: true, ...more }), say);
  }

  /** Answers on the line where an app has asked to connect. */
  function sayAtFirst(link: wc.Channel, number: number, answer: Answer, isAutomatic: boolean) {
    if ('result' in answer) {
      return line.say(wc.acceptProposal(link, number, String(answer.result)));
    }
    // WalletConnect has a number of its own for a user who says no to a connection.
    const { code, message } = answer.error;
    const error = { code: code === CODES.rejected ? 5000 : code, message };
    return line.say(wc.refuseProposal(link, number, error, isAutomatic));
  }

  // ---- What the user decides

  /** What differs for an app when the user decides. */
  function sourceOf({ topic, number, chainId }: AppQuestion): Source {
    const allowed = (here: Here) => {
      const app = findApp(linkedIn(here), topic);
      const isUsable = app && networksOf(here, app).includes(chainId);
      return isUsable ? { account: app.account, chainId } : undefined;
    };
    return {
      key: topic,
      allowed,
      settled(here, wish) {
        if (wish.kind === 'link') return undefined;
        const may = allowed(here);
        if (!may || ('account' in wish && wish.account !== may.account)) {
          return refused(CODES.unauthorized, 'The user no longer allows this.');
        }
        const app = findApp(linkedIn(here), topic);
        const isThere =
          wish.kind === 'switch-network' && app?.chainIds.includes(wish.chainId) === true;
        return isThere ? done(null) : undefined;
      },
      async connect(here, wish, account) {
        if (wish.kind !== 'link') throw new Error('An app connects through its link only.');
        const { proposal } = wish;
        const { chainIds, missing } = sharedNetworks(proposal, here.networks);
        if (missing.length > 0) {
          throw new ServiceError(
            'bad-request',
            'Kiwi does not have a network that this app needs.',
          );
        }
        const { channel, publicKey } = wc.agree(proposal.publicKey);
        const { methods, events } = proposal.needs;
        await changeLinked((linked) =>
          saveApp(linked, channel.topic, {
            key: channel.key,
            publicKey,
            ...introduce(proposal),
            account,
            chainIds,
            needs: { methods, events },
            connectedAt: now(),
            expiresAt: now() + WEEK,
            told: null,
          }),
        );
        return done(publicKey);
      },
      useNetwork: (added) =>
        changeLinked((linked) =>
          changeApp(linked, topic, (app) => ({
            ...app,
            chainIds: [...new Set([...app.chainIds, added])],
          })),
        ),
      // Whoever uses an app does not have to connect it again every week. Once a day is enough for that.
      noteYes: () =>
        changeLinked((linked) =>
          changeApp(linked, topic, (app) =>
            app.expiresAt < now() + WEEK - DAY ? { ...app, expiresAt: now() + WEEK } : app,
          ),
        ),
      async handOver({ wish }, answer) {
        // What has changed comes first, so that an app finds it in place when it gets its answer.
        await refresh();
        const here = await look();
        if (wish.kind === 'link') {
          const link = await findLink(topic);
          const isTooLate = 'error' in answer && answer.error.code !== CODES.rejected;
          if (link) await sayAtFirst(link, number, answer, isTooLate);
          await forgetLink(topic);
          return true;
        }
        const key = findApp(linkedIn(here), topic)?.key;
        if (key !== undefined) await line.say(wc.answer({ topic, key }, number, answer));
        return true;
      },
      view(here, wish) {
        const app =
          wish.kind === 'link' ? introduce(wish.proposal) : findApp(linkedIn(here), topic);
        return { kind: 'app', name: app?.name ?? '', origin: app?.origin ?? null };
      },
    };
  }

  const requests: LinkedRequests = {
    async linkApp({ link: text }) {
      if (!way) throw new ServiceError('bad-request', 'This copy of Kiwi has no WalletConnect.');
      const link = wc.readAppLink(text, now());
      const { apps, seed } = linkedIn(await look());
      if (Object.keys(apps).length >= MAX_APPS) {
        throw new ServiceError('bad-request', 'Too many apps are connected. Disconnect one first.');
      }
      if (seed === '') await changeLinked((linked) => ({ ...linked, seed: wc.newSecret() }));
      const others = (await recallLinks()).filter(({ topic }) => topic !== link.topic);
      await storage.remember('links', [...others, link].slice(-MAX_LINKS));
      return new Later(async () => {
        const answer = new Promise<'silent' | boolean>((resolve) => {
          listeners.set(link.topic, resolve);
          setTimeout(resolve, PATIENCE, 'silent');
        });
        try {
          await line.listen(await inTurn(plan));
          const isUnderstood = await answer;
          if (isUnderstood === true) return null;
          throw new ServiceError(
            'expired',
            isUnderstood === 'silent'
              ? 'The app does not answer. Let it make a new link, and keep it open.'
              : 'Kiwi does not understand what this app wants.',
          );
        } catch (error) {
          await forgetLink(link.topic);
          // Nobody else may be left to listen to.
          void refresh();
          throw error;
        } finally {
          listeners.delete(link.topic);
        }
      });
    },
    async getLinkedApps() {
      const here = await look();
      const nameOf = (chainId: number) => sdk.findNetwork(here.networks, chainId).name;
      return Object.entries(linkedIn(here).apps)
        .map(([topic, app]) => ({
          topic,
          name: app.name,
          origin: app.origin,
          account: app.account,
          networks: networksOf(here, app).map(nameOf),
          connectedAt: app.connectedAt,
          expiresAt: app.expiresAt,
          isReached: app.told !== null,
        }))
        .sort((one, other) => other.connectedAt - one.connectedAt);
    },
    async setLinkedAppAccount({ topic, address }) {
      const here = await look();
      const account = here.view.accounts.find((one) => one.address === address)?.address;
      if (!account || !findApp(linkedIn(here), topic)) {
        throw new ServiceError('bad-request', 'This is not connected.');
      }
      return changeLinked((linked) => changeApp(linked, topic, (app) => ({ ...app, account })));
    },
    unlinkApp: ({ topic }) => changeLinked((linked) => leaveApp(linked, topic, now())),
  };

  return { requests, sourceOf, refresh };
}
