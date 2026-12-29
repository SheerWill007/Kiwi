import { Connections } from '@kiwi-wallet/blockchain-sdk';

import { createListener } from './listener.ts';
import { followNews } from './news.ts';
import { openPageOnClick, showNotification } from './notifications.ts';
import { takeTurns } from './requests.ts';
import { createWalletService } from './service.ts';
import { createSiteListener } from './site-listener.ts';
import { browserWindows } from './site-windows.ts';
import { AUTO_LOCK, browserStorage } from './storage.ts';

// The browser starts this file again for every event, so the listeners have to be added right away.
const storage = browserStorage();
const inTurn = takeTurns();
const service = createWalletService({
  storage,
  inTurn,
  connections: new Connections(),
  windows: browserWindows(storage),
});
const { id } = chrome.runtime;
const { origin } = new URL(chrome.runtime.getURL(''));

// One for Kiwi's own pages, and one for websites. Each ignores what is for the other.
chrome.runtime.onMessage.addListener(createListener(service, { id, origin }, inTurn));
chrome.runtime.onMessage.addListener(createSiteListener(service, id, inTurn));
chrome.windows.onRemoved.addListener((window) => void inTurn(() => service.windowClosed(window)), {
  windowTypes: ['popup'],
});

const NEWS = 'news';
const RETRY_MINUTES = 1;
const checkNews = followNews({
  source: () => service.news(),
  retryLater: () => void chrome.alarms.create(NEWS, { delayInMinutes: RETRY_MINUTES }),
  refreshPages: () => void storage.markChange(),
  notify: showNotification,
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === AUTO_LOCK) void service.lockIfDue();
  if (name === NEWS) void checkNews();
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
