/**
 * Réglages: how a game starts, who writes the end-of-game analysis, and the way to erase everything.
 *
 * Every change saves itself and says so next to the control that changed. The AI is an option the
 * game never needs: it is off until the player turns it on, its settings only appear then, and the
 * page says once what it costs and that nothing is missing without it.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link } from "react-router";
import { CircleCheck, Trash2, TriangleAlert } from "lucide-react";
import type { AiKeyView, AiProvider, AiTestResponse, AiTrigger, Opponent, SettingsPatchBody, SettingsResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { Button, ChoiceList, ErrorState, Field, ICON, Loading, Segmented, SelectField, Skeleton, Switch, TextButton, Warning, cx } from "../components/ui.tsx";
import type { ChoiceOption } from "../components/ui.tsx";
import { RESET_WORD, failureSentence } from "../lib/api.ts";
import { useEnv, usePaths, useSettings, useWallet } from "../lib/env.tsx";
import { formatEur, formatNumber } from "../lib/format.ts";
import { OPPONENT_DESCRIPTIONS, OPPONENT_ORDER, opponentLabel } from "../lib/labels.ts";
import { DAY_INTERVAL_MS, SPEEDS } from "../stores/game.ts";
import type { Speed } from "../stores/game.ts";

/* -------------------------------------------------------------------------------------------- saving */

/** A change that has its answer. */
type SettledStatus =
  /**
   * `message` replaces "Enregistré" when the change is better said otherwise ("Clé supprimée").
   * `turn` numbers the change: a second save of the same control shows its note anew.
   */
  | { key: string; state: "saved"; message: string; turn: number }
  | { key: string; state: "error"; message: string };

/** While a change is on its way, the outcome of the previous change of the same control is kept beside it. */
type SaveStatus = SettledStatus | { key: string; state: "saving"; previous: SettledStatus | null };

/** A save that takes longer than this says so; a quicker one goes straight to its outcome, without a flash. */
const SLOW_SAVE_MS = 400;

interface Saver {
  /** The outcome of the last change of each control, by the name of the control. Kept while the page is open. */
  statuses: Readonly<Record<string, SaveStatus>>;
  /**
   * Runs a change and shows its outcome next to the control named `key`. `preview` is what the
   * settings will be if it succeeds: the page shows it at once. Resolves false when it failed.
   */
  run: (key: string, change: () => Promise<SettingsResponse>, options?: { preview?: SettingsPatchBody; done?: string }) => Promise<boolean>;
  patch: (key: string, body: SettingsPatchBody) => Promise<boolean>;
  /** Takes the note of a control away: what it said no longer describes what is on screen (a field being edited again). */
  forget: (key: string) => void;
}

/** The settings as they will be once a change is accepted. */
function withPatch(settings: SettingsResponse, patch: SettingsPatchBody): SettingsResponse {
  const { ai, game } = patch;
  return {
    ai: {
      ...settings.ai,
      enabled: ai?.enabled ?? settings.ai.enabled,
      trigger: ai?.trigger ?? settings.ai.trigger,
      provider: ai?.provider ?? settings.ai.provider,
      anthropic: { ...settings.ai.anthropic, model: ai?.anthropic?.model ?? settings.ai.anthropic.model },
      openaiCompatible: { ...settings.ai.openaiCompatible, model: ai?.openaiCompatible?.model ?? settings.ai.openaiCompatible.model },
    },
    game: {
      defaultOpponent: game?.defaultOpponent ?? settings.game.defaultOpponent,
      defaultSpeed: game?.defaultSpeed ?? settings.game.defaultSpeed,
      pauseOnFill: game?.pauseOnFill ?? settings.game.pauseOnFill,
    },
  };
}

/** What happened to the last change of one control: being saved, saved, or why it was refused. */
function SaveNote({ saver, name }: { saver: Saver; name: string }) {
  const mine = saver.statuses[name] ?? null;
  const saving = mine?.state === "saving";

  // The wait is only said when there is one. Until then the note stays what it was: nothing the
  // first time, the outcome of the previous change afterwards.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!saving) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => clearTimeout(timer);
  }, [saving]);
  const shown = mine?.state === "saving" && !slow ? mine.previous : mine;

  return (
    // A setting that was changed keeps its note while the page is open: the page grows once, and never jumps back.
    <div className={cx("text-xs", shown === null ? null : "mt-1.5")} aria-live="polite">
      {shown === null ? null : shown.state === "saving" ? (
        <p className="text-ink-2">Enregistrement…</p>
      ) : shown.state === "saved" ? (
        // Keyed by the change: saving the same setting again brings the note in again.
        <p key={shown.turn} className="note-in flex items-center gap-1.5 text-ink">
          <CircleCheck {...ICON} size={14} className="flex-none" />
          {shown.message}
        </p>
      ) : (
        <p role="alert" className="flex gap-1.5 text-ink">
          <TriangleAlert {...ICON} size={14} className="mt-px flex-none text-down" />
          <span>{shown.message} Ton réglage n'a pas changé.</span>
        </p>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------------------------- layout */

function Section({ title, intro, className, children }: { title: string; intro?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={className}>
      <h2 id={id} className="text-heading text-ink">
        {title}
      </h2>
      {intro ? <p className="mt-1 max-w-[68ch] text-ink-2">{intro}</p> : null}
      <div className="mt-3 rounded-card border border-line bg-card">{children}</div>
    </section>
  );
}

/** One setting: what it is and what it does on the left, its control on the right (under it on a phone). */
function Row({ title, titleId, description, children }: { title: string; titleId?: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-3 border-t border-line p-4 first:border-t-0 sm:p-5 md:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0">
        <h3 id={titleId} className="text-sm font-semibold text-ink">
          {title}
        </h3>
        <p className="mt-0.5 max-w-[58ch] text-ink-2">{description}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- page */

export function SettingsPage() {
  useTitle("Réglages");
  const settings = useSettings();

  // The settings are loaded once for the whole application: this page shows them as they are now.
  const reload = settings.reload;
  useEffect(() => reload(), [reload]);

  return (
    <div className="flex max-w-[52rem] flex-col gap-10">
      <div>
        <h1 className="text-title text-ink">Réglages</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">Chaque changement s'enregistre tout seul, dès que tu le fais.</p>
      </div>
      {settings.resource.status === "loading" ? (
        <Loading label="Chargement des réglages">
          <div className="flex flex-col gap-6">
            <Skeleton className="h-56" />
            <Skeleton className="h-40" />
            <Skeleton className="h-28" />
          </div>
        </Loading>
      ) : settings.resource.status === "error" ? (
        <ErrorState error={settings.resource.error} title="Tes réglages n'ont pas pu être chargés" onRetry={settings.reload} />
      ) : (
        <SettingsContent settings={settings.resource.data} onChange={settings.set} />
      )}
    </div>
  );
}

function SettingsContent({ settings, onChange }: { settings: SettingsResponse; onChange: (settings: SettingsResponse) => void }) {
  const { api } = useEnv();
  const [statuses, setStatuses] = useState<Readonly<Record<string, SaveStatus>>>({});
  const setStatus = (status: SettledStatus): void => setStatuses((current) => ({ ...current, [status.key]: status }));
  const setSaving = (key: string): void =>
    setStatuses((current) => {
      const before = current[key];
      return { ...current, [key]: { key, state: "saving", previous: before === undefined ? null : before.state === "saving" ? before.previous : before } };
    });
  // The changes still on their way, oldest first: each one is shown as done until its answer says otherwise.
  const [pending, setPending] = useState<ReadonlyArray<{ turn: number; preview: SettingsPatchBody }>>([]);
  const turns = useRef(0);

  const run: Saver["run"] = async (key, change, options = {}) => {
    const turn = ++turns.current;
    const { preview } = options;
    setSaving(key);
    if (preview) setPending((current) => [...current, { turn, preview }]);
    try {
      onChange(await change());
      setStatus({ key, state: "saved", message: options.done ?? "Enregistré", turn });
      return true;
    } catch (error) {
      setStatus({ key, state: "error", message: failureSentence(error) });
      return false;
    } finally {
      setPending((current) => current.filter((entry) => entry.turn !== turn));
    }
  };
  const forget: Saver["forget"] = (key) => setStatuses((current) => (key in current ? Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)) : current));
  const saver: Saver = { statuses, run, forget, patch: (key, body) => run(key, () => api.patchSettings(body), { preview: body }) };
  const shown = pending.reduce((result, entry) => withPatch(result, entry.preview), settings);

  return (
    <>
      <GameSection game={shown.game} saver={saver} />
      <AiSection ai={shown.ai} saver={saver} />
      <ResetSection />
    </>
  );
}

/* ---------------------------------------------------------------------------------------------- game */

const OPPONENT_OPTIONS = OPPONENT_ORDER.map((value) => ({ value, label: opponentLabel(value) }));
const SPEED_OPTIONS = SPEEDS.map((speed) => ({ value: String(speed), label: `×${speed}`, ariaLabel: `Vitesse ×${speed}` }));

function GameSection({ game, saver }: { game: SettingsResponse["game"]; saver: Saver }) {
  const pauseId = useId();
  return (
    <Section title="Jeu">
      <Row
        title="Adversaire proposé"
        description="Celui qui est déjà choisi quand tu lances une partie. Tu peux toujours en prendre un autre au moment de lancer."
      >
        <SelectField<Opponent>
          label="Adversaire proposé"
          hideLabel
          options={OPPONENT_OPTIONS}
          value={game.defaultOpponent}
          onChange={(defaultOpponent) => void saver.patch("game.defaultOpponent", { game: { defaultOpponent } })}
          hint={OPPONENT_DESCRIPTIONS[game.defaultOpponent]}
        />
        <SaveNote saver={saver} name="game.defaultOpponent" />
      </Row>
      <Row
        title="Vitesse de l'horloge"
        description="La vitesse à laquelle les jours défilent quand tu lances la lecture d'une nouvelle partie. Pendant la partie, tu la changes quand tu veux."
      >
        <Segmented
          legend="Vitesse de l'horloge"
          hideLegend
          options={SPEED_OPTIONS}
          value={String(game.defaultSpeed)}
          onChange={(value) => void saver.patch("game.defaultSpeed", { game: { defaultSpeed: Number(value) as Speed } })}
          className="num max-w-56"
        />
        <p className="num mt-1 text-xs text-ink-2">Un jour toutes les {formatNumber(DAY_INTERVAL_MS[game.defaultSpeed] / 1000, { digits: 2 })} s.</p>
        <SaveNote saver={saver} name="game.defaultSpeed" />
      </Row>
      <Row
        title="Pause quand un ordre s'exécute"
        titleId={pauseId}
        description="L'horloge s'arrête dès qu'un ordre qui attendait son prix s'exécute (un stop-loss, un objectif de gain, un achat à prix limite) : tu as le temps de lire ce qui s'est passé."
      >
        <Switch
          checked={game.pauseOnFill}
          onChange={(pauseOnFill) => void saver.patch("game.pauseOnFill", { game: { pauseOnFill } })}
          labelledBy={pauseId}
          onLabel="Activée"
          offLabel="Désactivée"
        />
        <SaveNote saver={saver} name="game.pauseOnFill" />
      </Row>
    </Section>
  );
}

/* ------------------------------------------------------------------------------------------------ AI */

const PROVIDER_LABELS: Record<AiProvider, string> = {
  anthropic: "Anthropic (Claude)",
  openai_compatible: "Service compatible OpenAI",
};

const PROVIDER_OPTIONS: ReadonlyArray<ChoiceOption<AiProvider>> = [
  { value: "anthropic", label: PROVIDER_LABELS.anthropic, description: "L'API de Claude, avec ta propre clé." },
  {
    value: "openai_compatible",
    label: PROVIDER_LABELS.openai_compatible,
    description: "OpenAI, Mistral, ou un modèle qui tourne sur cet ordinateur : tout service qui parle ce format.",
  },
];

const TRIGGER_OPTIONS: ReadonlyArray<ChoiceOption<AiTrigger>> = [
  { value: "auto", label: "À la fin de chaque partie", description: "L'analyse est demandée dès qu'une partie se termine : une demande au service par partie." },
  { value: "on_demand", label: "Seulement quand je la demande", description: "Un bouton de la page de résultat la demande, pour les parties que tu choisis." },
];

/** Addresses the player would otherwise have to look up. */
const BASE_URL_SHORTCUTS = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { label: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { label: "Ollama, sur cet ordinateur", baseUrl: "http://localhost:11434/v1" },
] as const;

/** What the chosen service still lacks before it can write an analysis. */
function missingParts(ai: SettingsResponse["ai"]): string[] {
  if (ai.provider === "anthropic") return ai.anthropic.key.source === "none" ? ["la clé d'API"] : [];
  const parts: string[] = [];
  if (ai.openaiCompatible.baseUrl === null) parts.push("l'adresse du service");
  if (ai.openaiCompatible.model === null) parts.push("le nom du modèle");
  return parts;
}

type TestState =
  | { provider: AiProvider; state: "running" }
  | { provider: AiProvider; state: "answered"; result: AiTestResponse }
  /** The request itself was refused (no address to ask yet) or never arrived. */
  | { provider: AiProvider; state: "refused"; message: string };

function AiSection({ ai, saver }: { ai: SettingsResponse["ai"]; saver: Saver }) {
  const { api } = useEnv();
  const enabledId = useId();
  const [test, setTest] = useState<TestState | null>(null);

  const provider = ai.provider;
  const model = provider === "anthropic" ? ai.anthropic.model : ai.openaiCompatible.model;
  const key = provider === "anthropic" ? ai.anthropic.key : ai.openaiCompatible.key;
  const noAddressYet = provider === "openai_compatible" && ai.openaiCompatible.baseUrl === null;
  const missing = missingParts(ai);
  const myTest = test !== null && test.provider === provider ? test : null;
  const listed = myTest?.state === "answered" && myTest.result.ok ? myTest.result.models : null;

  const runTest = async (): Promise<void> => {
    setTest({ provider, state: "running" });
    try {
      setTest({ provider, state: "answered", result: await api.testAi(provider) });
    } catch (error) {
      setTest({ provider, state: "refused", message: failureSentence(error) });
    }
  };
  // What a test said about a key or an address no longer holds once either changes.
  const forgetTest = (): void => setTest(null);

  return (
    <Section title="Analyse par IA">
      <Row
        title="Faire rédiger l'analyse par une IA"
        titleId={enabledId}
        description={
          <>
            À la fin d'une partie, le jeu rédige lui-même ton analyse, sans connexion : il ne te manque rien. Avec cette option, un service
            d'IA la rédige à sa place, avec ta propre clé. Chaque analyse t'est alors facturée par ce service, à son tarif.
          </>
        }
      >
        <Switch checked={ai.enabled} onChange={(enabled) => void saver.patch("ai.enabled", { ai: { enabled } })} labelledBy={enabledId} onLabel="Activée" offLabel="Désactivée" />
        {/* What the switch means right now: nothing leaves, everything is ready, or something is still missing. */}
        {!ai.enabled ? (
          <p className="text-xs text-ink-2">
            Aucune demande ne part vers un service d'IA.
            {ai.anthropic.key.source === "environment"
              ? " Une clé ANTHROPIC_API_KEY existe dans l'environnement du serveur : elle n'est pas utilisée tant que cette option est désactivée."
              : null}
          </p>
        ) : ai.ready ? (
          <p className="text-xs text-ink">
            Tout est prêt : {ai.trigger === "auto" ? "l'analyse de ta prochaine partie sera demandée à" : "tu pourras demander ton analyse à"}{" "}
            {PROVIDER_LABELS[provider]}
            {model !== null ? `, modèle ${model}` : ""}.
          </p>
        ) : (
          <p className="flex gap-1.5 text-xs text-ink">
            <TriangleAlert {...ICON} size={14} className="mt-px flex-none text-ink-2" />
            <span>Il manque encore {missing.join(" et ")}. En attendant, c'est l'analyse du jeu qui s'affiche, comme avant.</span>
          </p>
        )}
        <SaveNote saver={saver} name="ai.enabled" />
      </Row>

      {ai.enabled ? (
        <>
          <Row title="Service" description="Celui qui reçoit le déroulé de ta partie et renvoie l'analyse. Rien d'autre ne lui est envoyé.">
            <ChoiceList
              legend="Service d'IA"
              hideLegend
              options={PROVIDER_OPTIONS}
              value={provider}
              onChange={(next) => void saver.patch("ai.provider", { ai: { provider: next } })}
            />
            <SaveNote saver={saver} name="ai.provider" />
          </Row>

          {provider === "openai_compatible" ? (
            <Row
              title="Adresse du service"
              description="L'adresse de base de son API. Ta clé n'est envoyée qu'à cette adresse : elle doit commencer par https://, sauf pour un service qui tourne sur cet ordinateur."
            >
              <BaseUrlControl stored={ai.openaiCompatible.baseUrl} hasKey={ai.openaiCompatible.key.source === "settings"} saver={saver} onSaved={forgetTest} />
            </Row>
          ) : null}

          <Row
            title="Clé d'API"
            description={
              provider === "anthropic"
                ? "Elle se crée sur le site d'Anthropic. Elle est enregistrée sur cet ordinateur, à part de tes parties, et ne revient jamais sur cette page : seuls ses quatre derniers caractères s'affichent."
                : "Facultative : un modèle qui tourne sur cet ordinateur n'en demande pas. Elle est enregistrée sur cet ordinateur, pour l'adresse ci-dessus et pour elle seule, et ne revient jamais sur cette page."
            }
          >
            {/* Remounted with the service: a key typed for one is never left in the field of the other. */}
            <KeyControl key={provider} provider={provider} view={key} blocked={noAddressYet} saver={saver} onChanged={forgetTest} />
          </Row>

          <Row
            title="Modèle"
            description="Celui qui rédige l'analyse. « Tester la connexion » demande au service la liste de ses modèles : c'est gratuit, et cela vérifie l'adresse et la clé enregistrées."
          >
            <ModelControl key={provider} provider={provider} model={model} listed={listed} saver={saver} />
            <div className="mt-2">
              <Button variant="secondary" size="compact" onClick={() => void runTest()} busy={myTest?.state === "running"}>
                Tester la connexion
              </Button>
              <TestOutcome test={myTest} />
            </div>
          </Row>

          <Row title="Quand rédiger l'analyse" description="Tu choisis si chaque partie terminée déclenche une demande, donc une dépense, ou si c'est toi qui décides partie par partie.">
            <ChoiceList
              legend="Quand rédiger l'analyse"
              hideLegend
              options={TRIGGER_OPTIONS}
              value={ai.trigger}
              onChange={(trigger) => void saver.patch("ai.trigger", { ai: { trigger } })}
            />
            <SaveNote saver={saver} name="ai.trigger" />
          </Row>
        </>
      ) : null}
    </Section>
  );
}

function TestOutcome({ test }: { test: TestState | null }) {
  let content: ReactNode = null;
  if (test?.state === "answered" && test.result.ok) {
    const count = test.result.models.length;
    content = (
      <p className="flex gap-1.5 text-ink">
        <CircleCheck {...ICON} size={14} className="mt-px flex-none" />
        <span>
          {count === 0
            ? "Connexion réussie, mais le service ne donne pas la liste de ses modèles : écris le nom du tien ci-dessus."
            : `Connexion réussie : ${count} modèle${count > 1 ? "s" : ""} proposé${count > 1 ? "s" : ""}. Choisis le tien dans la liste ci-dessus.`}
        </span>
      </p>
    );
  } else if (test?.state === "answered" || test?.state === "refused") {
    const message = test.state === "refused" ? test.message : (test.result.message ?? "Le service n'a pas répondu comme attendu.");
    content = (
      <p className="flex gap-1.5 text-ink">
        <TriangleAlert {...ICON} size={14} className="mt-px flex-none text-down" />
        <span>{message}</span>
      </p>
    );
  }
  return (
    <div className={cx("text-xs", content === null ? null : "mt-1.5")} aria-live="polite">
      {content}
    </div>
  );
}

/** The address of an OpenAI-compatible service. Saved on request: changing it erases the key kept for the previous one. */
function BaseUrlControl({ stored, hasKey, saver, onSaved }: { stored: string | null; hasKey: boolean; saver: Saver; onSaved: () => void }) {
  const { api } = useEnv();
  const [text, setText] = useState(stored ?? "");
  // The server stores the address in its normal form (no trailing slash): show what it kept.
  useEffect(() => setText(stored ?? ""), [stored]);

  /** A new address is being written: the note of the previous save no longer describes the field. */
  const edit = (value: string): void => {
    setText(value);
    saver.forget("ai.baseUrl");
  };

  const typed = text.trim();
  const changed = typed !== (stored ?? "");
  const erasesKey = changed && hasKey;

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!changed || typed === "") return;
    void saver
      .run("ai.baseUrl", () => api.patchSettings({ ai: { openaiCompatible: { baseUrl: typed } } }), {
        done: erasesKey ? "Adresse enregistrée. La clé de l'ancienne adresse a été effacée." : "Adresse enregistrée",
      })
      .then((saved) => {
        if (!saved) return;
        // The key went with the previous address: what was said of it no longer holds.
        if (erasesKey) saver.forget("ai.key");
        onSaved();
      });
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <Field
        label="Adresse du service"
        inputMode="url"
        spellCheck={false}
        autoCapitalize="none"
        placeholder="https://api.openai.com/v1"
        value={text}
        onChange={(event) => edit(event.target.value)}
        className="[&_input]:[font-variant-numeric:normal]"
      />
      <div role="group" aria-label="Adresses courantes" className="mt-2 flex flex-wrap gap-2">
        {BASE_URL_SHORTCUTS.map((shortcut) => (
          <Button key={shortcut.baseUrl} variant="secondary" size="compact" className="font-medium" onClick={() => edit(shortcut.baseUrl)}>
            {shortcut.label}
          </Button>
        ))}
      </div>
      {erasesKey ? (
        <Warning className="mt-3">
          Une clé est enregistrée pour l'adresse actuelle. Si tu changes d'adresse, elle sera effacée : une clé n'est jamais envoyée à une autre
          adresse que celle pour laquelle tu l'as saisie.
        </Warning>
      ) : null}
      {changed ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="submit" size="compact" disabled={typed === ""} busy={saver.statuses["ai.baseUrl"]?.state === "saving"}>
            {erasesKey ? "Changer d'adresse et effacer la clé" : "Enregistrer l'adresse"}
          </Button>
          <Button variant="secondary" size="compact" onClick={() => setText(stored ?? "")}>
            Annuler
          </Button>
        </div>
      ) : null}
      <SaveNote saver={saver} name="ai.baseUrl" />
    </form>
  );
}

/** What the protocol accepts as a key: 8 to 512 printable characters, without a space. */
function keyProblem(key: string): string | undefined {
  if (key === "") return "Colle ta clé d'API dans ce champ.";
  if (key.length < 8) return "Une clé d'API compte au moins 8 caractères : celle-ci est incomplète.";
  if (key.length > 512) return "Cette clé est trop longue : vérifie ce que tu as collé.";
  if (!/^[\x21-\x7E]+$/.test(key)) return "Une clé d'API ne contient ni espace ni accent : vérifie ce que tu as collé.";
  return undefined;
}

const KEY_SOURCES: Record<Exclude<AiKeyView["source"], "none">, string> = {
  settings: "Clé enregistrée dans ces réglages",
  environment: "Clé trouvée dans l'environnement du serveur (ANTHROPIC_API_KEY)",
};

/** The key of a service: it only ever goes in. Once stored, the page knows where it comes from and how it ends. */
function KeyControl({
  provider,
  view,
  blocked,
  saver,
  onChanged,
}: {
  provider: AiProvider;
  view: AiKeyView;
  /** The compatible service has no address yet: its key belongs to an address, so it cannot be stored. */
  blocked: boolean;
  saver: Saver;
  onChanged: () => void;
}) {
  const { api } = useEnv();
  const [replacing, setReplacing] = useState(false);
  const [text, setText] = useState("");
  const [showError, setShowError] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const saving = saver.statuses["ai.key"]?.state === "saving";
  const problem = keyProblem(text.trim());

  if (blocked) {
    return <p className="text-ink-2">Indique d'abord l'adresse du service : la clé est enregistrée pour cette adresse, et pour elle seule.</p>;
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setShowError(true);
    if (problem !== undefined) {
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    void saver.run("ai.key", () => api.setAiKey(provider, text.trim()), { done: "Clé enregistrée" }).then((saved) => {
      if (!saved) return;
      setText("");
      setShowError(false);
      setReplacing(false);
      onChanged();
    });
  };

  const remove = (): void => {
    void saver.run("ai.key", () => api.deleteAiKey(provider), { done: "Clé supprimée" }).then((removed) => {
      if (removed) onChanged();
    });
  };

  const entering = view.source === "none" || replacing;

  return (
    <div>
      {view.source !== "none" ? (
        <div>
          <p className="text-ink">
            {KEY_SOURCES[view.source]}
            {view.hint !== null ? (
              <>
                , qui se termine par <span className="font-semibold">{view.hint}</span>
              </>
            ) : null}
            .
          </p>
          {view.source === "environment" ? (
            <p className="mt-0.5 text-xs text-ink-2">Elle ne sert qu'à cette analyse, et seulement parce que tu l'as activée. Une clé saisie ici passe avant elle.</p>
          ) : null}
          {replacing ? null : (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="compact"
                onClick={() => {
                  setReplacing(true);
                  saver.forget("ai.key");
                }}
              >
                {view.source === "settings" ? "Remplacer" : "Utiliser une autre clé"}
              </Button>
              {view.source === "settings" ? (
                <Button variant="secondary" size="compact" onClick={remove} busy={saving}>
                  <Trash2 {...ICON} />
                  Supprimer
                </Button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {entering ? (
        <form ref={formRef} onSubmit={onSubmit} noValidate className={view.source !== "none" ? "mt-3" : undefined}>
          <Field
            label={view.source === "none" ? "Clé d'API" : "Nouvelle clé d'API"}
            type="password"
            inputMode="text"
            spellCheck={false}
            autoCapitalize="none"
            // Masked, but not a login: browsers and password managers offer to save a password field
            // whose form disappears after a successful save, and they ignore `autocomplete="off"` on
            // one. A key saved that way would be offered on any page served from this address later.
            // "new-password" and the opt-out attributes of the common managers keep it out of their
            // stores; the field has no name, so nothing marks it as a credential.
            autoComplete="new-password"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            value={text}
            onChange={(event) => setText(event.target.value)}
            error={showError ? problem : undefined}
            className="[&_input]:[font-variant-numeric:normal]"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="submit" size="compact" busy={saving}>
              Enregistrer la clé
            </Button>
            {replacing ? (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => {
                  setReplacing(false);
                  setText("");
                  setShowError(false);
                }}
              >
                Annuler
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      <SaveNote saver={saver} name="ai.key" />
    </div>
  );
}

/** The model that writes the analysis: picked in the list a successful test brought back, or typed. */
function ModelControl({ provider, model, listed, saver }: { provider: AiProvider; model: string | null; listed: readonly string[] | null; saver: Saver }) {
  const [text, setText] = useState(model ?? "");
  const [byHand, setByHand] = useState(false);
  useEffect(() => setText(model ?? ""), [model]);

  const save = (next: string): void => {
    const body: SettingsPatchBody = provider === "anthropic" ? { ai: { anthropic: { model: next } } } : { ai: { openaiCompatible: { model: next } } };
    void saver.patch("ai.model", body);
  };
  /** Saves what was typed when it is a new name; an emptied field goes back to the stored one. */
  const commit = (): void => {
    const typed = text.trim();
    if (typed === "") setText(model ?? "");
    else if (typed !== model) save(typed);
  };

  const choices = listed !== null && listed.length > 0 && !byHand ? listed : null;

  return (
    <div>
      {choices !== null ? (
        <>
          <SelectField
            label="Modèle"
            hideLabel
            // The stored model stays selectable even when the service does not list it.
            options={[
              ...(model === null ? [{ value: "", label: "Choisis un modèle" }] : choices.includes(model) ? [] : [{ value: model, label: `${model} (actuel, absent de la liste)` }]),
              ...choices.map((name) => ({ value: name, label: name })),
            ]}
            value={model ?? ""}
            onChange={(next) => {
              if (next !== "" && next !== model) save(next);
            }}
          />
          <TextButton className="mt-1.5" onClick={() => setByHand(true)}>
            Écrire un autre nom
          </TextButton>
        </>
      ) : (
        <Field
          label="Nom du modèle"
          inputMode="text"
          spellCheck={false}
          autoCapitalize="none"
          placeholder={provider === "anthropic" ? undefined : "Ex. : le nom affiché par ton service"}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
          }}
          hint={listed !== null && listed.length > 0 ? undefined : "Il s'enregistre quand tu quittes le champ."}
          action={
            listed !== null && listed.length > 0 ? (
              <TextButton onClick={() => setByHand(false)}>Revenir à la liste</TextButton>
            ) : undefined
          }
          className="[&_input]:[font-variant-numeric:normal]"
        />
      )}
      <SaveNote saver={saver} name="ai.model" />
    </div>
  );
}

/* --------------------------------------------------------------------------------------------- reset */

/**
 * "Tout effacer": every game and the wallet. Kept apart at the end of the page, behind a dialog in
 * which the player types the word the server asks for.
 */
function ResetSection() {
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balanceAfter, setBalanceAfter] = useState<number | null>(null);

  const matches = typed.trim().toUpperCase() === RESET_WORD;

  const close = (): void => {
    setOpen(false);
    setTyped("");
    setError(null);
  };

  const confirm = async (): Promise<void> => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await api.resetAll();
      wallet.set(answer.wallet);
      setBalanceAfter(answer.wallet.balanceEur);
      close();
    } catch (caught) {
      setError(failureSentence(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    // A rule and more room above it: this section is not a setting, and must not be reached by habit.
    <Section title="Tout effacer" className="border-t border-line pt-10">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3 p-4 sm:p-5">
        <div className="min-w-0 flex-1 basis-72">
          <p className="max-w-[58ch] text-ink">
            Efface toutes tes parties, en cours comme terminées, et remet ton porte-monnaie à son montant de départ.
          </p>
          <p className="mt-0.5 max-w-[58ch] text-ink-2">Tes réglages et les cours déjà téléchargés sont gardés. Rien de ce qui est effacé ne peut être retrouvé.</p>
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            setBalanceAfter(null);
            setOpen(true);
          }}
        >
          <Trash2 {...ICON} />
          Tout effacer…
        </Button>
        <div aria-live="polite" className={cx("w-full", balanceAfter === null ? "hidden" : null)}>
          {balanceAfter !== null ? (
            <p className="flex gap-2 text-ink">
              <CircleCheck {...ICON} className="mt-0.5 flex-none" />
              <span>
                Tout est effacé. Ton porte-monnaie repart avec <strong className="num font-semibold">{formatEur(balanceAfter)}</strong>.{" "}
                <Link to={paths.home()} className="text-accent-soft">
                  Lancer une partie
                </Link>
              </span>
            </p>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={open}
        title="Tout effacer ?"
        confirmLabel="Tout effacer"
        cancelLabel="Ne rien effacer"
        busy={busy}
        confirmDisabled={!matches}
        error={error}
        onConfirm={() => void confirm()}
        onCancel={close}
      >
        <p>
          Toutes tes parties disparaissent, celle en cours comprise, avec leurs résultats. Ton porte-monnaie revient à son montant de départ : tes
          gains, tes pertes et tes recharges sont oubliés.
        </p>
        <p>Tes réglages et les cours déjà téléchargés sont gardés.</p>
        <Field
          label={`Pour confirmer, écris ${RESET_WORD}`}
          inputMode="text"
          autoCapitalize="characters"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void confirm();
            }
          }}
          className="mt-1 text-ink [&_input]:[font-variant-numeric:normal]"
        />
      </ConfirmDialog>
    </Section>
  );
}
