import { describe, expect, test } from 'vitest';

import { hideWebAddresses, readOwnWords, readWords } from '../src/nft-metadata.ts';

const NOTHING = { name: '', description: '', traits: [] };

describe('the words of an NFT', () => {
  test('become plain text of a sensible length', () => {
    const words = readWords({
      name: `Kiwi\u202e <img src=x onerror=alert(1)>${'!'.repeat(200)}`,
      description: `Line one\nline\u200b two ${'x'.repeat(5000)}`,
      attributes: [
        { trait_type: 'Fruit', value: 'Kiwi' },
        { trait_type: 'Seeds', value: 12, display_type: 'number' },
        { trait_type: 'Ripe', value: true },
        // Without a name, and in the way that some others write it.
        { value: 'Green' },
        { name: 'Size', value: 'Small' },
      ],
    });
    expect(words.name).toMatch(/^Kiwi <img src=x onerror=alert\(1\)>!+$/);
    expect(words.name).toHaveLength(80);
    expect(words.description).toMatch(/^Line one line two x+$/);
    expect(words.description).toHaveLength(1000);
    expect(words.traits).toEqual([
      { name: 'Fruit', value: 'Kiwi' },
      { name: 'Seeds', value: '12' },
      { name: 'Ripe', value: 'true' },
      { name: '', value: 'Green' },
      { name: 'Size', value: 'Small' },
    ]);
  });

  test.each([
    ['nothing', undefined],
    ['no object', 'Kiwi'],
    ['a list', ['Kiwi']],
    ['objects where words should be', { name: { toString: 'x' }, description: [], attributes: {} }],
    ['properties that are none', { attributes: [null, 1, 'x', { trait_type: 'x', value: {} }] }],
  ])('are empty if there is %s', (_, value) => {
    expect(readWords(value)).toEqual(NOTHING);
  });

  test('stay few, however much there is', () => {
    const attributes = Array.from({ length: 5000 }, (_, at) => ({ trait_type: 'n', value: at }));
    expect(readWords({ attributes }).traits).toHaveLength(50);
    // Invisible characters do not use up the time of the computer.
    expect(readWords({ name: '\u200b'.repeat(2_000_000) }).name).toBe('');
  });
});

describe('what a contract has inside', () => {
  const json = JSON.stringify({ name: 'Kiwi é', image: 'data:image/svg+xml,<svg/>' });
  const base64 = Buffer.from(json).toString('base64');

  test.each([
    ['in Base64', `data:application/json;base64,${base64}`],
    ['with its alphabet', `data:application/json;charset=utf-8;base64,${base64}`],
    ['as it is', `data:application/json,${json}`],
    ['as it is, with the old name of its alphabet', `data:application/json;utf8,${json}`],
    ['encoded like an address', `data:application/json,${encodeURIComponent(json)}`],
    ['with a lonely percent sign', `data:application/json,${json.replace('é', '100%')}`],
  ])('can be read %s', (_, address) => {
    expect(readOwnWords(address)?.name).toMatch(/^Kiwi (?:é|100%)$/);
  });

  test.each([
    ['an address on the web', 'https://example.org/1.json'],
    ['an address without encryption', 'http://example.org/1.json'],
    ['a file in IPFS', 'ipfs://bafybeih2ynqxyxofflwa7epw2rszzrrbjy7ndtotnxqa22ffnggc2xp7za/1'],
    ['a page', 'data:text/html,<script>alert(1)</script>'],
    ['a drawing', 'data:image/svg+xml;base64,PHN2Zy8+'],
    ['code', 'javascript:alert(1)'],
    ['broken Base64', 'data:application/json;base64,%%%'],
    ['no JSON', 'data:application/json,{name:'],
    ['JSON without words', 'data:application/json,{"image":"https://example.org/1.png"}'],
    ['far too much', `data:application/json,{"name":"${'x'.repeat(600_000)}"}`],
    ['nothing', ''],
  ])('is nothing if there is %s', (_, address) => {
    expect(readOwnWords(address)).toBeUndefined();
  });
});

describe('web addresses in names', () => {
  test.each([
    ['Visit shibagain.xyz to claim rewards', 'Visit (web address) to claim rewards'],
    ['Visit bio.link/unilab to claim', 'Visit (web address) to claim'],
    ['https://example.org/a?b=c now', '(web address) now'],
    ['HTTP://EXAMPLE.ORG', '(web address)'],
    ['www.example.org', '(web address)'],
    ['go to sub-domain.example.co.uk: free', 'go to (web address) free'],
    // Dots of other alphabets work in browsers, too.
    ['uni\u3002org and uni\uff0eorg', '(web address) and (web address)'],
    // Some avoid the dot.
    ['boost-eth com', '(web address)'],
    ['bnbwin net reward', '(web address) reward'],
    ['приз.рф', '(web address)'],
    // Whatever stands around it does not help.
    ['(claim.xyz)! Now', '((web address))! Now'],
    ['Claim at drop.xyz\u{1f381}', 'Claim at (web address)'],
    ['Only today: claim.xyz-now.', 'Only today: (web address)'],
    ['vitalik.eth/claim.com', '(web address)'],
    ['me@claim.com', '(web address)'],
    ['claim.xyz..base', '(web address)'],
    ['Go to claim xyz.', 'Go to (web address)'],
    ['at WWW.1.2.3.4', 'at (web address)'],
  ])('disappear from "%s"', (text, expected) => {
    expect(hideWebAddresses(text)).toBe(expected);
  });

  test.each([
    'Bored Kiwi #42',
    'vitalik.eth',
    'nick.base.eth',
    'pay.vitalik.eth',
    'For 500 io.eth',
    'Hello, com',
    'The .com era',
    'U.S.A.',
    'Punk 2.0',
    'No. 7',
    'Compound interest',
    '$2000 USDC',
    '',
  ])('are not seen in "%s"', (text) => {
    expect(hideWebAddresses(text)).toBe(text);
  });

  test.each(['-', '-.', '.-', 'a', 'a.', ' com', 'www.', 'a-b.c', '!', ':', '://', '.'])(
    'take no longer to find in a text that repeats "%s"',
    (part) => {
      const start = performance.now();
      hideWebAddresses(part.repeat(100_000));
      // Usually a few milliseconds. A pattern that tries every combination would need minutes.
      expect(performance.now() - start).toBeLessThan(2_000);
    },
  );
});
