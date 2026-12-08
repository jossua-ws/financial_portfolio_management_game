import { useTitle } from "../components/AppShell.tsx";
import { ButtonLink } from "../components/ui.tsx";
import { usePaths } from "../lib/env.tsx";

export function NotFoundPage() {
  useTitle("Page introuvable");
  const paths = usePaths();
  return (
    <div>
      <h1 className="text-title text-ink">Cette page n'existe pas</h1>
      <p className="mt-2 max-w-[60ch] text-ink-2">L'adresse est peut-être incomplète, ou la page a été déplacée.</p>
      <ButtonLink to={paths.home()} className="mt-5">
        Retour à l'accueil
      </ButtonLink>
    </div>
  );
}
