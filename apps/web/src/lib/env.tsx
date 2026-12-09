/**
 * What the screens depend on: the REST client, the socket factory and the base path of the routes.
 * The real application and the development sample mount the same screens with a different environment.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { WalletResponse } from "@portfolio-game/protocol";
import { httpApi } from "./api.ts";
import type { ApiClient } from "./api.ts";
import { browserSocketFactory } from "./socket.ts";
import type { SocketFactory } from "./socket.ts";

export interface AppEnv {
  api: ApiClient;
  socketFactory: SocketFactory;
  /** "" for the real application, "/dev" for the sample. */
  base: string;
  /** True when the data is the development sample: every screen then says so. */
  sample: boolean;
}

export const realEnv: AppEnv = { api: httpApi, socketFactory: browserSocketFactory, base: "", sample: false };

const EnvContext = createContext<AppEnv>(realEnv);

export function useEnv(): AppEnv {
  return useContext(EnvContext);
}

export interface Paths {
  home: () => string;
  /** The page where a game is chosen: proposed periods and a game on a date of one's choice. */
  play: () => string;
  /** The same page with the stake step of a proposed period already open. */
  playPreset: (presetId: string) => string;
  /** Games played and the game in progress. */
  games: () => string;
  wallet: () => string;
  game: (sessionId: string) => string;
  result: (sessionId: string) => string;
}

export function pathsFor(base: string): Paths {
  return {
    home: () => (base === "" ? "/" : base),
    play: () => `${base}/jouer`,
    playPreset: (presetId) => `${base}/jouer?jouer=${encodeURIComponent(presetId)}`,
    games: () => `${base}/mes-parties`,
    wallet: () => `${base}/porte-monnaie`,
    game: (sessionId) => `${base}/partie/${encodeURIComponent(sessionId)}`,
    result: (sessionId) => `${base}/partie/${encodeURIComponent(sessionId)}/resultat`,
  };
}

export function usePaths(): Paths {
  const { base } = useEnv();
  return useMemo(() => pathsFor(base), [base]);
}

/* ------------------------------------------------------------------------------------------ resources */

export type Resource<T> =
  | { status: "loading"; data: undefined; error: undefined }
  | { status: "ready"; data: T; error: undefined }
  | { status: "error"; data: undefined; error: unknown };

export interface ResourceHandle<T> {
  resource: Resource<T>;
  /** True while a reload is running behind data that is already shown. */
  refreshing: boolean;
  reload: () => void;
  /** Replaces the data without a request, e.g. with the answer of a mutation. */
  set: (data: T) => void;
}

const LOADING = { status: "loading", data: undefined, error: undefined } as const;

/**
 * Loads a resource when the component mounts and whenever `load` changes identity.
 * A reload keeps the data on screen until the new answer arrives.
 */
export function useResource<T>(load: () => Promise<T>): ResourceHandle<T> {
  const [resource, setResource] = useState<Resource<T>>(LOADING);
  const [refreshing, setRefreshing] = useState(false);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setRefreshing(true);
    load().then(
      (data) => {
        if (cancelled) return;
        setResource({ status: "ready", data, error: undefined });
        setRefreshing(false);
      },
      (error: unknown) => {
        if (cancelled) return;
        setResource({ status: "error", data: undefined, error });
        setRefreshing(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, generation]);

  const reload = useCallback(() => {
    setResource((current) => (current.status === "error" ? LOADING : current));
    setGeneration((value) => value + 1);
  }, []);
  const set = useCallback((data: T) => setResource({ status: "ready", data, error: undefined }), []);

  return { resource, refreshing, reload, set };
}

/* --------------------------------------------------------------------------------------------- wallet */

const WalletContext = createContext<ResourceHandle<WalletResponse> | null>(null);

/** The wallet is shown in the header of every screen, so it is loaded once and shared. */
export function useWallet(): ResourceHandle<WalletResponse> {
  const handle = useContext(WalletContext);
  if (!handle) throw new Error("useWallet must be used inside AppProviders");
  return handle;
}

export function AppProviders({ env, children }: { env: AppEnv; children: ReactNode }) {
  return (
    <EnvContext.Provider value={env}>
      <WalletProvider>{children}</WalletProvider>
    </EnvContext.Provider>
  );
}

function WalletProvider({ children }: { children: ReactNode }) {
  const { api } = useEnv();
  const load = useCallback(() => api.getWallet(), [api]);
  const handle = useResource(load);
  return <WalletContext.Provider value={handle}>{children}</WalletContext.Provider>;
}
