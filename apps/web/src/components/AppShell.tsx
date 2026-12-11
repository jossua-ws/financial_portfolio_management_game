/**
 * Frame of the screens outside a game: the navigation bar (fuller views than the home page), the
 * wallet chip that opens the wallet overlay, the content, and the reminder that this is a game.
 *
 * The navigation is a list of entries: later ones (tutorial, challenges, profile) are added to NAV.
 * From 768px the entries sit in the bar; under it a "Menu" button opens them as a list.
 *
 * The settings are not a place of the game: from 768px they are a gear beside the wallet, with the
 * other things that are about the player rather than about a game. Under 768px the bar has no room
 * for it, and the gear would be an icon without its word: the settings are then the last entry of
 * the menu, named.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ArrowRight, History, House, Menu, Play, Settings, Wallet, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import type { Paths } from "../lib/env.tsx";
import { formatEur } from "../lib/format.ts";
import { TopUpForm } from "./TopUpForm.tsx";
import { ErrorState, ICON, Loading, Skeleton, buttonClass, cx } from "./ui.tsx";

export const PRODUCT_NAME = "Jeu de gestion de portefeuille";
const PRODUCT_SHORT_NAME = "Jeu de portefeuille";

interface NavEntry {
  label: string;
  icon: LucideIcon;
  to: (paths: Paths) => string;
  /** True for the entry that only matches its exact path (the home page). */
  end?: boolean;
}

const NAV: readonly NavEntry[] = [
  { label: "Accueil", icon: House, to: (paths) => paths.home(), end: true },
  { label: "Jouer", icon: Play, to: (paths) => paths.play() },
  { label: "Mes parties", icon: History, to: (paths) => paths.games() },
  { label: "Porte-monnaie", icon: Wallet, to: (paths) => paths.wallet() },
];

const SETTINGS_ENTRY: NavEntry = { label: "Réglages", icon: Settings, to: (paths) => paths.settings() };

/** Sets the document title while a screen is shown. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title === "" ? PRODUCT_NAME : `${title} · ${PRODUCT_NAME}`;
  }, [title]);
}

export function SkipLink() {
  return (
    <a
      href="#contenu"
      className="sr-only rounded-control bg-raised px-3 py-2 text-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50"
    >
      Aller au contenu
    </a>
  );
}

/** The reminder that this is a game, as text: the game screen places it at the end of its scrolling column. */
export function DisclaimerText({ children }: { children?: ReactNode }) {
  return (
    <>
      <p className="max-w-[90ch]">
        Jeu pédagogique : ce n'est pas un conseil en investissement. L'argent est fictif. Les cours sont réels, mais ajustés des divisions
        d'actions survenues depuis : ils peuvent donc différer du prix affiché à l'époque.
      </p>
      {children}
    </>
  );
}

export function Disclaimer({ children, wide = false, className }: { children?: ReactNode; wide?: boolean; className?: string | undefined }) {
  return (
    <footer className={cx("mx-auto w-full px-4 py-6 text-xs text-ink-2 sm:px-6", wide ? "max-w-[1440px]" : "max-w-[1100px]", className)}>
      <DisclaimerText>{children}</DisclaimerText>
    </footer>
  );
}

/* --------------------------------------------------------------------------------- wallet overlay */

/**
 * The wallet at a glance, one tap away from every screen: the amount, what is in play, adding
 * money. A native modal dialog: focus moves in, stays in, Escape closes, focus returns to the chip.
 */
function WalletOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const paths = usePaths();
  const { api } = useEnv();
  const wallet = useWallet();
  // Only used to link to the game in progress when the top-up is suspended.
  const loadSessions = useCallback(() => (open ? api.getSessions() : Promise.resolve({ sessions: [] })), [api, open]);
  const sessions = useResource(loadSessions);
  const activeGame = sessions.resource.status === "ready" ? sessions.resource.data.sessions.find((game) => game.status === "active") : undefined;

  const reload = wallet.reload;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      reload();
    } else if (!open && dialog.open) dialog.close();
  }, [open, reload]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) onClose();
      }}
      className="m-auto max-h-[calc(100dvh-1.5rem)] w-[min(calc(100vw-1.5rem),26rem)] overflow-y-auto rounded-panel border border-line bg-card p-0 text-ink shadow-float"
    >
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="flex items-center gap-2 text-heading">
            <Wallet {...ICON} size={20} className="text-accent-soft" />
            Ton porte-monnaie
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="-mr-2 inline-flex h-11 w-11 flex-none items-center justify-center rounded-control text-ink-2 transition-colors duration-150 ease-out hover:bg-raised hover:text-ink"
          >
            <X {...ICON} size={18} />
          </button>
        </div>

        {wallet.resource.status === "loading" ? (
          <Loading label="Chargement du porte-monnaie">
            <Skeleton className="h-24" />
          </Loading>
        ) : wallet.resource.status === "error" ? (
          <ErrorState error={wallet.resource.error} onRetry={wallet.reload} />
        ) : (
          <>
            <dl className="m-0 flex flex-wrap gap-x-10 gap-y-3">
              <div>
                <dt className="text-xs text-ink-2">Disponible</dt>
                <dd className="m-0 text-title text-ink">{formatEur(wallet.resource.data.balanceEur)}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-2">En jeu dans une partie</dt>
                <dd className="m-0 text-heading text-ink">{formatEur(wallet.resource.data.committedEur)}</dd>
              </div>
            </dl>
            <div className="border-t border-line pt-4">
              <TopUpForm bare wallet={wallet.resource.data} activeGame={activeGame} onChange={wallet.set} onNavigate={onClose} />
            </div>
          </>
        )}

        <Link to={paths.wallet()} onClick={onClose} className={cx(buttonClass("secondary"), "hover:bg-raised")}>
          Ouvrir le porte-monnaie complet
          <ArrowRight {...ICON} />
        </Link>
      </div>
    </dialog>
  );
}

function WalletChip({ onOpen }: { onOpen: () => void }) {
  const { resource } = useWallet();
  const amount = resource.status === "ready" ? formatEur(resource.data.balanceEur) : null;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={amount ? `Porte-monnaie : ${amount}. Ouvrir` : "Ouvrir le porte-monnaie"}
      className="num inline-flex h-11 flex-none items-center gap-2 rounded-control bg-raised px-3 font-semibold text-ink transition-[filter] duration-150 ease-out hover:brightness-125 desk:h-[34px]"
    >
      {/* On a phone the bar also holds the title and the menu: the amount alone says "wallet" well enough. */}
      <Wallet {...ICON} className="hidden text-accent-soft sm:block" />
      {amount ?? (resource.status === "loading" ? <Skeleton className="h-3 w-20 bg-line" /> : "Porte-monnaie")}
    </button>
  );
}

/* --------------------------------------------------------------------------------------- the shell */

const NAV_LINK =
  "inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-control px-3 text-sm no-underline transition-colors duration-150 ease-out hover:bg-raised hover:text-ink desk:min-h-9";

function NavLinks({ onNavigate, stacked = false }: { onNavigate?: () => void; stacked?: boolean }) {
  const paths = usePaths();
  // In the bar the settings are the gear beside the wallet; in the menu they are an entry like the others.
  const entries = stacked ? [...NAV, SETTINGS_ENTRY] : NAV;
  return (
    <ul className={cx("m-0 flex list-none p-0", stacked ? "flex-col gap-1" : "items-center gap-1")}>
      {entries.map((entry) => (
        <li key={entry.label}>
          <NavLink
            to={entry.to(paths)}
            end={entry.end === true}
            {...(onNavigate ? { onClick: onNavigate } : {})}
            className={({ isActive }) => cx(NAV_LINK, stacked ? "w-full" : null, isActive ? "bg-raised font-semibold text-ink" : "font-medium text-ink-2")}
          >
            {/* Between 768 and 1024px the bar holds the words only: an entry never wraps onto two lines. */}
            <entry.icon {...ICON} className={cx("flex-none", stacked ? null : "hidden lg:block")} />
            {entry.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

export function AppShell() {
  const paths = usePaths();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const menuId = useId();

  // Following a link closes the menu; so does anything else that changes the page.
  useEffect(() => setMenuOpen(false), [location.pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex w-full max-w-[1100px] items-center gap-2 px-3 py-2 sm:px-6 md:gap-4 lg:gap-6">
          <Link
            to={paths.home()}
            className="min-w-0 rounded-sm py-2 font-semibold text-ink no-underline hover:underline md:whitespace-nowrap"
            aria-label={`${PRODUCT_NAME} : accueil`}
          >
            {/* The full working title does not fit beside the wallet on a phone: a shorter one there, never a truncated one. */}
            <span className="lg:hidden">{PRODUCT_SHORT_NAME}</span>
            <span className="hidden lg:inline">{PRODUCT_NAME}</span>
          </Link>
          <nav aria-label="Navigation principale" className="hidden md:block">
            <NavLinks />
          </nav>
          <div className="ml-auto flex flex-none items-center gap-2">
            <WalletChip onOpen={() => setWalletOpen(true)} />
            <NavLink
              to={paths.settings()}
              aria-label="Réglages"
              title="Réglages"
              className={({ isActive }) =>
                cx(
                  "hidden h-11 w-11 flex-none items-center justify-center gap-2 rounded-control text-sm no-underline transition-colors duration-150 ease-out hover:bg-raised hover:text-ink md:inline-flex desk:h-[34px] desk:w-[34px]",
                  // From 1024px the bar has room for the word: the gear is no longer the only entry without one.
                  "lg:w-auto lg:px-3 desk:lg:w-auto",
                  isActive ? "bg-raised font-semibold text-ink" : "font-medium text-ink-2",
                )
              }
            >
              <Settings {...ICON} size={18} className="flex-none" />
              <span className="hidden lg:inline">Réglages</span>
            </NavLink>
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-expanded={menuOpen}
              aria-controls={menuId}
              className="inline-flex h-11 flex-none items-center gap-2 rounded-control border border-line px-3 text-sm font-semibold text-ink transition-colors duration-150 ease-out hover:bg-raised md:hidden"
            >
              {menuOpen ? <X {...ICON} className="hidden sm:block" /> : <Menu {...ICON} className="hidden sm:block" />}
              {menuOpen ? "Fermer" : "Menu"}
            </button>
          </div>
        </div>
        <nav id={menuId} aria-label="Navigation principale" hidden={!menuOpen} className="border-t border-line px-4 py-2 md:hidden">
          <NavLinks stacked onNavigate={() => setMenuOpen(false)} />
        </nav>
      </header>
      <main id="contenu" className="mx-auto w-full max-w-[1100px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
      <Disclaimer />
      <WalletOverlay open={walletOpen} onClose={() => setWalletOpen(false)} />
    </div>
  );
}
