/**
 * What both apps show until Phase 3 adds the first wallet screens. It has no controls, because
 * nothing works yet.
 */
export function FoundationNotice() {
  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-[2.5rem] leading-none font-medium tracking-tight text-balance sm:text-6xl">
        There is no wallet here yet
      </h1>
      <p className="max-w-prose text-base leading-relaxed text-moss sm:text-lg">
        This is an early build of Kiwi. It holds the foundations only, so you can’t create, import
        or use a wallet with it.
      </p>
      <p
        role="note"
        className="max-w-prose rounded-xl border border-line bg-panel px-4 py-3 text-sm leading-relaxed text-amber"
      >
        This build never asks for a recovery phrase. If a page that looks like it does, close that
        page.
      </p>
    </div>
  );
}
