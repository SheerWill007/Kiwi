// @vitest-environment node
import { Services } from '@kiwi-wallet/blockchain-sdk';
import type { ApiSchemas } from '@kiwi-wallet/shared-types';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { type InTurn, type Later, takeTurns } from '../src/background/requests.ts';
import { createWalletService, type WalletService } from '../src/background/service.ts';
import { fakeInternet } from './fake-internet.ts';
import { fakeServices } from './fake-services.ts';
import { fakeWindows } from './fake-windows.ts';
import { memoryStorage } from './memory-storage.ts';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const PASSWORD = 'a long enough password';
const PHRASE = `${'test '.repeat(11)}junk`;
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const SECOND = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const CARDS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const STAMPS = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
const BAIT = '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const OPENSEA = '0x1E0049783F008A0085193E00003D00cd54003c71';
/** What Magic Eden used in 2024, until thieves found a way to use it as well. */
const BROKEN = '0x9A1D00bEd7CD04BCDA516d721A596eb22Aac6834';
const NOBODY = '0x0000000000000000000000000000000000000000';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const APPROVAL_FOR_ALL = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
const ETHER = 10n ** 18n;

let world: ReturnType<typeof memoryStorage>;
let internet: ReturnType<typeof fakeInternet>;
let server: ReturnType<typeof fakeServices>;
let service: WalletService;

const directly: InTurn = (action) => action();
const now = async <T>(later: Promise<Later<T>>) => (await later).run(directly);
const chain = () => internet.chain(1);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

/** An NFT as the server describes it. */
const nft = (change: Partial<ApiSchemas['Nft']> = {}): ApiSchemas['Nft'] => ({
  contract: CARDS,
  id: '7',
  standard: 'erc721',
  collection: 'Kiwi Cards',
  name: 'Sunset Kiwi',
  description: 'A card.',
  traits: [{ name: 'Fruit', value: 'Kiwi' }],
  isKnown: true,
  hasPicture: true,
  ...change,
});
const bait = (id = '1') =>
  nft({
    contract: BAIT,
    id,
    collection: 'Claim at usdc-drop.example',
    name: 'Voucher',
    isKnown: false,
  });
const serve = (nfts: ApiSchemas['Nft'][], next: string | null = null, page = '') => {
  server.shown.nfts = { ...server.shown.nfts, [page]: { nfts, next, isCurrent: true } };
};
const connect = () => now(service.connectServices({ server: server.address }));
const gallery = (page = '') => now(service.getNfts({ page }));
const names = async () => (await gallery()).nfts.map(({ name, collection }) => name || collection);

beforeEach(async () => {
  world = memoryStorage();
  internet = fakeInternet(() => world.clock.now);
  server = fakeServices(() => world.clock.now);
  service = createWalletService({
    storage: world.storage,
    connections: internet.connections,
    windows: fakeWindows(),
    inTurn: takeTurns(),
    now: () => world.clock.now,
    openServices: (address) => new Services(address, { fetch: server.fetch }),
  });
  await service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(ME, ETHER);
  chain().give(ALICE, ETHER);
  chain().addCollection(
    CARDS,
    { standard: 'erc721', name: 'Kiwi Cards', canList: true },
    { 7: { [ME]: 1n }, 8: { [ME]: 1n }, 9: { [ALICE]: 1n } },
  );
  chain().addCollection(
    STAMPS,
    { standard: 'erc1155', name: 'Kiwi Stamps' },
    { 5: { [ME]: 12n, [ALICE]: 1n } },
  );
  chain().addCollection(
    BAIT,
    { standard: 'erc721', name: 'Claim at usdc-drop.example' },
    { 1: { [ME]: 1n }, 2: { [ME]: 1n } },
  );
});

describe('the gallery', () => {
  test('shows what the server has found, once the blockchain confirms it', async () => {
    await connect();
    const stamp = nft({ contract: STAMPS, id: '5', standard: 'erc1155', name: 'Harbour' });
    // The server says that the third one is mine. It belongs to somebody else, and the last one does not exist.
    serve([nft(), stamp, nft({ id: '9', name: 'Not mine' }), nft({ id: '1000', name: 'Nobody' })]);
    const { nfts, ...rest } = await gallery();
    expect(rest).toEqual({ others: [], next: null, source: 'server' });
    expect(nfts).toEqual([
      { ...nft(), amount: '1', isAdded: false },
      { ...stamp, amount: '12', isAdded: false },
    ]);
  });

  test('keeps strangers apart, without pictures and without web addresses', async () => {
    await connect();
    serve([bait('1'), nft(), bait('2')]);
    const { nfts, others } = await gallery();
    expect(nfts.map(({ name }) => name)).toEqual(['Sunset Kiwi']);
    expect(others).toEqual([
      { contract: BAIT, name: 'Claim at (web address)', count: 2, isHidden: false },
    ]);
    // One without a name goes by what its first item is called.
    serve([bait(), { ...bait('2'), collection: '' }].map((one) => ({ ...one, collection: '' })));
    expect((await gallery()).others[0]?.name).toBe('Voucher');
  });

  test('follows what the user says about a collection', async () => {
    await connect();
    serve([bait(), nft({ description: 'More on kiwi-cards.example' })]);
    await service.chooseCollection({ contract: BAIT, isShown: true });
    await service.chooseCollection({ contract: CARDS, isShown: false });
    const { nfts, others } = await gallery();
    expect(nfts).toMatchObject([
      { name: 'Voucher', collection: 'Claim at (web address)', isKnown: false, isAdded: false },
    ]);
    expect(others).toEqual([{ contract: CARDS, name: 'Kiwi Cards', count: 1, isHidden: true }]);
    await service.chooseCollection({ contract: CARDS, isShown: true });
    // The words of a collection that others vouch for stay as they are.
    expect((await gallery()).nfts[1]?.description).toBe('More on kiwi-cards.example');
  });

  test('goes on until there is something to show, but not forever', async () => {
    await connect();
    serve([bait()], 'a');
    serve([bait()], 'b', 'a');
    serve([nft()], 'c', 'b');
    expect(await gallery()).toMatchObject({
      nfts: [{ name: 'Sunset Kiwi' }],
      others: [{ count: 2 }],
      next: 'c',
    });
    for (const page of ['c', 'd', 'e', 'f', 'g']) serve([bait()], `${page}!`, page);
    for (const page of ['c', 'd', 'e', 'f']) {
      serve([bait()], String.fromCharCode(page.charCodeAt(0) + 1), page);
    }
    serve([bait()], 'nowhere', 'g!');
    // There is a sixth one, but five are enough for one question.
    expect(await gallery('c')).toMatchObject({ nfts: [], others: [{ count: 5 }], next: 'g!' });
    // One of them does not come. What is there stays, and the user can try to go on.
    expect(await gallery('g!')).toMatchObject({
      others: [{ count: 1 }],
      next: 'nowhere',
      source: 'server',
    });
  });

  test('says why something may be missing', async () => {
    expect(await gallery()).toEqual({ nfts: [], others: [], next: null, source: 'off' });
    expect(server.asked).toEqual([]);
    await connect();
    expect((await gallery()).source).toBe('unsupported');
    server.shown.nfts = {};
    expect((await gallery()).source).toBe('failed');
    server.shown.nfts = { '': { nfts: [nft()], next: null, isCurrent: false } };
    expect(await gallery()).toMatchObject({ source: 'earlier', nfts: [{ id: '7' }] });
    await service.addAccount({});
    expect((await gallery()).source).toBe('off');
  });

  test('causes one question, no matter how many windows want it', async () => {
    await connect();
    serve([bait()], 'a');
    serve([nft()], null, 'a');
    const questions = () => server.asked.filter((one) => one === 'GET account/nfts').length;
    const [one, other] = await Promise.all([gallery(), gallery()]);
    expect(one).toEqual(other);
    expect(one).toMatchObject({ nfts: [{ id: '7' }], others: [{ count: 1 }] });
    expect(questions()).toBe(2);
    // Later it is a new question.
    await gallery('a');
    expect(questions()).toBe(3);

    // The same page of another network is something else.
    const first = await service.getNfts({ page: 'a' });
    await service.selectNetwork({ chainId: 137 });
    const second = await service.getNfts({ page: 'a' });
    server.received.length = 0;
    await Promise.all([first.run(directly), second.run(directly)]);
    expect(server.received.map((one) => /chainId=(\d+)/.exec(one)?.[1]).sort()).toEqual([
      '1',
      '137',
    ]);
  });

  test('is never the one of another account that the user chooses at that moment', async () => {
    await connect();
    await service.addAccount({});
    await now(service.connectAccount({}));
    await service.selectAccount({ address: ME });
    serve([bait()]);
    const later = await service.getNfts({ page: '' });
    const picture = await service.getNftPicture({ contract: CARDS, id: '7', isLarge: false });
    await service.selectAccount({ address: SECOND });
    expect(await later.run(directly)).toMatchObject({ others: [], source: 'failed' });
    expect(await codeOf(picture.run(directly))).toBe('services-signed-out');
    expect(server.asked.filter((one) => one.startsWith('GET account/nfts'))).toEqual([]);
    // The session of neither of them is lost.
    expect((await gallery()).source).toBe('server');
    await service.selectAccount({ address: ME });
    expect((await gallery()).source).toBe('server');
  });

  test('is no answer at all if nobody can say whose something is', async () => {
    await connect();
    serve([nft()]);
    internet.disconnect();
    expect(await codeOf(gallery())).toBe('no-server');
  });
});

describe('what the user adds by hand', () => {
  const add = (contract: string, id = '') => now(service.addNfts({ contract, id }));

  test('is there without any server, and survives a lock', async () => {
    await add(STAMPS, ' #5 ');
    await add(CARDS);
    await service.lock({});
    await service.unlock({ password: PASSWORD });
    expect(await gallery()).toMatchObject({
      source: 'off',
      nfts: [
        { contract: STAMPS, id: '5', amount: '12', isAdded: true, isKnown: false },
        { contract: CARDS, id: '7' },
        { contract: CARDS, id: '8' },
      ],
    });
    await service.removeNft({ contract: CARDS, id: '7' });
    expect((await gallery()).nfts.map(({ id }) => id)).toEqual(['5', '8']);
    expect(world.disk.vault).not.toContain('Kiwi Cards');
  });

  test('is there only once, also if the server knows it', async () => {
    await add(CARDS, '7');
    await connect();
    serve([nft(), nft({ id: '8', name: 'Moon Kiwi' })]);
    const { nfts } = await gallery();
    expect(nfts.map(({ name }) => name)).toEqual(['Sunset Kiwi', 'Moon Kiwi']);
    // It would be there anyway, so there is nothing to take away.
    expect(nfts[0]?.isAdded).toBe(false);
    server.shown.nfts = {};
    expect(await gallery()).toMatchObject({ source: 'failed', nfts: [{ id: '7' }] });
  });

  test('does not come back on every page', async () => {
    await add(CARDS, '8');
    await connect();
    serve([nft()], 'a');
    serve([nft({ contract: STAMPS, id: '5', standard: 'erc1155' })], null, 'a');
    expect((await gallery()).nfts.map(({ id }) => id)).toEqual(['8', '7']);
    expect((await gallery('a')).nfts.map(({ id }) => id)).toEqual(['5']);
  });

  test('disappears together with its collection', async () => {
    await add(BAIT, '1');
    await add(CARDS, '7');
    await service.chooseCollection({ contract: BAIT, isShown: false });
    expect(await names()).toEqual(['Kiwi Cards']);
    await add(BAIT, '2');
    expect(await names()).toEqual(['Kiwi Cards', 'Claim at (web address)']);
  });

  test('is shown first, with what its contract says about it', async () => {
    const uri = `data:application/json,${encodeURIComponent(
      JSON.stringify({ name: 'Card from kiwi.example', image: 'https://evil.example/1.svg' }),
    )}`;
    chain().addCollection(CARDS, { standard: 'erc721', name: 'Cards', uri }, { 7: { [ME]: 1n } });
    const found = await now(service.findNfts({ contract: CARDS.toLowerCase(), id: '7' }));
    expect(found).toEqual({
      contract: CARDS,
      collection: 'Cards',
      nfts: [{ id: '7', name: 'Card from (web address)', amount: '1' }],
    });
    expect(await now(service.getNft({ contract: CARDS, id: '7' }))).toMatchObject({
      words: { name: 'Card from (web address)' },
    });
    expect(await gallery()).toMatchObject({ nfts: [] });
  });

  test.each([
    ['a word', 'cards', '', 'nft'],
    ['somebody', ALICE, '', 'nft'],
    ['a token', USDC, '', 'nft'],
    ['a collection that cannot list anything', STAMPS, '', 'nft-id'],
    ['an item without a number', STAMPS, 'five', 'nft-id'],
    ['an item of somebody else', CARDS, '9', 'nft-id'],
    ['an item that does not exist', CARDS, '1000', 'nft-id'],
  ])('is not %s', async (_, contract, id, code) => {
    expect(await codeOf(now(service.findNfts({ contract, id })))).toBe(code);
    expect(await codeOf(add(contract, id))).toBe(code);
  });

  test('is not a collection of which the user owns nothing', async () => {
    await service.addAccount({});
    expect(await codeOf(add(CARDS))).toBe('nft');
  });
});

describe('one NFT', () => {
  test('gets its owner from the blockchain, at that moment', async () => {
    const look = (contract: string, id: string) => now(service.getNft({ contract, id }));
    expect(await look(CARDS, '7')).toEqual({ amount: '1', total: '3', words: null });
    expect(await look(STAMPS, '5')).toEqual({ amount: '12', total: null, words: null });
    expect(await look(CARDS, '9')).toMatchObject({ amount: '0' });
    // Nobody else learns who asks, and nobody hears about the other accounts.
    await service.addAccount({});
    expect([...chain().seen]).not.toContain(SECOND.toLowerCase());
  });

  test('has a picture only if the server has drawn it', async () => {
    const start = [0xff, 0xd8, 0xff, 0xc0, 0, 9, 8, 0, 200, 1, 0, 3, 0];
    const picture = Uint8Array.from([...start, ...Array(70_000).keys(), 0xff, 0xd9]);
    const ask = (id: string) => now(service.getNftPicture({ contract: CARDS, id, isLarge: false }));
    expect(await codeOf(ask('7'))).toBe('services-signed-out');
    await connect();
    server.shown.pictures.set(`${CARDS} 7`, picture);
    expect(Buffer.from((await ask('7')) ?? '', 'base64').equals(picture)).toBe(true);
    expect(await ask('8')).toBeNull();
    server.shown.pictures.set(`${CARDS} 8`, new TextEncoder().encode('<svg onload="alert(1)"/>'));
    expect(await codeOf(ask('8'))).toBe('services-offline');
  });
});

describe('sending one', () => {
  const prepare = (change: Partial<Parameters<WalletService['prepareNftTransfer']>[0]> = {}) =>
    now(
      service.prepareNftTransfer({
        contract: CARDS,
        id: '7',
        name: 'Sunset Kiwi',
        to: ALICE,
        amount: '1',
        ...change,
      }),
    );
  const kinds = async (...change: Parameters<typeof prepare>) =>
    (await prepare(...change)).cautions.map(({ kind }) => kind);

  test('shows exactly what is signed, and ends up in the activity', async () => {
    const review = await prepare();
    const item = {
      contract: CARDS,
      id: '7',
      amount: '1',
      name: 'Sunset Kiwi',
      collection: 'Kiwi Cards',
    };
    expect(review).toMatchObject({
      kind: 'send',
      does: 'send-item',
      from: ME,
      recipient: ALICE,
      token: null,
      amount: '0',
      item,
      cautions: [{ kind: 'first-time' }],
    });
    await now(service.approve({ id: review.id }));
    chain().mine();
    await now(service.followActivity({}));
    expect(await service.getActivity({})).toMatchObject([
      { kind: 'send-item', status: 'confirmed', recipient: ALICE, item },
    ]);
    expect(await now(service.getNft({ contract: CARDS, id: '7' }))).toMatchObject({ amount: '0' });
    // Whoever got something once is no stranger any more.
    expect(await kinds({ id: '8' })).toEqual([]);
  });

  test('sends as many of the same as the user wants', async () => {
    const review = await prepare({ contract: STAMPS, id: '5', name: '', amount: '3' });
    expect(review.item).toMatchObject({ amount: '3', name: '', collection: 'Kiwi Stamps' });
    await now(service.approve({ id: review.id }));
    chain().mine();
    expect(await now(service.getNft({ contract: STAMPS, id: '5' }))).toMatchObject({ amount: '9' });
  });

  test('can be outbid, and the item keeps its name', async () => {
    const hash = await now(service.approve({ id: (await prepare()).id }));
    const faster = await now(service.prepareReplacement({ hash, kind: 'speed-up' }));
    expect(faster).toMatchObject({ does: 'send-item', item: { name: 'Sunset Kiwi', id: '7' } });
    const nothing = await now(service.prepareReplacement({ hash, kind: 'cancel' }));
    expect(nothing).toMatchObject({ does: 'cancel', item: null });
  });

  test('warns about the same recipients as for money', async () => {
    const poison = `${ALICE.slice(0, 6)}${'0'.repeat(32)}${ALICE.slice(-4)}`.toLowerCase();
    await now(service.approve({ id: (await prepare()).id }));
    chain().mine();
    await now(service.followActivity({}));
    expect(await kinds({ id: '8', to: poison })).toEqual(['lookalike', 'unused']);
    // An item that is sent to its own collection never comes back.
    expect(await kinds({ id: '8', to: CARDS })).toEqual(['token-contract', 'contract']);
  });

  test('says so if nobody could try it out', async () => {
    delete chain().answers['eth_simulateV1'];
    expect((await prepare()).cautions).toContainEqual({ kind: 'untried', isDangerous: true });
  });

  test('says so if the collection makes it expensive', async () => {
    chain().answers['eth_estimateGas'] = '0x7a120';
    expect((await prepare()).cautions).toEqual([{ kind: 'first-time', isDangerous: false }]);
    chain().answers['eth_estimateGas'] = '0x1c9c380';
    expect((await prepare()).cautions).toContainEqual({ kind: 'much-work', isDangerous: true });
  });

  test('names the collection without its web address', async () => {
    const { item } = await prepare({ contract: BAIT, id: '1', name: '' });
    expect(item?.collection).toBe('Claim at (web address)');
  });

  test.each([
    ['moves another item as well', CARDS, [TRANSFER, ME, BAIT, '0x8'], '0x'],
    ['moves an item of another collection', STAMPS, [TRANSFER, ME, BAIT, '0x7'], '0x'],
    ['lets somebody take the rest later', CARDS, [APPROVAL_FOR_ALL, ME, BAIT], '0x1'],
  ])('is refused if the collection %s', async (_, address, words, data) => {
    const pad = (word: string) => `0x${word.slice(2).padStart(64, '0')}`;
    chain().install(CARDS, {
      logs: [{ address, topics: words.map(pad), data: data === '0x' ? data : pad(data) }],
    });
    expect(await codeOf(prepare())).toBe('would-fail');
  });

  test('is refused if the collection only pretends to do it', async () => {
    const owned = { 7: { [ME]: 1n } };
    chain().addCollection(CARDS, { standard: 'erc721', name: 'Fake', pretends: true }, owned);
    expect(await codeOf(prepare())).toBe('would-fail');
    // To oneself, nothing has to move.
    expect((await prepare({ to: ME })).does).toBe('send-item');
    // Instead of its own item, it takes the one with the same number from a collection that is worth something.
    const topics = [TRANSFER, ME, ALICE, '0x7'].map((one) => `0x${one.slice(2).padStart(64, '0')}`);
    chain().install(CARDS, { logs: [{ address: STAMPS, topics, data: '0x' }] });
    expect(await codeOf(prepare())).toBe('would-fail');
  });

  test('is refused if the collection takes something else as well', async () => {
    const topics = [TRANSFER, ME, BAIT].map((one) => `0x${one.slice(2).padStart(64, '0')}`);
    chain().addToken(
      { address: USDC, symbol: 'USDC', name: 'USD Coin', decimals: 6 },
      { [ME]: 5_000_000n },
    );
    chain().install(CARDS, {
      tokens: { [USDC]: -5_000_000n },
      logs: [{ address: USDC, topics, data: `0x${'0'.repeat(58)}4c4b40` }],
    });
    expect(await codeOf(prepare())).toBe('would-fail');
  });

  test.each([
    ['somebody else’s', { id: '9' }, 'not-enough'],
    ['more than there are', { contract: STAMPS, id: '5', amount: '13' }, 'not-enough'],
    ['half of one', { contract: STAMPS, id: '5', amount: '0.5' }, 'amount'],
    ['none', { amount: '0' }, 'amount'],
    ['to nobody', { to: '' }, 'recipient'],
    ['from no collection', { contract: ALICE }, 'nft'],
  ])('is refused for %s', async (_, change, code) => {
    expect(await codeOf(prepare(change))).toBe(code);
  });
});

describe('permissions to move them', () => {
  const add = (contract: string, id: string) => now(service.addNfts({ contract, id }));
  const find = () => now(service.getNftPermissions({}));
  const found = async () =>
    (await find()).permissions.map(({ contract, id, operator }) => [contract, id, operator]);

  test('are not looked for if there is nothing to ask about', async () => {
    chain().allow(CARDS, ME, OPENSEA);
    expect(await find()).toEqual({
      permissions: [],
      collections: 0,
      marketplaces: ['OpenSea', 'Magic Eden (2024)', 'Blur', 'LooksRare', 'X2Y2', 'Rarible'],
      source: 'off',
    });
  });

  test('are found for marketplaces that Kiwi knows, the most dangerous ones first', async () => {
    await add(CARDS, '');
    await add(STAMPS, '5');
    chain().allow(CARDS, ME, ALICE, 8n);
    chain().allow(CARDS, ME, OPENSEA);
    chain().allow(STAMPS, ME, BROKEN);
    // Nobody asks about her for a whole collection, and an item of somebody else is theirs.
    chain().allow(STAMPS, ME, ALICE);
    chain().allow(CARDS, ALICE, BAIT, 9n);
    expect(await find()).toMatchObject({
      collections: 2,
      permissions: [
        {
          contract: STAMPS,
          collection: 'Kiwi Stamps',
          id: '',
          operator: BROKEN,
          marketplace: 'Magic Eden (2024)',
          isBroken: true,
        },
        {
          contract: CARDS,
          collection: 'Kiwi Cards',
          id: '',
          operator: OPENSEA,
          marketplace: 'OpenSea',
          isBroken: false,
        },
        { contract: CARDS, id: '8', operator: ALICE, marketplace: null, isBroken: false },
      ],
    });
  });

  test('are asked for on every page that the server has, but not for advertising', async () => {
    await connect();
    serve([bait()], 'more');
    serve([bait('2'), nft()], null, 'more');
    chain().allow(CARDS, ME, OPENSEA);
    chain().addCollection(BAIT, { standard: 'erc721', name: 'Bait', opensTo: OPENSEA });
    expect(await find()).toMatchObject({ collections: 1, source: 'server' });
    expect(await found()).toEqual([[CARDS, '', OPENSEA]]);
    // Unless the user wants to see it.
    await service.chooseCollection({ contract: BAIT, isShown: true });
    expect(await found()).toEqual([
      [BAIT, '', OPENSEA],
      [CARDS, '', OPENSEA],
    ]);
  });

  test('are looked for without the server as well, and that is said', async () => {
    await connect();
    await add(CARDS, '7');
    chain().allow(CARDS, ME, OPENSEA);
    server.shown.nfts = {};
    expect(await find()).toMatchObject({ source: 'failed', collections: 1 });
    expect(await found()).toEqual([[CARDS, '', OPENSEA]]);
  });

  test('are never reported as none if the network does not answer', async () => {
    await add(CARDS, '7');
    internet.disconnect();
    expect(await codeOf(find())).toBe('no-server');
  });

  describe('taking one back', () => {
    const prepare = (change: object = {}) =>
      now(service.prepareNftRevoke({ contract: CARDS, id: '', operator: OPENSEA, ...change }));

    test('shows exactly what is signed, and ends it', async () => {
      await add(CARDS, '7');
      chain().allow(CARDS, ME, OPENSEA);
      const review = await prepare();
      const collection = { contract: CARDS, name: 'Kiwi Cards' };
      expect(review).toMatchObject({
        kind: 'revoke',
        does: 'revoke',
        from: ME,
        recipient: OPENSEA,
        token: null,
        item: null,
        collection,
        cautions: [],
      });
      const hash = await now(service.approve({ id: review.id }));
      const faster = await now(service.prepareReplacement({ hash, kind: 'speed-up' }));
      expect(faster).toMatchObject({ does: 'revoke', recipient: OPENSEA, collection });
      chain().mine();
      await now(service.followActivity({}));
      expect(await service.getActivity({})).toMatchObject([
        { kind: 'revoke', status: 'confirmed', recipient: OPENSEA, item: null, collection },
      ]);
      expect(await found()).toEqual([]);
    });

    test('works for a single item, which nobody may move then', async () => {
      await add(CARDS, '7');
      chain().allow(CARDS, ME, ALICE, 7n);
      expect(await found()).toEqual([[CARDS, '7', ALICE]]);
      const review = await prepare({ id: '7', operator: ALICE });
      const item = { contract: CARDS, id: '7', amount: '1', name: '', collection: 'Kiwi Cards' };
      expect(review).toMatchObject({ does: 'revoke', recipient: NOBODY, item, collection: null });
      await now(service.approve({ id: review.id }));
      chain().mine();
      expect(await found()).toEqual([]);
      expect(await service.getActivity({})).toMatchObject([{ kind: 'revoke', item }]);
    });

    test('is refused if the collection does not let go, because it would cost a fee for nothing', async () => {
      const owned = { 7: { [ME]: 1n } };
      chain().addCollection(CARDS, { standard: 'erc721', name: 'Open', opensTo: OPENSEA }, owned);
      await add(CARDS, '7');
      expect(await found()).toEqual([[CARDS, '', OPENSEA]]);
      expect(await codeOf(prepare())).toBe('would-fail');
    });

    test('is refused if the collection gives another permission instead', async () => {
      const pad = (word: string) => `0x${word.slice(2).padStart(64, '0')}`;
      const topics = [APPROVAL_FOR_ALL, ME, BAIT].map(pad);
      chain().install(CARDS, { logs: [{ address: STAMPS, topics, data: pad('0x1') }] });
      expect(await codeOf(prepare())).toBe('would-fail');
    });

    test('says so if nobody could try it out', async () => {
      delete chain().answers['eth_simulateV1'];
      expect((await prepare()).cautions).toEqual([{ kind: 'untried', isDangerous: true }]);
    });

    test.each([
      ['no address', { contract: 'cards' }, 'recipient'],
      ['nobody', { operator: '' }, 'recipient'],
      ['half an item', { id: '0.5' }, 'nft-id'],
    ])('is refused for %s', async (_, change, code) => {
      expect(await codeOf(prepare(change))).toBe(code);
    });
  });
});
