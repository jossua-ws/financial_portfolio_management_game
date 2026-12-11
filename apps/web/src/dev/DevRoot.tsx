/**
 * Development sample: the same four screens, mounted under /dev on an in-browser backend.
 * Every screen carries a banner saying that the data is invented.
 *
 * Query parameters, read once when the page loads (they can be combined):
 *   ?profil=nouveau        a fresh wallet and no game (empty states); default is a player with history
 *   ?latence=1500          delay of every answer in milliseconds (loading states)
 *   ?creation=3000         extra delay of a game creation, like a first download of prices
 *   ?adversaire=aucun      who plays against the player in the game in progress:
 *                          aucun | prudent | equilibre (default) | agressif
 *   ?ia=demande            the AI-written analysis, on the settings page and on the debrief routes:
 *                          non (default: off, nothing configured) | demande (ready, written on request:
 *                          idle, pending, done) | auto (ready, written at the end of each game: pending,
 *                          done) | echec (first attempt fails, asking again succeeds) | panne (always fails)
 *   ?cle=environnement     where the key of the Claude API comes from: aucune | reglages | environnement
 *                          (default: aucune with ?ia=non, reglages otherwise)
 *   ?test=refus            what "Tester la connexion" answers: ok (default, a list of models) |
 *                          vide (no model listed) | refus (key refused) | reseau (service unreachable)
 *   ?redaction=8000        how long the AI takes to write an analysis, in milliseconds (default 4000)
 *   ?actifs=6              the game in progress and the demonstrations hold six assets instead of three
 *
 * Seeded games (see SAMPLE_GAME_IDS): partie-en-cours, partie-terminee (won against Prudent),
 * partie-rapide (lost to Équilibré), partie-libre (played alone), partie-arretee (left on day 45,
 * against Agressif), partie-annulee (void: the server ended it and gave the stake back).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Outlet } from "react-router";
import { FlaskConical } from "lucide-react";
import { ICON } from "../components/ui.tsx";
import { AppProviders } from "../lib/env.tsx";
import type { AppEnv } from "../lib/env.tsx";
import { FakeBackend, SAMPLE_GAME_IDS } from "./fakeBackend.ts";
import type { SampleAi, SampleKey, SampleOptions, SampleProfile, SampleTest } from "./fakeBackend.ts";

const DROP_MS = 5000;

const OPPONENTS: Record<string, NonNullable<SampleOptions["opponent"]>> = {
  aucun: "none",
  prudent: "prudent",
  equilibre: "balanced",
  agressif: "aggressive",
};
const AI_MODES: readonly SampleAi[] = ["non", "demande", "auto", "echec", "panne"];
const KEY_SOURCES: readonly SampleKey[] = ["aucune", "reglages", "environnement"];
const TEST_ANSWERS: readonly SampleTest[] = ["ok", "vide", "refus", "reseau"];

/** The value of a parameter when it is one of the values it may take. */
function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

/** A positive number of milliseconds, capped. */
function delayOf(value: string | null, max: number): number | undefined {
  const delay = Number(value);
  return value !== null && Number.isFinite(delay) && delay > 0 ? Math.min(delay, max) : undefined;
}

let backend: FakeBackend | null = null;

/** One backend per page load, shared by every /dev screen so that a game survives navigation. */
function sampleBackend(): FakeBackend {
  if (backend) return backend;
  const params = new URLSearchParams(window.location.search);
  const profile: SampleProfile = params.get("profil") === "nouveau" ? "nouveau" : "joueur";
  const options: SampleOptions = {};
  const opponent = OPPONENTS[params.get("adversaire") ?? ""];
  if (opponent !== undefined) options.opponent = opponent;
  const ai = oneOf(params.get("ia"), AI_MODES);
  if (ai !== undefined) options.ai = ai;
  const key = oneOf(params.get("cle"), KEY_SOURCES);
  if (key !== undefined) options.key = key;
  const test = oneOf(params.get("test"), TEST_ANSWERS);
  if (test !== undefined) options.test = test;
  if (params.get("actifs") === "6") options.assets = 6;

  backend = new FakeBackend(profile, delayOf(params.get("latence"), 10_000) ?? 40, options);
  backend.creationDelayMs = delayOf(params.get("creation"), 20_000) ?? 0;
  const writing = delayOf(params.get("redaction"), 60_000);
  if (writing !== undefined) backend.aiDelayMs = writing;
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

  // The game screen is as tall as the window: it must know the height of the banner above it.
  const bannerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return;
    const root = document.documentElement;
    const measure = (): void => root.style.setProperty("--app-top", `${Math.round(banner.getBoundingClientRect().height)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(banner);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--app-top");
    };
  }, []);

  return (
    <AppProviders env={env}>
      <aside ref={bannerRef} aria-label="Mode développement" className="border-b border-line bg-raised">
        <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-xs text-ink sm:px-6">
          <p className="flex items-center gap-1.5 font-semibold">
            <FlaskConical {...ICON} size={14} className="flex-none text-ink-2" />
            Données d'exemple : cours inventés, rien n'est enregistré.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:ml-auto">
            <Link to={`/dev/partie/${SAMPLE_GAME_IDS.active}`} className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
              Partie d'exemple
            </Link>
            <Link to={`/dev/partie/${SAMPLE_GAME_IDS.finished}/resultat`} className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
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
