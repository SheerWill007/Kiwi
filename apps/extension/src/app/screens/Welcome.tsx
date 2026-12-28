import { buttonVariants, Notice, SeedRing } from '@kiwi-wallet/ui';

import { isPopup, Screen, StepLink } from '../layout.tsx';

export function Welcome() {
  return (
    <Screen
      title="A wallet only you can open"
      intro="Kiwi keeps your keys on this device, locked with your password. You don’t sign up for anything, and nobody can open it for you."
    >
      <Notice>
        This is an early build that nobody has audited. It can’t show balances or send yet, so don’t
        keep money in it.
      </Notice>
      {isPopup() && (
        <div className="relative flex-1">
          <SeedRing className="absolute top-1/2 -right-20 size-44 -translate-y-1/2" />
        </div>
      )}
      <div className="flex flex-col gap-3">
        <StepLink to="/create" inTab className={buttonVariants()}>
          Create a wallet
        </StepLink>
        <StepLink to="/import" inTab className={buttonVariants({ variant: 'secondary' })}>
          I already have one
        </StepLink>
      </div>
    </Screen>
  );
}
