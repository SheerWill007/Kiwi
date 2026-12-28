import { Connections } from '@kiwi-wallet/blockchain-sdk';

import { createListener } from './listener.ts';
import { createWalletService } from './service.ts';
import { AUTO_LOCK, browserStorage } from './storage.ts';

// The browser starts this file again for every event, so the listeners have to be added right away.
const service = createWalletService(browserStorage(), new Connections());
const { origin } = new URL(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener(createListener(service, { id: chrome.runtime.id, origin }));

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === AUTO_LOCK) void service.lockIfDue();
});
