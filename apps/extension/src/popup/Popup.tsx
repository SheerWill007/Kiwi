import { FoundationNotice, Logo } from '@kiwi-wallet/ui';

import { version } from '../../package.json';

export function Popup() {
  return (
    <div className="flex min-h-[500px] w-[360px] flex-col gap-10 p-6">
      <header className="flex items-center justify-between">
        <Logo />
        <span className="text-sm text-moss">Version {version}</span>
      </header>
      <main className="my-auto">
        <FoundationNotice />
      </main>
    </div>
  );
}
