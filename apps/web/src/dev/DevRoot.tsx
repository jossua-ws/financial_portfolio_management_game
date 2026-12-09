/**
 * Development sample: the same four screens, mounted under /dev on an in-browser backend.
 * Every screen carries a banner saying that the data is invented.
 *
 * Query parameters, read once when the page loads:
 *   ?profil=nouveau   a fresh wallet and no game (empty states); default is a player with history
 *   ?latence=1500     delay of every answer in milliseconds (loading states)
 */
import { useMemo, useState } from "react";
import { Link, Outlet } from "react-router";
import { FlaskConical } from "lucide-react";
import { ICON } from "../components/ui.tsx";
import { AppProviders } from "../lib/env.tsx";
import type { AppEnv } from "../lib/env.tsx";
import { FakeBackend } from "./fakeBackend.ts";
import type { SampleProfile } from "./fakeBackend.ts";

const DROP_MS = 5000;

let backend: FakeBackend | null = null;

/** One backend per page load, shared by every /dev screen so that a game survives navigation. */
function sampleBackend(): FakeBackend {
  if (backend) return backend;
  const params = new URLSearchParams(window.location.search);
  const profile: SampleProfile = params.get("profil") === "nouveau" ? "nouveau" : "joueur";
  const latency = Number(params.get("latence"));
  backend = new FakeBackend(profile, Number.isFinite(latency) && latency > 0 ? Math.min(latency, 10_000) : 40);
  // ?creation=3000 makes launching a game take that long, like a first download of prices.
  const creation = Number(params.get("creation"));
  if (Number.isFinite(creation) && creation > 0) backend.creationDelayMs = Math.min(creation, 20_000);
  return backend;
}

export default function DevRoot() {
  const sample = useMemo(sampleBackend, []);
  const env = useMemo<AppEnv>(
    () => ({ api: sample.api, socketFactory: sample.socketFactory, base: "/dev", sample: true }),
    [sample],
  );
  const [dropped, setDropped] = useState(false);

  const drop = (): void => {
    sample.dropConnections(DROP_MS);
    setDropped(true);
    setTimeout(() => setDropped(false), DROP_MS);
  };

  return (
    <AppProviders env={env}>
      <aside aria-label="Mode développement" className="border-b border-line bg-raised">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-xs text-ink sm:px-6">
          <p className="flex items-center gap-1.5 font-semibold">
            <FlaskConical {...ICON} size={14} className="flex-none text-ink-2" />
            Données d'exemple : cours inventés, rien n'est enregistré.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:ml-auto">
            <Link to="/dev/partie/demo" className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
              Partie d'exemple
            </Link>
            <Link to="/dev/partie/partie-terminee/resultat" className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
              Résultat d'exemple
            </Link>
            <button
              type="button"
              onClick={drop}
              disabled={dropped}
              className="inline-flex min-h-11 items-center text-accent-soft underline disabled:cursor-not-allowed disabled:text-ink-2 disabled:no-underline desk:min-h-0"
            >
              {dropped ? "Connexion coupée…" : "Couper la connexion 5 s"}
            </button>
          </div>
        </div>
      </aside>
      <Outlet />
    </AppProviders>
  );
}
