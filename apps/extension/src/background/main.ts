import { Connections } from '@kiwi-wallet/blockchain-sdk';

import { createListener } from './listener.ts';
import { followNews } from './news.ts';
import { openPageOnClick, showNotification } from './notifications.ts';
import { createWalletService } from './service.ts';
import { AUTO_LOCK, browserStorage, markChange } from './storage.ts';

// The browser starts this file again for every event, so the listeners have to be added right away.
const service = createWalletService(browserStorage(), new Connections());
const { origin } = new URL(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener(createListener(service, { id: chrome.runtime.id, origin }));

const NEWS = 'news';
const RETRY_MINUTES = 1;
const checkNews = followNews({
  source: () => service.news(),
  retryLater: () => void chrome.alarms.create(NEWS, { delayInMinutes: RETRY_MINUTES }),
  refreshPages: () => void markChange(),
  notify: showNotification,
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === AUTO_LOCK) void service.lockIfDue();
  if (name === NEWS) void checkNews();
});
// Every change of the wallet shows up here: another account, another server, and the lock.
chrome.storage.local.onChanged.addListener(() => void checkNews());
void checkNews();

// Exists only once the user has allowed messages.
chrome.permissions.onAdded.addListener(openPageOnClick);
openPageOnClick();
