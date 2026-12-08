/**
 * Last line of defence: a rendering error shows a way out instead of a blank page.
 */
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { ErrorState, buttonClass } from "./ui.tsx";

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("The interface failed to render", error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="mx-auto w-full max-w-[720px] px-4 py-10">
        <h1 className="sr-only">Erreur d'affichage</h1>
        <ErrorState
          title="L'affichage a rencontré un problème"
          detail="Ta partie et ton porte-monnaie ne sont pas touchés : ils sont enregistrés par le serveur. Recharge la page pour reprendre."
          action={
            <button type="button" className={buttonClass("primary", "compact")} onClick={() => window.location.reload()}>
              Recharger la page
            </button>
          }
        />
      </main>
    );
  }
}
