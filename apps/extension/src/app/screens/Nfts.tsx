import { buttonVariants, cn, Exact, Notice, SeedMark, shortAddress } from '@kiwi-wallet/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';

import type { FoundNfts, NftView, OtherCollection } from '../../protocol.ts';
import { CopyButton } from '../address.tsx';
import { useAnswer, usePlace } from '../answers.ts';
import { send } from '../client.ts';
import { TextField } from '../fields.tsx';
import { Form, Submit } from '../Form.tsx';
import { Choice, Screen } from '../layout.tsx';
import { useNetwork } from '../network.tsx';
import {
  countItems,
  keyOf,
  nameItem,
  shortCount,
  shortId,
  useChosenNft,
  useGallery,
} from '../nfts.ts';
import { Picture } from '../picture.tsx';
import { request, useOpenWallet, useWallet } from '../wallet.ts';
import { Fact, Looking } from './parts.tsx';
import { AmountInput, RecipientField } from './Send.tsx';

/** The NFTs of the account in use, on the network in use. */
export function Nfts() {
  const { name } = useNetwork();
  const { nfts, others, loadMore, ...rest } = useGallery();
  const count = countItems(others);
  return (
    <Screen title={`NFTs on ${name}`} windowTitle="NFTs" back="/">
      <Source {...rest} />
      {nfts && nfts.length > 0 && (
        <ul aria-label="Gallery" className="grid grid-cols-2 gap-x-4 gap-y-6">
          {nfts.map((nft) => (
            <Tile key={keyOf(nft)} nft={nft} />
          ))}
        </ul>
      )}
      {nfts?.length === 0 && <p className="text-moss">Nothing in your gallery yet.</p>}
      {!nfts && !rest.hasFailed && <Looking>Looking for your NFTs.</Looking>}
      {loadMore && <More onLoad={loadMore} />}
      <ul>
        {count > 0 && (
          <Choice to="/nfts/others" title={`${count.toLocaleString('en')} not in your gallery`}>
            Nobody vouches for them, or you have hidden them.
          </Choice>
        )}
        <Choice to="/nfts/add" title="Add one by hand">
          You need the address of its collection.
        </Choice>
      </ul>
    </Screen>
  );
}

const More = ({ onLoad }: { readonly onLoad: () => Promise<void> }) => (
  <Form className="flex flex-col items-start gap-3" onSubmit={onLoad}>
    <Submit variant="secondary" size="small" busy="Loading…">
      Show more
    </Submit>
  </Form>
);

/** Says where the list comes from, and above all what may be missing in it. */
function Source({
  source,
  hasFailed,
}: Pick<ReturnType<typeof useGallery>, 'source' | 'hasFailed'>) {
  const { services } = useOpenWallet();
  const { name } = useNetwork();
  if (hasFailed) {
    return (
      <Notice>
        {source === undefined
          ? `Kiwi could not find out what you own on ${name}. Please try again later.`
          : 'Kiwi could not ask again, so this may be out of date.'}
      </Notice>
    );
  }
  switch (source) {
    case 'failed':
      return <Notice>The server does not answer. Only what you added by hand is here.</Notice>;
    case 'earlier':
      return (
        <Notice>The server only knows what you had some time ago. Something may be missing.</Notice>
      );
    case 'unsupported':
      return (
        <p className="text-moss">
          Your server does not look for NFTs on {name}. Only what you add by hand is here.
        </p>
      );
    case 'off':
      return (
        <p className="text-moss">
          {services
            ? 'This account is not connected to your server, so only what you add by hand is here.'
            : 'Kiwi cannot search a blockchain for what you own. The optional server can, and you can add your NFTs by hand.'}{' '}
          <Link to="/services" className="text-kiwi underline underline-offset-4">
            {services ? 'Connect it' : 'See what that is'}
          </Link>
        </p>
      );
    case 'server':
    case undefined:
      return null;
  }
}

function Tile({ nft }: { readonly nft: NftView }) {
  const place = usePlace();
  const link = useRef<HTMLAnchorElement>(null);
  const chosen = useChosenNft();
  const { collection, amount, isKnown } = nft;
  // Whoever comes back from an item goes on where they were.
  const [wasOpen] = useState(chosen !== undefined && keyOf(chosen) === keyOf(nft));
  useEffect(() => {
    if (wasOpen) link.current?.focus();
  }, [wasOpen]);
  return (
    <li className="min-w-0">
      <Link
        ref={link}
        to="/nfts/item"
        onClick={() => {
          useWallet.setState({ chosen: { place, nft } });
        }}
        className="group flex flex-col gap-2 rounded-sm"
      >
        <Picture nft={nft} />
        <span className="min-w-0">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate font-medium group-hover:text-kiwi">{nameItem(nft)}</span>
            {amount !== '1' && (
              <span className="shrink-0 text-sm text-moss">× {shortCount(amount)}</span>
            )}
          </span>
          <span className={cn('block truncate text-sm', isKnown ? 'text-moss' : 'text-amber')}>
            {isKnown ? collection : 'Unverified'}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Everything about one NFT. Whose it is, Kiwi asks the blockchain again. */
export function NftDetails() {
  const nft = useChosenNft();
  return nft ? <Details nft={nft} /> : <Navigate to="/nfts" replace />;
}

const KIND: Record<NftView['standard'], string> = {
  erc721: 'One of a kind (ERC-721)',
  erc1155: 'There can be several (ERC-1155)',
};

function Details({ nft }: { readonly nft: NftView }) {
  const { name: network } = useNetwork();
  const { contract, id, standard, collection, isKnown, isAdded } = nft;
  const { answer, hasFailed } = useAnswer('getNft', { contract, id }, { followsWallet: true });
  const isGone = answer?.amount === '0';
  // The contract itself knows best, but most only know a web address, and Kiwi does not open that.
  const { description, traits } = answer?.words ?? nft;
  return (
    <Screen title={nameItem(nft)} windowTitle="NFT" back="/nfts">
      <div className="flex flex-col gap-2">
        <Picture key={keyOf(nft)} nft={nft} isLarge />
      </div>
      <p className="flex items-center gap-3" role="status">
        <SeedMark
          className={cn('h-5', !answer ? 'text-edge' : isGone ? 'text-amber' : 'text-kiwi')}
        />
        <span>{describeOwner(answer?.amount, hasFailed, network)}</span>
      </p>
      {!isKnown && (
        <Notice>
          Kiwi cannot tell whether this collection is genuine. Its name, its picture and its
          promises can all be made up.
        </Notice>
      )}
      {!isGone && (
        <Link to="/nfts/send" className={buttonVariants()}>
          Send
        </Link>
      )}
      {description !== '' && <p className="leading-relaxed break-words">{description}</p>}
      {traits.length > 0 && (
        <Part title="Properties">
          {/* Both sides can be a single long word. */}
          <dl className="grid grid-cols-[minmax(0,max-content)_minmax(50%,1fr)] gap-x-5 gap-y-1.5 break-words">
            {traits.map(({ name, value }, at) => (
              <Fact key={at} title={name || String(at + 1)}>
                {value}
              </Fact>
            ))}
          </dl>
        </Part>
      )}
      <Part title="Collection">
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
          <Fact title="Name">{collection || 'None'}</Fact>
          {answer?.total != null && <Fact title="Items">{shortCount(answer.total)}</Fact>}
          <Fact title="Kind">{KIND[standard]}</Fact>
          <Fact title="Number">
            <span className="break-all">{id}</span>
          </Fact>
        </dl>
        <Exact text={contract} perLine={5} />
        <CopyButton text={contract} className="self-start">
          Copy address
        </CopyButton>
      </Part>
      <TakeOut contract={contract} id={id} isAdded={isAdded} />
    </Screen>
  );
}

function describeOwner(amount: string | undefined, hasFailed: boolean, network: string): string {
  if (amount === undefined) {
    return hasFailed ? `Kiwi could not ask ${network} whose this is.` : `Asking ${network}…`;
  }
  if (amount === '0') return `${network} says that this is no longer yours.`;
  const what = amount === '1' ? 'this is' : `${shortCount(amount)} of these are`;
  return `${network} confirms that ${what} yours.`;
}

const Part = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-3 border-t border-line pt-5">
    <h2 className="font-medium">{title}</h2>
    {children}
  </section>
);

/** Only changes what Kiwi shows. The item stays where it is. */
function TakeOut({ contract, id, isAdded }: Pick<NftView, 'contract' | 'id' | 'isAdded'>) {
  const navigate = useNavigate();
  return (
    <Form
      className="-ml-3 flex flex-col items-start gap-3"
      onSubmit={async () => {
        await (isAdded
          ? request('removeNft', { contract, id })
          : request('chooseCollection', { contract, isShown: false }));
        await navigate('/nfts', { replace: true });
      }}
    >
      <Submit variant="quiet" size="small" busy="Hiding…">
        {isAdded ? 'Take it out of the gallery' : 'Hide this collection'}
      </Submit>
    </Form>
  );
}

/** What is not in the gallery. No pictures and no web addresses, because that is how the traps work. */
export function OtherNfts() {
  const { others, nfts, loadMore } = useGallery();
  const [moved, setMoved] = useState<string>();
  return (
    <Screen
      title="Not in your gallery"
      back="/nfts"
      intro="Anybody can send you an NFT. Most of these are advertising or traps, so Kiwi shows no pictures of them and leaves out web addresses. Never visit a website because an NFT tells you to."
    >
      <p role="status" className={cn(moved === undefined && 'sr-only')}>
        {moved !== undefined && `${moved} is in your gallery now.`}
      </p>
      {others.length > 0 ? (
        <ul aria-label="Collections">
          {others.map((collection) => (
            <Other
              key={collection.contract}
              collection={collection}
              onShow={async () => {
                const { contract } = collection;
                await request('chooseCollection', { contract, isShown: true });
                setMoved(titleOf(collection));
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="text-moss">{nfts ? 'Nothing.' : '…'}</p>
      )}
      {loadMore && <More onLoad={loadMore} />}
    </Screen>
  );
}

const titleOf = ({ name, contract }: OtherCollection) => name || shortAddress(contract);

function Other({
  collection,
  onShow,
}: {
  readonly collection: OtherCollection;
  readonly onShow: () => Promise<void>;
}) {
  const { contract, count, isHidden } = collection;
  return (
    <li className="flex items-center justify-between gap-4 border-t border-line py-3 last:border-b">
      <div className="min-w-0">
        <p className="font-medium break-words">{titleOf(collection)}</p>
        <p className="text-sm text-moss">
          {count === 1 ? '1 item' : `${count.toLocaleString('en')} items`}
          {isHidden && ', hidden by you'}
        </p>
        <p className="font-mono text-sm text-moss" title={contract}>
          {shortAddress(contract)}
        </p>
      </div>
      <Form className="flex shrink-0 flex-col items-end gap-2" onSubmit={onShow}>
        <Submit
          variant="secondary"
          size="small"
          busy="Moving…"
          aria-label={`Show ${titleOf(collection)}`}
        >
          Show
        </Submit>
      </Form>
    </li>
  );
}

/** For what no server knows about, or for people without one. */
export function AddNft() {
  const { name } = useNetwork();
  const [found, setFound] = useState<{ wish: { contract: string; id: string }; nfts: FoundNfts }>();
  return (
    <Screen
      title="Add an NFT by hand"
      back="/nfts"
      intro={`Kiwi asks ${name} whether it is yours, and what it is called.`}
    >
      <Form
        onSubmit={async (field) => {
          setFound(undefined);
          const wish = { contract: field('contract').trim(), id: field('id').trim() };
          setFound({ wish, nfts: await send('findNfts', wish) });
        }}
      >
        <TextField
          name="contract"
          label="Collection"
          hint="The address of its contract. It starts with 0x."
          spellCheck={false}
          autoCapitalize="none"
          className="font-mono text-sm"
          onChange={() => {
            setFound(undefined);
          }}
        />
        <TextField
          name="id"
          label="Number of the item"
          hint="You can leave this empty. Some collections can say themselves what you own."
          spellCheck={false}
          autoCapitalize="none"
          onChange={() => {
            setFound(undefined);
          }}
        />
        <Submit variant={found ? 'secondary' : 'primary'} busy="Asking the network…">
          Look it up
        </Submit>
      </Form>
      {found && <Found wish={found.wish} found={found.nfts} />}
    </Screen>
  );
}

const MOST_SHOWN = 6;

function Found({
  wish,
  found: { contract, collection, nfts },
}: {
  readonly wish: { readonly contract: string; readonly id: string };
  readonly found: FoundNfts;
}) {
  const navigate = useNavigate();
  const more = nfts.length - MOST_SHOWN;
  return (
    <Form
      onSubmit={async () => {
        await request('addNfts', wish);
        await navigate('/nfts', { replace: true });
      }}
    >
      <section aria-label="Found" className="flex flex-col gap-3" aria-live="polite">
        <div>
          <p className="text-2xl font-medium tracking-tight break-words">
            {collection || 'A collection without a name'}
          </p>
          <p className="font-mono text-sm text-moss" title={contract}>
            {shortAddress(contract)}
          </p>
        </div>
        <ul>
          {nfts.slice(0, MOST_SHOWN).map(({ id, name, amount }) => (
            <li
              key={id}
              className="flex items-baseline justify-between gap-4 border-t border-line py-2.5 last:border-b"
            >
              <span className="min-w-0 truncate">{name || 'Item'}</span>
              <span className="shrink-0 text-moss">
                {amount !== '1' && `${shortCount(amount)} × `}#{shortId(id)}
              </span>
            </li>
          ))}
        </ul>
        {more > 0 && <p className="text-sm text-moss">And {more} more.</p>}
      </section>
      <Notice>
        Anybody can make a collection with any name. Add it only if you know where it is from.
      </Notice>
      <Submit busy="Adding…">
        {nfts.length === 1 ? 'Add it to the gallery' : `Add all ${String(nfts.length)}`}
      </Submit>
    </Form>
  );
}

/** Somebody else gets the item. Everything is shown once more before that happens. */
export function SendNft() {
  const nft = useChosenNft();
  return nft ? <Transfer nft={nft} /> : <Navigate to="/nfts" replace />;
}

function Transfer({ nft }: { readonly nft: NftView }) {
  const navigate = useNavigate();
  const { accounts, selected } = useOpenWallet();
  const { chainId, name: network } = useNetwork();
  const { contract, id } = nft;
  const token = keyOf(nft);
  const last = useWallet(({ wish }) =>
    wish?.chainId === chainId && wish.token === token ? wish : undefined,
  );
  const [to, setTo] = useState(last?.to ?? '');
  const [amount, setAmount] = useState(last?.amount ?? (nft.amount === '1' ? '1' : ''));
  const account = accounts.find(({ address }) => address === selected);
  return (
    <Screen
      title={`Send ${nameItem(nft)}`}
      windowTitle="Send an NFT"
      back="/nfts/item"
      intro={`From ${account?.name ?? 'your account'}, on ${network}. You see everything once more before anything is sent.`}
    >
      <Form
        onSubmit={async () => {
          const wish = { to, amount: amount.trim() };
          const review = await send('prepareNftTransfer', {
            contract,
            id,
            name: nft.name,
            ...wish,
          });
          useWallet.setState({ review, wish: { chainId, token, ...wish } });
          await navigate('/send/review');
        }}
      >
        <RecipientField value={to} onChange={setTo} />
        {nft.amount !== '1' && (
          <AmountInput
            label="How many"
            hint={`You have ${shortCount(nft.amount)} of them.`}
            all={nft.amount}
            inputMode="numeric"
            value={amount}
            onChange={setAmount}
          />
        )}
        <Submit busy="Checking…">Continue</Submit>
      </Form>
    </Screen>
  );
}
