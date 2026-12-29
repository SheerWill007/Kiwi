import type { SitePage } from '../src/background/site-memory.ts';
import type { SiteWindows } from '../src/background/site-windows.ts';
import type { SitePush } from '../src/page/wire.ts';

/** What Chrome does for Kiwi with windows, tabs and the icon. It only takes notes. */
export function fakeWindows() {
  const notes = {
    /** How often the window was asked for. */
    shown: 0,
    /** The number on the icon. */
    waiting: 0,
    /** What pages were told, by the ID of their document. */
    told: new Map<string, SitePush[]>(),
    /** Documents that do not listen any more. */
    gone: new Set<string>(),
  };
  const windows: SiteWindows = {
    show() {
      notes.shown++;
      return Promise.resolve();
    },
    count(requests) {
      notes.waiting = requests;
      return Promise.resolve();
    },
    push({ document }: SitePage, message) {
      if (notes.gone.has(document)) return Promise.resolve(false);
      notes.told.set(document, [...(notes.told.get(document) ?? []), message]);
      return Promise.resolve(true);
    },
  };
  return { ...windows, notes };
}
