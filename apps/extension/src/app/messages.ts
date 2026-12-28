const NEEDED: chrome.permissions.Permissions = { permissions: ['notifications'] };

/** Whether the user has allowed Kiwi to show messages of the browser. */
export const canShowMessages = (): Promise<boolean> => chrome.permissions.contains(NEEDED);

/** Lets Chrome ask the user. It only does that right after a click. */
export const askForMessages = (): Promise<boolean> => chrome.permissions.request(NEEDED);
