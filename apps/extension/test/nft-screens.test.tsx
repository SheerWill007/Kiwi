import type { ApiSchemas } from '@kiwi-wallet/shared-types';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { run as runAxe } from 'axe-core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { mergePages, nameItem, shortCount } from '../src/app/nfts.ts';
import { forgetPictures } from '../src/app/pictures.ts';
import { useWallet } from '../src/app/wallet.ts';
import type { NftsView, NftView } from '../src/protocol.ts';
import {
  button,
  field,
  FIRST,
  heading,
  link,
  openBrowser,
  PASSWORD,
  PHRASE,
  shows,
} from './open-app.tsx';

vi.mock('../../../packages/wallet-core/src/vault/kdf.ts', async (load) => ({
  ...(await load<object>()),
  deriveWrappingKey: (await import('./fast-key.ts')).fastKey,
}));

const ETHER = 10n ** 18n;
const ALICE = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const CARDS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const STAMPS = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
const BAIT = '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0';
/** As much of a picture as Kiwi looks at before it lets Chrome do the rest: 256 by 200 pixels. */
const JPEG = Uint8Array.from([
  ...[0xff, 0xd8, 0xff, 0xc0, 0, 9, 8, 0, 200, 1, 0, 3, 0],
  ...[0xff, 0xd9],
]);

let browser: ReturnType<typeof openBrowser>;
const chain = () => browser.internet.chain(1);
const sees = (text: string | RegExp) => screen.findByText(text);
const main = () => document.querySelector('main')?.textContent ?? '';
const tiles = () =>
  within(screen.getByRole('list', { name: 'Gallery' }))
    .getAllByRole('link')
    .map(({ textContent }) => textContent);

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
const STAMP = nft({
  contract: STAMPS,
  id: '5',
  standard: 'erc1155',
  collection: 'Kiwi Stamps',
  name: 'Harbour',
  hasPicture: false,
});
const VOUCHER = nft({
  contract: BAIT,
  id: '1',
  collection: 'Claim at usdc-drop.example',
  name: '<b>Voucher</b>',
  isKnown: false,
});

const directly = <T,>(action: () => Promise<T>) => action();
const connect = async (...nfts: ApiSchemas['Nft'][]) => {
  browser.server.shown.nfts = { '': { nfts, next: null, isCurrent: true } };
  for (const { contract, id, hasPicture } of nfts) {
    if (hasPicture) browser.server.shown.pictures.set(`${contract} ${id}`, JPEG);
  }
  const later = await browser.service.connectServices({ server: browser.server.address });
  await later.run(directly);
};

/** Accessibility problems that axe finds by itself. It cannot see colours here, so another test does that. */
const problems = async () => {
  const { violations } = await runAxe(document.body, {
    rules: { 'color-contrast': { enabled: false } },
  });
  return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html ?? ''}`);
};

beforeEach(async () => {
  browser = openBrowser();
  await browser.service.importPhrase({ phrase: PHRASE, password: PASSWORD });
  chain().give(FIRST, 2n * ETHER);
  chain().give(ALICE, ETHER);
  chain().addCollection(
    CARDS,
    { standard: 'erc721', name: 'Kiwi Cards', canList: true },
    { 7: { [FIRST]: 1n }, 8: { [FIRST]: 1n } },
  );
  chain().addCollection(
    STAMPS,
    { standard: 'erc1155', name: 'Kiwi Stamps' },
    { 5: { [FIRST]: 12n } },
  );
  chain().addCollection(
    BAIT,
    { standard: 'erc721', name: 'Claim at usdc-drop.example' },
    { 1: { [FIRST]: 1n } },
  );
});
afterEach(async () => {
  await browser.finish();
  cleanup();
  forgetPictures();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('without the optional server', () => {
  test('the start page leads to a gallery that says what is missing', async () => {
    const { user } = await browser.open();
    await user.click(link('Open the gallery'));
    await shows('NFTs on Ethereum');
    await sees(/Kiwi cannot search a blockchain for what you own/);
    await sees('Nothing in your gallery yet.');
    expect(link('See what that is').getAttribute('href')).toBe('#/services');
    expect(await problems()).toEqual([]);
    expect(browser.server.asked).toEqual([]);
  });

  test('the popup opens it in a tab, because it closes at the next click elsewhere', async () => {
    await browser.open('/', 'popup');
    expect(link('Open the gallery').getAttribute('href')).toBe('wallet.html#/nfts');
  });

  test('something can be added by hand, and taken out again', async () => {
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Add one by hand/ }));
    await user.type(field('Collection'), ALICE);
    await user.click(button('Look it up'));
    await sees('There is no collection of NFTs at this address here.');
    expect(field('Collection').getAttribute('aria-invalid')).toBe('true');

    await user.clear(field('Collection'));
    await user.type(field('Collection'), STAMPS);
    await user.click(button('Look it up'));
    await sees(/This collection cannot list what you own/);
    expect(document.activeElement).toBe(field('Number of the item'));
    await user.type(field('Number of the item'), '#5');
    await user.click(button('Look it up'));
    const found = within(await screen.findByRole('region', { name: 'Found' }));
    expect(found.getByRole('listitem').textContent).toBe('Item12 × #5');
    await sees(/Anybody can make a collection with any name/);
    expect(await problems()).toEqual([]);

    await user.click(button('Add it to the gallery'));
    await shows('NFTs on Ethereum');
    await waitFor(() => {
      expect(tiles()).toEqual(['Kiwi Stamps #5× 12Unverified']);
    });
    await user.click(screen.getByRole('link', { name: /^Kiwi Stamps/ }));
    await shows('Kiwi Stamps #5');
    await sees('Ethereum confirms that 12 of these are yours.');
    await sees(/Kiwi cannot tell whether this collection is genuine/);
    await sees('This is only a pattern. Kiwi has no safe copy of the picture.');
    expect(await problems()).toEqual([]);
    await user.click(button('Take it out of the gallery'));
    await sees('Nothing in your gallery yet.');
    // Nobody can find a picture for something that was added by hand.
    expect(browser.painted).toEqual([]);
  });

  test('what was found disappears when something else is typed', async () => {
    const { user } = await browser.open('/nfts/add');
    await user.type(field('Collection'), CARDS);
    await user.click(button('Look it up'));
    await screen.findByRole('button', { name: 'Add all 2' });
    await user.type(field('Number of the item'), '9');
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });
});

describe('with it', () => {
  test('the gallery has pictures, and strangers wait outside', async () => {
    await connect(nft(), STAMP, VOUCHER);
    const { user } = await browser.open('/nfts');
    await waitFor(() => {
      expect(tiles()).toEqual(['Sunset KiwiKiwi Cards', 'Harbour× 12Kiwi Stamps']);
    });
    await waitFor(() => {
      expect(browser.painted).toHaveLength(1);
    });
    expect(browser.painted[0]?.type).toBe('image/jpeg');
    expect(await problems()).toEqual([]);

    await user.click(link(/^1 not in your gallery/));
    await shows('Not in your gallery');
    expect(main()).toContain('Never visit a website because an NFT tells you to.');
    expect(main()).toContain('Claim at (web address)1 item0x9fE467…7fa6e0');
    expect(await problems()).toEqual([]);
    // Nobody asked for the picture of the stranger.
    expect(browser.server.asked.filter((one) => one.endsWith('/picture'))).toHaveLength(1);

    await user.click(button('Show Claim at (web address)'));
    await sees('Claim at (web address) is in your gallery now.');
    await sees('Nothing.');
    await user.click(link('Back'));
    await waitFor(() => {
      expect(tiles()).toContain('<b>Voucher</b>Unverified');
    });
  });

  test('whatever somebody writes into an NFT stays text', async () => {
    const evil = '<img src=x onerror=alert(1)> [click](https://evil.example) javascript:alert(1)';
    await connect(
      nft({ name: evil.slice(0, 80), description: evil, traits: [{ name: evil, value: evil }] }),
    );
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^<img src=x/ }));
    await sees('Ethereum confirms that this is yours.');
    expect(main()).toContain(evil);
    expect(document.querySelectorAll('main img, main iframe, main script')).toHaveLength(0);
    const targets = [...document.querySelectorAll('a')].map((one) => one.getAttribute('href'));
    expect(targets.every((target) => target?.startsWith('#/'))).toBe(true);
    // Chrome keeps the address and the title of every page.
    expect(window.location.hash).toBe('#/nfts/item');
    expect(document.title).toBe('NFT | Kiwi Wallet');
  });

  test('an NFT says everything about itself, and can be hidden with its collection', async () => {
    await connect(nft());
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Sunset Kiwi/ }));
    await shows('Sunset Kiwi');
    await sees('Ethereum confirms that this is yours.');
    const about = within(screen.getByRole('region', { name: 'Collection' }));
    expect(about.getByText('Items').nextElementSibling?.textContent).toBe('2');
    expect(main()).toContain('One of a kind (ERC-721)');
    expect(screen.getByRole('region', { name: 'Properties' }).textContent).toContain('FruitKiwi');
    expect(screen.queryByText(/genuine/)).toBeNull();
    await screen.findByRole('img', { name: 'Picture of Sunset Kiwi' });
    expect(await problems()).toEqual([]);

    await user.click(button('Hide this collection'));
    await sees('Nothing in your gallery yet.');
    await user.click(link(/^1 not in your gallery/));
    await sees('1 item, hidden by you');
  });

  test('sending shows everything once more', async () => {
    await connect(nft(), STAMP);
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Sunset Kiwi/ }));
    await user.click(link('Send'));
    await shows('Send Sunset Kiwi');
    expect(screen.queryByLabelText('How many')).toBeNull();
    await user.type(field('To'), 'alice');
    await user.click(button('Continue'));
    await sees(/This is not an address/);
    await user.clear(field('To'));
    await user.type(field('To'), ALICE);
    expect(await problems()).toEqual([]);
    await user.click(button('Continue'));

    await shows('Check this before you send');
    expect(main()).toContain('Sunset Kiwi');
    expect(main()).toContain('CollectionKiwi Cards, 0x5FbDB2…180aa3Number7');
    // It has no price, and it is not nothing either.
    expect(main()).not.toMatch(/\b0 ETH/);
    expect(await problems()).toEqual([]);
    await user.click(link('Back'));
    expect(field('To').value).toBe(ALICE);
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('button', { name: 'Send now' }));
    await shows('Sending Sunset Kiwi');
    chain().mine();
    await waitFor(
      () => {
        expect(heading()).toBe('Sent Sunset Kiwi');
      },
      { timeout: 8_000 },
    );
    await user.click(link('Back'));
    await sees('Sunset Kiwi');
    expect(main()).toContain('To 0x3C44Cd…4293BC');
  }, 20_000);

  test('of several, the user says how many', async () => {
    await connect(STAMP);
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Harbour/ }));
    await user.click(link('Send'));
    await user.type(field('To'), ALICE);
    await user.type(field('How many'), '13');
    await user.click(button('Continue'));
    await sees('You have 12 of these.');
    await user.click(button('All'));
    expect(field('How many').value).toBe('12');
    await user.click(button('Continue'));
    await shows('Check this before you send');
    expect(main()).toContain('12 × Harbour');
  });

  test('whoever comes back from an item is where they were', async () => {
    const others = Array.from({ length: 3 }, (_, at) => nft({ id: String(20 + at), name: '' }));
    const owned = Object.fromEntries([7, 20, 21, 22].map((id) => [id, { [FIRST]: 1n }]));
    chain().addCollection(CARDS, { standard: 'erc721', name: 'Kiwi Cards' }, owned);
    await connect(nft());
    browser.server.shown.nfts = {
      '': { nfts: [nft()], next: 'a', isCurrent: true },
      a: { nfts: others, next: null, isCurrent: true },
    };
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    await user.click(await screen.findByRole('link', { name: /^Kiwi Cards #21/ }));
    await shows('Kiwi Cards #21');
    await user.click(link('Back'));
    // Without waiting for anybody.
    expect(tiles()).toHaveLength(4);
    expect(document.activeElement?.textContent).toBe('Kiwi Cards #21Kiwi Cards');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    // A change in the wallet does not throw the later pages away.
    await act(() => browser.service.renameAccount({ address: FIRST, name: 'Main' }));
    await browser.finish();
    expect(tiles()).toHaveLength(4);
    await user.click(link('Kiwi Wallet, start page'));
    await user.click(await screen.findByRole('link', { name: 'Open the gallery' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });

  test('a picture that only a later page knows takes the place of the pattern', async () => {
    await (await browser.service.addNfts({ contract: CARDS, id: '7' })).run(directly);
    await connect(nft());
    browser.server.shown.nfts = {
      '': { nfts: [STAMP], next: 'a', isCurrent: true },
      a: { nfts: [nft()], next: null, isCurrent: true },
    };
    const { user } = await browser.open('/nfts');
    await waitFor(() => {
      expect(tiles()).toEqual(['Kiwi Cards #7Unverified', 'Harbour× 12Kiwi Stamps']);
    });
    await user.click(button('Show more'));
    await waitFor(() => {
      expect(tiles()).toEqual(['Sunset KiwiKiwi Cards', 'Harbour× 12Kiwi Stamps']);
      expect(browser.painted).toHaveLength(1);
      expect(document.querySelector('main canvas')?.className).not.toContain('opacity-0');
    });
  });

  test('if a later page does not come any more, nothing disappears', async () => {
    await connect(nft());
    browser.server.shown.nfts = {
      '': { nfts: [nft()], next: 'a', isCurrent: true },
      a: { nfts: [STAMP], next: 'b', isCurrent: true },
    };
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('button', { name: 'Show more' }));
    await waitFor(() => {
      expect(tiles()).toHaveLength(2);
    });
    // The next page is one that the server does not have.
    await user.click(button('Show more'));
    await sees('The server does not answer. Please try again later.');
    delete browser.server.shown.nfts['a'];
    await act(() => browser.service.renameAccount({ address: FIRST, name: 'Main' }));
    await sees('Kiwi could not ask again, so this may be out of date.');
    expect(tiles()).toHaveLength(2);
  });

  test('what belongs to another network or account never shows up', async () => {
    await connect(nft());
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Sunset Kiwi/ }));
    await shows('Sunset Kiwi');
    // Somebody chooses another network in another window, and the server takes its time.
    const held: (() => void)[] = [];
    browser.server.before.answer = () =>
      new Promise<void>((resolve) => {
        held.push(resolve);
      });
    await act(() => browser.service.selectNetwork({ chainId: 137 }));
    await shows('NFTs on Polygon');
    await sees('Looking for your NFTs.');
    expect(screen.queryByRole('list', { name: 'Gallery' })).toBeNull();
    await act(() => browser.service.selectNetwork({ chainId: 1 }));
    await shows('NFTs on Ethereum');
    expect(tiles()).toHaveLength(1);
    await act(() => browser.service.addAccount({}));
    await sees(/This account is not connected to your server/);
    expect(screen.queryByRole('list', { name: 'Gallery' })).toBeNull();
    // What arrives now is about somebody else.
    delete browser.server.before.answer;
    for (const answer of held) answer();
    await browser.finish();
    expect(screen.queryByRole('list', { name: 'Gallery' })).toBeNull();
  });

  test('an answer that comes too late changes nothing', async () => {
    const owned = { 7: { [FIRST]: 1n } };
    const polygon = browser.internet.chain(137);
    polygon.addCollection(CARDS, { standard: 'erc721', name: 'Kiwi Cards' }, owned);
    await connect(nft());
    let release: (() => void) | undefined;
    browser.server.before.answer = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await browser.open('/nfts');
    await sees('Looking for your NFTs.');
    await waitFor(() => {
      expect(release).toBeDefined();
    });
    delete browser.server.before.answer;
    await act(() => browser.service.selectNetwork({ chainId: 137 }));
    await waitFor(() => {
      expect(tiles()).toHaveLength(1);
    });
    // This one was for Ethereum.
    release?.();
    await browser.finish();
    expect(tiles()).toHaveLength(1);
  });

  test('something that was sold cannot be sent', async () => {
    await connect(nft());
    const { user } = await browser.open('/nfts');
    const tile = await screen.findByRole('link', { name: /^Sunset Kiwi/ });
    chain().addCollection(CARDS, { standard: 'erc721', name: 'Cards' }, { 7: { [ALICE]: 1n } });
    await user.click(tile);
    await sees('Ethereum says that this is no longer yours.');
    expect(screen.queryByRole('link', { name: 'Send' })).toBeNull();
  });

  test('a problem is said, and what was there stays', async () => {
    await connect(nft());
    browser.server.shown.nfts = {};
    const { unmount } = await browser.open('/nfts');
    await sees('The server does not answer. Only what you added by hand is here.');
    browser.server.shown.nfts = { '': { nfts: [nft()], next: null, isCurrent: false } };
    await act(() => browser.service.renameAccount({ address: FIRST, name: 'Main' }));
    await sees(/The server only knows what you had some time ago/);
    expect(tiles()).toHaveLength(1);
    browser.server.shown.nfts = {};
    await act(() => browser.service.renameAccount({ address: FIRST, name: 'Other' }));
    await sees('Kiwi could not ask again, so this may be out of date.');
    expect(tiles()).toHaveLength(1);
    browser.server.shown.nfts = undefined;
    await act(() => browser.service.renameAccount({ address: FIRST, name: 'Main' }));
    await sees(/Your server does not look for NFTs on Ethereum/);
    unmount();

    // Now there is something to ask the blockchain about, but nobody to ask.
    browser.server.shown.nfts = { '': { nfts: [nft()], next: null, isCurrent: true } };
    browser.internet.disconnect();
    await browser.open('/nfts');
    await sees(/Kiwi could not find out what you own on Ethereum/);
  });

  test('without a picture that can be shown there is a pattern', async () => {
    await connect(nft());
    browser.server.shown.pictures.set(`${CARDS} 7`, new TextEncoder().encode('<svg/>'));
    await browser.open('/nfts');
    await waitFor(() => {
      expect(document.querySelector('main canvas')).toBeNull();
      expect(document.querySelectorAll('main ul[aria-label=Gallery] svg path')).toHaveLength(25);
    });
    expect(browser.painted).toEqual([]);
  });

  test('a locked page forgets all of it, and nobody can link to an item', async () => {
    await connect(nft());
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Sunset Kiwi/ }));
    await shows('Sunset Kiwi');
    await user.click(button('Lock'));
    await shows('Unlock Kiwi');
    expect(useWallet.getState()).toMatchObject({ gallery: undefined, chosen: undefined });
    const pictures = () => browser.server.asked.filter((one) => one.endsWith('/picture')).length;
    const before = pictures();
    await user.type(field('Password'), PASSWORD);
    await user.click(button('Unlock'));
    // Back to the address where the user was, but without the item.
    await shows('NFTs on Ethereum');
    await waitFor(() => {
      expect(tiles()).toHaveLength(1);
    });
    await waitFor(() => {
      expect(pictures()).toBe(before + 1);
    });
    await browser.finish();
    for (const path of ['/nfts/item', '/nfts/send']) {
      cleanup();
      await browser.open(path);
      await shows('NFTs on Ethereum');
      await browser.finish();
    }
  });
});

describe('several pages', () => {
  const view = (id: string, change: Partial<NftView> = {}) =>
    ({ ...nft({ id }), amount: '1', isAdded: false, ...change }) as NftView;
  const page = (nfts: NftView[], others: NftsView['others'] = []): NftsView => ({
    nfts,
    others,
    next: null,
    source: 'server',
  });

  test('become one gallery', () => {
    const other = { contract: BAIT, name: 'Bait', isHidden: false };
    const merged = mergePages([
      page([view('1', { name: '', hasPicture: false }), view('2')], [{ ...other, count: 3 }]),
      page([view('3'), view('1', { name: 'Known after all' })], [{ ...other, count: 4 }]),
    ]);
    expect(merged.nfts.map(({ id, name }) => [id, name])).toEqual([
      ['1', 'Known after all'],
      ['2', 'Sunset Kiwi'],
      ['3', 'Sunset Kiwi'],
    ]);
    expect(merged.others).toEqual([{ ...other, count: 7 }]);
  });

  test('an item without a name goes by its collection and its number', () => {
    const name = (change: Partial<NftView>) => nameItem(view('7', change));
    expect(name({})).toBe('Sunset Kiwi');
    expect(name({ name: '' })).toBe('Kiwi Cards #7');
    expect(name({ name: '', collection: '' })).toBe('Item #7');
    expect(name({ name: '', id: '9'.repeat(78) })).toBe('Kiwi Cards #999999…999999');
  });

  test('a number that nobody could read is made short', () => {
    expect(['1', '12000', '9'.repeat(78)].map(shortCount)).toEqual([
      '1',
      '12,000',
      '999999…999999',
    ]);
  });
});

describe('permissions to move them', () => {
  const OPENSEA = '0x1E0049783F008A0085193E00003D00cd54003c71';
  const BROKEN = '0x9A1D00bEd7CD04BCDA516d721A596eb22Aac6834';
  const permissions = () =>
    within(screen.getByRole('region', { name: 'For NFTs on Ethereum' })).getAllByRole('listitem');

  test('are listed with who has them, and can be taken back', async () => {
    chain().allow(CARDS, FIRST, OPENSEA);
    chain().allow(STAMPS, FIRST, BROKEN);
    await connect(nft(), STAMP);
    const { user } = await browser.open('/nfts');
    await user.click(await screen.findByRole('link', { name: /^Who may take them/ }));
    await shows('Permissions you gave');
    await sees(/the 2 collections in your gallery about OpenSea, Magic Eden \(2024\), Blur/);
    const [stamps, cards] = permissions();
    expect(stamps?.textContent).toMatch(/^Kiwi StampsEverything in it, now and later/);
    expect(stamps?.textContent).toMatch(/Thieves have found a way/);
    expect(cards?.textContent).toMatch(/^Kiwi CardsEverything.*OpenSea, with this contract:0x1E00/);
    expect(cards?.textContent).not.toMatch(/Thieves/);
    expect(await problems()).toEqual([]);

    await user.click(button('Take it back: Kiwi Cards, OpenSea'));
    await shows('Take back this permission');
    const who = screen.getByRole('region', { name: 'May no longer take your Kiwi Cards' });
    expect(who.textContent).toContain(OPENSEA);
    expect(main()).toContain('CollectionKiwi Cards, 0x5FbDB2…180aa3');
    expect(main()).not.toContain('0 ETH');
    expect(await problems()).toEqual([]);
    await user.click(button('Take it back'));
    await shows('Permission for Kiwi Cards');
    expect(main()).toContain('Taken back from');
    expect(chain().waiting()).toHaveLength(1);
    chain().mine();
    cleanup();
    await browser.open('/permissions');
    await sees(/Others can be missing here/);
    expect(permissions()).toHaveLength(1);
  });

  test('for a single item end with nobody', async () => {
    chain().allow(CARDS, FIRST, ALICE, 7n);
    await connect(nft());
    const { user } = await browser.open('/permissions');
    await sees('Only the item with the number 7');
    await sees(/asked the collection in your gallery about/);
    await user.click(button('Take it back: Kiwi Cards #7, 0x3C44Cd…4293BC'));
    await shows('Take back this permission');
    await sees('Kiwi Cards #7');
    expect(main()).not.toContain('0x0000');
    await user.click(button('Take it back'));
    await shows('Permission for Kiwi Cards #7');
    await sees('Nobody may take it any longer.');
    await user.click(link('Back'));
    await sees('Nobody may take it any longer');
    expect(await problems()).toEqual([]);
  });

  test('say what they are based on, also if that is nothing', async () => {
    await browser.open('/permissions');
    await sees('Your gallery on Ethereum is empty, so there was nothing to ask about.');
    await sees(/A blockchain has no list of them. The optional server can keep one./);
    expect(screen.queryByText(/Others can be missing here/)).toBeNull();
  });

  test('are unknown while nobody answers', async () => {
    await connect(nft());
    browser.internet.disconnect();
    await browser.open('/permissions');
    await sees('Kiwi could not ask Ethereum. Please try again later.');
    expect(screen.queryByText('None that Kiwi knows of.')).toBeNull();
  });
});
