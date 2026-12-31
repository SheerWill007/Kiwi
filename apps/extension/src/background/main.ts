import { Connections } from '@kiwi-wallet/blockchain-sdk';

import { nameDevice } from './device-name.ts';
import { createListener } from './listener.ts';
import { followNews } from './news.ts';
import { openPageOnClick, showNotification } from './notifications.ts';
import { takeTurns } from './requests.ts';
import { createWalletService } from './service.ts';
import { createSiteListener } from './site-listener.ts';
import { browserWindows } from './site-windows.ts';
import { AUTO_LOCK, browserStorage } from './storage.ts';
import { walletConnectWay } from './walletconnect.ts';

const NEWS = 'news';
const APPS = 'apps';
/** How often Chrome looks after a connection. It allows nothing shorter. */
const WATCH_MINUTES = 0.5;
const watched = new Map<string, boolean>();
/** Lets Chrome call again and again, also after it has stopped this file. */
const watch = (name: string) => (isNeeded: boolean) => {
  if (watched.get(name) === isNeeded) return;
  watched.set(name, isNeeded);
  if (isNeeded) void chrome.alarms.create(name, { periodInMinutes: WATCH_MINUTES });
  else void chrome.alarms.clear(name);
};

// The browser starts this file again for every event, so the listeners have to be added right away.
const storage = browserStorage();
const inTurn = takeTurns();
const service = createWalletService({
  storage,
  inTurn,
  connections: new Connections(),
  windows: browserWindows(storage),
  walletConnect: walletConnectWay(watch(APPS)),
  nameDevice,
});
const { id } = chrome.runtime;
const { origin } = new URL(chrome.runtime.getURL(''));

// One for Kiwi's own pages, and one for websites. Each ignores what is for the other.
chrome.runtime.onMessage.addListener(createListener(service, { id, origin }, inTurn));
chrome.runtime.onMessage.addListener(createSiteListener(service, id, inTurn));
chrome.windows.onRemoved.addListener((window) => void inTurn(() => service.windowClosed(window)), {
  windowTypes: ['popup'],
});

const checkNews = followNews({
  source: () => service.news(),
  keepWatch: watch(NEWS),
  refreshPages: () => void storage.markChange(),
  notify: showNotification,
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === AUTO_LOCK) void service.lockIfDue();
  if (name === NEWS) void checkNews();
  if (name === APPS) void service.refreshSites();
});
// Every change of the wallet shows up here: another account, another server, and the lock. If the browser stops this
// file at that very moment, the message is lost. So it looks once more whenever it starts, whatever the reason is.
const lookAround = () => {
  void checkNews();
  void service.refreshSites();
};
chrome.storage.local.onChanged.addListener(lookAround);
lookAround();

// Exists only once the user has allowed messages.
chrome.permissions.onAdded.addListener(openPageOnClick);
openPageOnClick();
