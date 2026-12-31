import { Exact, Notice } from '@kiwi-wallet/ui';

import type { SiteCaution } from '../protocol.ts';

interface CautionsProps {
  readonly cautions: readonly SiteCaution[];
  /** What the token calls itself, if this is about a single one. */
  readonly symbol?: string;
  readonly network: string;
  readonly nameOf: (address: string) => string | undefined;
}

/** What the user should know before they say yes. */
export function Cautions({ cautions, symbol, network, nameOf }: CautionsProps) {
  const lookalike = cautions.find((caution) => caution.kind === 'lookalike');
  if (cautions.length === 0) return null;
  return (
    <Notice>
      <ul className="flex flex-col gap-2">
        {cautions.map((caution) => (
          <li key={JSON.stringify(caution)}>{describe(caution, symbol, network)}</li>
        ))}
      </ul>
      {lookalike && (
        <div className="mt-3">
          <p className="text-moss">
            The one you know
            {nameOf(lookalike.of) !== undefined && `, ${String(nameOf(lookalike.of))}`}:
          </p>
          <Exact text={lookalike.of} perLine={5} />
        </div>
      )}
    </Notice>
  );
}

function describe(caution: SiteCaution, symbol: string | undefined, network: string): string {
  switch (caution.kind) {
    case 'token-contract':
      return 'This is the address of a token itself, not of a person. Tokens sent there are lost.';
    case 'burn':
      return 'Nobody has the key to this address. Whatever you send there is gone.';
    case 'lookalike':
      return 'This address looks like one you know, but it is another one. Scammers make such addresses on purpose. Compare every character.';
    case 'imitation':
      return symbol === undefined
        ? `One of these tokens looks like ${caution.of}, but it is not the real one.`
        : `This token calls itself ${symbol}, but it is not the real ${caution.of}.`;
    case 'contract':
      return 'The recipient is a program, not a person. Make sure that it can handle what you send.';
    case 'unused':
      return `Nobody has used this address on ${network} yet. Make sure that the recipient expects it on this network.`;
    case 'first-time':
      return 'You have not sent anything to this address before. Compare it with the one you were given.';
    case 'less':
      return `The recipient gets only ${caution.received} ${symbol ?? ''}, because this token keeps a part.`;
    case 'unverified':
      return symbol === undefined
        ? 'Kiwi does not know one of these tokens. Its name can be made up.'
        : 'Kiwi does not know this token. Its name can be made up.';
    case 'high-fee':
      return 'The fee is higher than the amount.';
    case 'unusual-fee':
      return `This fee is far higher than usual. Either ${network} is very busy, or the server that Kiwi asked is lying.`;

    case 'much-work':
      return 'This takes far more work than a transfer usually does, and you pay for all of it. Some contracts are made to waste the money of whoever uses them.';

    case 'foreign-letters':
      return 'The name of this website has letters of another alphabet, which is why it looks odd here. Such letters can look like ordinary ones, so it may imitate a website that you know.';
    case 'unreadable':
      return 'This is no text, so nobody can tell you what it means. It could be a promise to give something away.';
    case 'hidden-characters':
      return 'Some characters in here are invisible. Kiwi writes them out, such as [U+200B].';
    case 'other-site':
      return `This signs you in to ${caution.of}, but somebody else is asking. They could then use that website as if they were you.`;
    case 'unproven-site':
      return `This signs you in to ${caution.of}. Kiwi can’t check that the app belongs to it. If it does not, somebody could then use that website as if they were you.`;
    case 'seen-elsewhere':
      return `WalletConnect has seen this app at ${caution.of}, and not where it says that it is. Imitations do that.`;
    case 'reported':
      return 'Others have reported this app as a fraud. It is probably there to steal from you.';
    case 'other-account':
      return 'This names another account than the one that signs.';
    case 'every-network':
      return 'This signature does not say which network it is for, so it may be good on all of them.';
    case 'unknown-purpose':
      return 'Kiwi can show what this says, but not what somebody can do with it. A signature can be worth as much as a transaction.';
    case 'untried':
      return `Kiwi could not try this out on ${network}, so it does not know what would happen.`;
    case 'no-change':
      return 'Kiwi cannot tell what this is for. Nothing changes for you now, but the contract could note something that it uses later.';
    case 'unlimited':
      return `This lets somebody take all ${caution.symbol === null ? 'that you have of a token' : `your ${caution.symbol}`}, now and at any time later. Most apps need only the amount that you want to use.`;
    case 'whole-collection':
      return 'This lets somebody take everything that you have from this collection, now and at any time later.';
    case 'unknown-collection':
      return 'Kiwi cannot tell whether the NFT that arrives is the real one. Anybody can copy a name and a picture. Compare the address of the collection.';
    case 'person':
      return 'There is no app at the address that could take it, only somebody with a key. Real apps do not ask for this.';
  }
}
