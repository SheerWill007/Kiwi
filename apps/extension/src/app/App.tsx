import { Button, SeedRing } from '@kiwi-wallet/ui';
import { useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router';

import { Frame, isRequestWindow, Screen } from './layout.tsx';
import { useConnectionCheck } from './network.tsx';
import { AccountDetails, ShowPrivateKey } from './screens/AccountDetails.tsx';
import { Accounts } from './screens/Accounts.tsx';
import { Activity, ActivityDetails } from './screens/Activity.tsx';
import { AddAccount, AddImportedAccount } from './screens/AddAccount.tsx';
import { BackUpPhrase, CheckPhrase, ShowPhrase } from './screens/BackUpPhrase.tsx';
import { AddNetwork, OwnServer } from './screens/AddNetwork.tsx';
import { CreateWallet } from './screens/CreateWallet.tsx';
import { EraseWallet, ForgotPassword } from './screens/EraseWallet.tsx';
import { Home } from './screens/Home.tsx';
import { ChooseImport, ImportKey, ImportPhrase, RestoreBackup } from './screens/ImportWallet.tsx';
import { Kiwi3Accounts } from './screens/Kiwi3Accounts.tsx';
import { NetworkDetails, Networks } from './screens/Networks.tsx';
import { AddNft, NftDetails, Nfts, OtherNfts, SendNft } from './screens/Nfts.tsx';
import { Permissions } from './screens/Permissions.tsx';
import { Portfolio } from './screens/Portfolio.tsx';
import { Receive } from './screens/Receive.tsx';
import { ReviewTransfer, Send } from './screens/Send.tsx';
import { Services } from './screens/Services.tsx';
import { ChangePassword, SaveBackup, Settings } from './screens/Settings.tsx';
import { SiteRequests } from './screens/SiteRequests.tsx';
import { FollowLink, Sites } from './screens/Sites.tsx';
import { Tokens } from './screens/Tokens.tsx';
import { Unlock } from './screens/Unlock.tsx';
import { Welcome } from './screens/Welcome.tsx';
import { refresh, useCatchUp, useWallet, watchWallet } from './wallet.ts';

export function App() {
  useEffect(watchWallet, []);
  return (
    <HashRouter>
      <Frame>
        <Screens />
      </Frame>
    </HashRouter>
  );
}

/** Which screens exist depends only on the wallet: none yet, a locked one, or an open one. */
function Screens() {
  const status = useWallet(({ state }) => state?.status);
  const hasFailed = useWallet((store) => store.hasFailed);
  useForgetWords();
  if (hasFailed) return <NoAnswer />;
  if (status === undefined) return <SeedRing isBusy className="m-auto size-24" />;
  if (status === 'empty') return <WithoutWallet />;
  // Any address, so that the user returns to the same screen after unlocking.
  if (status === 'locked') return <WhileLocked />;
  return isRequestWindow() ? <SiteRequests /> : <WithWallet />;
}

const NoAnswer = () => (
  <Screen
    title="Kiwi did not answer"
    intro="Your wallet is still there. If this keeps happening, restart your browser."
  >
    <Button className="self-start" onClick={() => void refresh()}>
      Try again
    </Button>
  </Screen>
);

const WithoutWallet = () => (
  <Routes>
    <Route path="/" element={<Welcome />} />
    <Route path="/create" element={<CreateWallet />} />
    <Route path="/import" element={<ChooseImport />} />
    <Route path="/import/phrase" element={<ImportPhrase />} />
    <Route path="/import/key" element={<ImportKey />} />
    <Route path="/import/backup" element={<RestoreBackup />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>
);

const WhileLocked = () => (
  <Routes>
    <Route path="/forgot" element={<ForgotPassword />} />
    <Route path="*" element={<Unlock />} />
  </Routes>
);

function WithWallet() {
  useConnectionCheck();
  useCatchUp();
  const next = useWallet((store) => store.next);
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      {/* A wallet was just made or imported here. */}
      <Route path="/create" element={<Navigate to={next} replace />} />
      <Route path="/import/*" element={<Navigate to={next} replace />} />

      <Route path="/backup" element={<BackUpPhrase />} />
      <Route path="/backup/check" element={<CheckPhrase />} />

      <Route path="/send" element={<Send />} />
      <Route path="/send/review" element={<ReviewTransfer />} />
      <Route path="/receive" element={<Receive />} />
      <Route path="/tokens" element={<Tokens />} />
      <Route path="/activity" element={<Activity />} />
      <Route path="/activity/:position" element={<ActivityDetails />} />
      <Route path="/portfolio" element={<Portfolio />} />
      <Route path="/permissions" element={<Permissions />} />

      {/* Which item it is stands in no address, because the browser history keeps those. */}
      <Route path="/nfts" element={<Nfts />} />
      <Route path="/nfts/item" element={<NftDetails />} />
      <Route path="/nfts/send" element={<SendNft />} />
      <Route path="/nfts/add" element={<AddNft />} />
      <Route path="/nfts/others" element={<OtherNfts />} />

      <Route path="/accounts" element={<Accounts />} />
      <Route path="/accounts/add" element={<AddAccount />} />
      <Route path="/accounts/add/key" element={<AddImportedAccount />} />
      <Route path="/accounts/add/kiwi3" element={<Kiwi3Accounts />} />
      {/* A position, not an address: the browser history keeps the address of every page. */}
      <Route path="/accounts/:position" element={<AccountDetails />} />
      <Route path="/accounts/:position/key" element={<ShowPrivateKey />} />

      <Route path="/networks" element={<Networks />} />
      <Route path="/networks/add" element={<AddNetwork />} />
      <Route path="/networks/:position" element={<NetworkDetails />} />
      <Route path="/networks/:position/server" element={<OwnServer />} />

      <Route path="/sites" element={<Sites />} />
      <Route path="/sites/link" element={<FollowLink />} />
      <Route path="/services" element={<Services />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/settings/password" element={<ChangePassword />} />
      <Route path="/settings/phrase" element={<ShowPhrase />} />
      <Route path="/settings/backup" element={<SaveBackup />} />
      <Route path="/settings/erase" element={<EraseWallet />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

const SHOWS_WORDS = ['/create', '/backup', '/backup/check', '/settings/phrase'];

/** Forgets the recovery phrase as soon as the user leaves the screens that show it. */
function useForgetWords() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!SHOWS_WORDS.includes(pathname)) useWallet.setState({ words: undefined });
  }, [pathname]);
}
