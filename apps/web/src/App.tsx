/**
 * Routes. The development sample mounts the same screens under /dev with a local backend; it is
 * loaded on demand and left out of the production build.
 */
import { Suspense, lazy } from "react";
import { BrowserRouter, Outlet, Route, Routes } from "react-router";
import { AppShell } from "./components/AppShell.tsx";
import { AppProviders, realEnv } from "./lib/env.tsx";
import { DemosPage } from "./pages/Demos.tsx";
import { GamesPage } from "./pages/Games.tsx";
import { HomePage } from "./pages/Home.tsx";
import { NotFoundPage } from "./pages/NotFound.tsx";
import { PlayPage } from "./pages/Play.tsx";
import { ResultPage } from "./pages/Result.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { WalletPage } from "./pages/Wallet.tsx";

// The game screen carries the chart library: it is fetched when a game is opened, not with the home screen.
const GamePage = lazy(() => import("./pages/Game.tsx").then((module) => ({ default: module.GamePage })));

const DevRoot = import.meta.env.DEV ? lazy(() => import("./dev/DevRoot.tsx")) : null;

function RealRoot() {
  return (
    <AppProviders env={realEnv}>
      <Outlet />
    </AppProviders>
  );
}

/** The screens, relative to whichever root mounts them. */
function screens() {
  return (
    <>
      <Route element={<AppShell />}>
        <Route index element={<HomePage />} />
        <Route path="jouer" element={<PlayPage />} />
        <Route path="demonstration" element={<DemosPage />} />
        <Route path="mes-parties" element={<GamesPage />} />
        <Route path="porte-monnaie" element={<WalletPage />} />
        <Route path="reglages" element={<SettingsPage />} />
        <Route path="partie/:sessionId/resultat" element={<ResultPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      <Route
        path="partie/:sessionId"
        element={
          <Suspense fallback={<p className="sr-only">Chargement de la partie</p>}>
            <GamePage />
          </Suspense>
        }
      />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        {DevRoot ? (
          <Route
            path="/dev"
            element={
              <Suspense fallback={null}>
                <DevRoot />
              </Suspense>
            }
          >
            {screens()}
          </Route>
        ) : null}
        <Route path="/" element={<RealRoot />}>
          {screens()}
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
