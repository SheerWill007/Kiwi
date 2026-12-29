import { buttonVariants, cn, Logo, SeedRing } from '@kiwi-wallet/ui';
import { ArrowLeftIcon, LockIcon, SettingsIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';
import { Link } from 'react-router';

import { NetworkLink } from './network.tsx';
import { ask, useWallet } from './wallet.ts';

const view = () => document.documentElement.dataset['view'];
/** The window that opens when a website wants something. */
export const isRequestWindow = () => view() === 'request';
/** Whether there is as little room as in the popup. */
export const isPopup = () => view() === 'popup' || isRequestWindow();

/**
 * Chrome makes the popup as large as its page. If the screen has less room than that, it puts a scrollbar around
 * everything. Then the page takes only the room that there is, and each screen scrolls by itself.
 */
export function fitPopup(): void {
  const { body, documentElement } = document;
  const hasScrollbar = window.innerWidth > documentElement.clientWidth;
  if (view() === 'popup' && hasScrollbar) body.style.height = `${String(window.innerHeight)}px`;
}

/** The frame around every screen. */
export function Frame({ children }: { readonly children: ReactNode }) {
  const isOpen = useWallet(({ state }) => state?.status === 'unlocked');
  const { isBusy, lit } = useWallet();
  const popup = isPopup();
  return (
    <div
      className={cn(
        'relative isolate flex flex-col overflow-hidden',
        popup ? 'h-full' : 'min-h-dvh px-4 sm:px-12 lg:px-24',
      )}
    >
      {!popup && (
        <SeedRing
          isBusy={isBusy}
          lit={lit}
          className="fixed top-1/2 left-[58%] -z-10 hidden size-[118vmin] -translate-y-1/2 text-panel md:block"
        />
      )}
      <header
        className={cn(
          'flex items-center justify-between gap-3',
          popup ? 'min-h-13 px-5 pt-4' : 'min-h-25 py-8',
        )}
      >
        <Link to="/" aria-label="Kiwi Wallet, start page" className="flex shrink-0 rounded-sm">
          <Logo isShort={popup && isOpen && !isRequestWindow()} />
        </Link>
        {isOpen && !isRequestWindow() && (
          <nav aria-label="Wallet" className="flex min-w-0 gap-1">
            <NetworkLink />
            <Link
              to="/settings"
              aria-label="Settings"
              title="Settings"
              className={buttonVariants({ variant: 'quiet', size: 'icon' })}
            >
              <SettingsIcon />
            </Link>
            <button
              type="button"
              aria-label="Lock"
              title="Lock"
              onClick={() => {
                ask('lock', {});
              }}
              className={buttonVariants({ variant: 'quiet', size: 'icon' })}
            >
              <LockIcon />
            </button>
          </nav>
        )}
      </header>
      {children}
    </div>
  );
}

interface ScreenProps {
  readonly title: string;
  /**
   * For titles that say something about the user. Chrome writes the title of a window and its address to the
   * browser history, so neither may contain an account name or an address.
   */
  readonly windowTitle?: string;
  /** For screens that show their title in another way. It is still read out. */
  readonly isTitleHidden?: boolean;
  /** Where "Back" leads. */
  readonly back?: string;
  readonly intro?: ReactNode;
  readonly children?: ReactNode;
}

/**
 * One screen: a title, a sentence or two, and what to do. The title takes the focus, so that it is read out,
 * unless a field already has it.
 */
export function Screen({
  title,
  windowTitle = title,
  isTitleHidden = false,
  back,
  intro,
  children,
}: ScreenProps) {
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const popup = isPopup();

  useEffect(() => {
    document.title = `${windowTitle} | Kiwi Wallet`;
    if (!main.current?.contains(document.activeElement)) heading.current?.focus();
  }, [windowTitle]);

  return (
    <main
      ref={main}
      className={cn(
        'flex w-full animate-enter flex-col',
        popup
          ? 'min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pt-4 pb-5'
          : 'max-w-[27rem] py-10 sm:py-16',
      )}
    >
      {back !== undefined && (
        <Link
          to={back}
          className="mb-4 inline-flex items-center gap-1.5 self-start text-sm text-moss hover:text-chalk"
        >
          <ArrowLeftIcon className="size-4" /> Back
        </Link>
      )}
      <h1
        ref={heading}
        tabIndex={-1}
        className={cn(
          'font-medium tracking-tight text-pretty break-words outline-none',
          popup ? 'text-2xl leading-tight' : 'text-4xl leading-[1.1]',
          isTitleHidden && 'sr-only',
        )}
      >
        {title}
      </h1>
      {intro !== undefined && (
        <p className={cn('leading-relaxed text-moss', popup ? 'mt-2 text-[0.95rem]' : 'mt-4')}>
          {intro}
        </p>
      )}
      <div
        className={cn('flex flex-1 flex-col gap-6', !isTitleHidden && (popup ? 'mt-5' : 'mt-8'))}
      >
        {children}
      </div>
    </main>
  );
}

interface StepLinkProps extends Omit<ComponentProps<typeof Link>, 'to' | 'className'> {
  readonly to: string;
  /**
   * Opens a full tab when used in the popup. A popup closes as soon as the user clicks anywhere else, such
   * as in a file dialog, so longer steps cannot happen there.
   */
  readonly inTab?: boolean;
  readonly className?: string;
}

export function StepLink({ to, inTab = false, ...props }: StepLinkProps) {
  return inTab && isPopup() ? (
    <a href={`wallet.html#${to}`} target="_blank" rel="noreferrer" {...props} />
  ) : (
    <Link to={to} {...props} />
  );
}

/** One line in a list of places to go. */
export function Choice({
  title,
  children,
  ...props
}: StepLinkProps & { readonly title: string; readonly children?: ReactNode }) {
  return (
    <li className="border-t border-line last:border-b">
      <StepLink
        className="group -mx-3 flex flex-col gap-0.5 rounded-sm px-3 py-3 transition-colors duration-[120ms] hover:bg-panel"
        {...props}
      >
        <span className="font-medium group-hover:text-kiwi">{title}</span>
        {children !== undefined && <span className="text-sm text-moss">{children}</span>}
      </StepLink>
    </li>
  );
}
