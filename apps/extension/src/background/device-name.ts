/** How the browser describes itself. TypeScript does not know this part of Chrome yet. */
interface Brands {
  readonly userAgentData?: { readonly brands: readonly { readonly brand: string }[] };
}

const SYSTEMS: Readonly<Record<string, string>> = {
  android: 'Android',
  cros: 'a Chromebook',
  linux: 'Linux',
  mac: 'a Mac',
  openbsd: 'OpenBSD',
  win: 'Windows',
};

/**
 * What to call this device in the lists of the user's other devices. Browsers name themselves next to Chromium, which
 * they are made of, and a third name that is only there so that no website relies on it.
 */
export function describeDevice(system: string, brands: readonly string[]): string {
  const isOwn = (brand: string) => brand !== 'Chromium' && !brand.includes('Not');
  const own = brands.find(isOwn) ?? 'Chromium';
  const name = own.replace(/^(?:Google|Microsoft) /, '');
  return `${name} on ${SYSTEMS[system] ?? 'another system'}`;
}

export async function nameDevice(): Promise<string> {
  const { os } = await chrome.runtime.getPlatformInfo();
  const { userAgentData } = navigator as Brands;
  return describeDevice(os, userAgentData?.brands.map(({ brand }) => brand) ?? []);
}
