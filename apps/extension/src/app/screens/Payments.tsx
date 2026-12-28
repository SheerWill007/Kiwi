import { cn, Notice, SeedMark } from '@kiwi-wallet/ui';

import type { PaymentView } from '../../protocol.ts';
import { CopyButton, shortAddress } from '../address.tsx';
import { short } from '../numbers.ts';
import { useOpenWallet } from '../wallet.ts';
import { Fact, Person } from './parts.tsx';

/** A payment that the optional server has found. It opens in place, because its address does not belong in a link. */
export function PaymentRow({ payment }: { readonly payment: PaymentView }) {
  const { accounts } = useOpenWallet();
  const { hash, block, time, isIncoming, other, token, amount, symbol } = payment;
  const name = accounts.find(({ address }) => address === other)?.name;
  const warning = warningAbout(payment);
  return (
    <li className="border-t border-line last:border-b">
      <details>
        <summary className="group -mx-3 flex cursor-pointer list-none items-center gap-3.5 rounded-sm px-3 py-2.5 transition-colors duration-[120ms] hover:bg-panel">
          <SeedMark className={cn('h-4', warning === undefined ? 'text-kiwi' : 'text-amber')} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium group-hover:text-kiwi">
              {isIncoming ? '+' : '−'}
              {short(amount)} {symbol}
            </span>
            <span className="block truncate text-sm text-moss">
              {other === null
                ? 'From a contract'
                : `${isIncoming ? 'From' : 'To'} ${name ?? shortAddress(other)}`}
            </span>
          </span>
          <span className="text-right text-sm">
            <span className={cn('block', warning !== undefined && 'text-amber')}>
              {warning === undefined ? (isIncoming ? 'Arrived' : 'Sent elsewhere') : 'Be careful'}
            </span>
            <span className="block text-moss">{new Date(time).toLocaleDateString('en-GB')}</span>
          </span>
        </summary>
        <div className="flex flex-col gap-5 pt-2 pb-5">
          {warning !== undefined && <Notice>{warning}</Notice>}
          {other !== null && (
            <Person title={isIncoming ? 'From' : 'To'} address={other} name={name} />
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5">
            <Fact title="Amount">
              {amount} {symbol}
              {token?.isVerified === false && <span className="text-amber"> (unverified)</span>}
            </Fact>
            <Fact title="Time">{new Date(time).toLocaleString('en-GB')}</Fact>
            <Fact title="Block">{block.toLocaleString('en')}</Fact>
          </dl>
          {hash === null ? (
            <p className="text-sm text-moss">
              A contract paid this. The network does not say in which transaction.
            </p>
          ) : (
            <CopyButton text={hash} className="self-start">
              Copy transaction ID
            </CopyButton>
          )}
        </div>
      </details>
    </li>
  );
}

function warningAbout({ imitates, tokenImitates, symbol }: PaymentView): string | undefined {
  if (imitates !== null) {
    return `This address looks like ${shortAddress(imitates)}, which you know, but it is another one. Scammers pay a little from such addresses and hope that you copy them. Never send anything there.`;
  }
  return tokenImitates === null
    ? undefined
    : `This token calls itself ${symbol}, but it is not the real ${tokenImitates}. Somebody may want to lure you to a website with it.`;
}
