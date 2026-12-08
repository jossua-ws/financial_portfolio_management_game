/**
 * Frame of the screens outside a game: the product name, the wallet (one tap away from every
 * screen), the content, and the reminder that this is a game, not advice.
 */
import { useEffect } from "react";
import type { ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { Wallet } from "lucide-react";
import { usePaths, useWallet } from "../lib/env.tsx";
import { formatEur } from "../lib/format.ts";
import { ICON, Skeleton } from "./ui.tsx";

export const PRODUCT_NAME = "Jeu de gestion de portefeuille";
const PRODUCT_SHORT_NAME = "Jeu de portefeuille";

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

export function Disclaimer({ children, wide = false }: { children?: ReactNode; wide?: boolean }) {
  return (
    <footer className={`mx-auto w-full px-4 py-6 text-xs text-ink-2 sm:px-6 ${wide ? "max-w-[1440px]" : "max-w-[1100px]"}`}>
      <p className="max-w-[90ch]">
        Jeu pédagogique : ce n'est pas un conseil en investissement. L'argent est fictif. Les cours sont réels, mais ajustés des divisions
        d'actions survenues depuis : ils peuvent donc différer du prix affiché à l'époque.
      </p>
      {children}
    </footer>
  );
}

function WalletChip() {
  const paths = usePaths();
  const { resource } = useWallet();
  const base =
    "num inline-flex h-11 flex-none items-center gap-2 rounded-control bg-raised px-3 font-semibold text-ink no-underline " +
    "transition-[filter] duration-150 ease-out hover:brightness-125 desk:h-[34px]";
  if (resource.status === "ready") {
    const amount = formatEur(resource.data.balanceEur);
    return (
      <Link to={paths.wallet()} className={base} aria-label={`Porte-monnaie : ${amount}`}>
        <Wallet {...ICON} className="text-accent-soft" />
        {amount}
      </Link>
    );
  }
  return (
    <Link to={paths.wallet()} className={base} aria-label="Porte-monnaie">
      <Wallet {...ICON} className="text-accent-soft" />
      {resource.status === "loading" ? <Skeleton className="h-3 w-20 bg-line" /> : "Porte-monnaie"}
    </Link>
  );
}

export function AppShell() {
  const paths = usePaths();
  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex w-full max-w-[1100px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <Link to={paths.home()} className="min-w-0 rounded-sm py-2 font-semibold text-ink no-underline hover:underline" aria-label={`${PRODUCT_NAME} : accueil`}>
            {/* The full working title does not fit beside the wallet on a phone: a shorter one there, never a truncated one. */}
            <span className="sm:hidden">{PRODUCT_SHORT_NAME}</span>
            <span className="hidden sm:inline">{PRODUCT_NAME}</span>
          </Link>
          <WalletChip />
        </div>
      </header>
      <main id="contenu" className="mx-auto w-full max-w-[1100px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
      <Disclaimer />
    </div>
  );
}
