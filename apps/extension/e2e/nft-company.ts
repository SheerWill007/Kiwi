import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';

import { listen } from '../../../packages/blockchain-sdk/test/ports.ts';

/** What the operator of a server gets from the company. Nobody else may ever see it. */
export const COMPANY_KEY = 'a-key-of-the-operator';

type Color = readonly [red: number, green: number, blue: number];

/** A square picture as a PNG file, with a colour for every pixel. */
export function png(side: number, color: (x: number, y: number) => Color): Buffer {
  const size = (number: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(number);
    return bytes;
  };
  const chunk = (type: string, data: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    return Buffer.concat([size(data.length), named, size(crc32(named))]);
  };
  const line = Array.from({ length: side }, (_, at) => at);
  const pixels = Buffer.from(line.flatMap((y) => [0, ...line.flatMap((x) => color(x, y))]));
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    // Eight bits for each of red, green and blue.
    chunk('IHDR', Buffer.concat([size(side), size(side), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** What is different about an NFT. The rest is made up. */
export interface Described {
  readonly contract: string;
  readonly id: string;
  readonly standard?: 'ERC721' | 'ERC1155';
  readonly collection?: string;
  readonly name?: string;
  readonly description?: string;
  readonly isKnown?: boolean;
  /** Where its picture is: the name of a copy at the company, or an address somewhere else. */
  readonly picture?: string;
  /** What its creator has written, which can be anything. */
  readonly metadata?: object;
}

/** A server that only notes who comes by, such as the website of somebody who makes NFTs. */
export async function startWitness() {
  const visits: string[] = [];
  const server = createServer(({ url = '' }, response) => {
    visits.push(url);
    response.setHeader('access-control-allow-origin', '*');
    response.end('<script>alert(1)</script>');
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${String(port)}`,
    visits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Stands in for the company that says who owns which NFT. The operator of a server has an account there. */
export async function startNftCompany() {
  /** Every question, and whether it came with the key. */
  const asked: { readonly path: string; readonly hasKey: boolean }[] = [];
  /** The copies of pictures that the company keeps, by name. */
  const copies = new Map<string, Buffer | string>();
  let owned: readonly Described[] = [];
  let url = '';

  const describe = (nft: Described) => {
    const { contract, id, standard = 'ERC721', isKnown = true, picture, metadata = {} } = nft;
    const image = picture?.includes(':') ? picture : `${url}/copies/${picture ?? ''}`;
    return {
      contract: {
        address: contract,
        name: nft.collection ?? null,
        openSeaMetadata: { safelistRequestStatus: isKnown ? 'verified' : 'not_requested' },
      },
      tokenId: id,
      tokenType: standard,
      name: nft.name ?? null,
      description: nft.description ?? null,
      image: picture === undefined ? {} : { thumbnailUrl: image, pngUrl: image, cachedUrl: image },
      raw: { metadata },
    };
  };

  const server = createServer(({ url: path = '', headers }, response) => {
    asked.push({ path, hasKey: headers.authorization === `Bearer ${COMPANY_KEY}` });
    if (path.startsWith('/nft/v3/getNFTsForOwner?')) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ownedNfts: owned.map(describe), pageKey: null }));
      return;
    }
    const copy = copies.get(path.replace('/copies/', ''));
    response.statusCode = copy === undefined ? 404 : 200;
    response.end(copy);
  });
  url = `http://127.0.0.1:${String(await listen(server))}`;
  return {
    url,
    asked,
    copies,
    /** What the company believes that everybody owns. */
    list: (nfts: readonly Described[]) => (owned = nfts),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
