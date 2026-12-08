/**
 * The order ticket. A beginner must be able to place a first order without knowing the vocabulary:
 * every choice says what it does in one sentence, the estimate shows what will leave the cash, and
 * a refusal names the problem and what to change.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { CircleCheck, StepForward, TriangleAlert } from "lucide-react";
import type { OrderType, Side } from "@portfolio-game/engine";
import type { InstrumentView, SessionView } from "@portfolio-game/protocol";
import { formatEur, formatNumber, formatPct, formatPrice, formatRate, parseDecimal, toInputText } from "../../lib/format.ts";
import { REJECT_MESSAGES, holdingLabel, unitsLabel } from "../../lib/labels.ts";
import { EMPTY_DRAFT, checkTicket, ticketContext } from "../../lib/orders.ts";
import type { Estimate, TicketCheck, TicketDraft, TicketField } from "../../lib/orders.ts";
import { placeOrder, setTicketSide, setTicketType, stepOneDay, useGame } from "../../stores/game.ts";
import { Button, ChoiceList, Field, Hint, ICON, Segmented, Warning } from "../ui.tsx";
import type { ChoiceOption } from "../ui.tsx";

const SIDE_OPTIONS = [
  { value: "buy", label: "Acheter" },
  { value: "sell", label: "Vendre" },
] as const;

const BUY_TYPES: ReadonlyArray<ChoiceOption<OrderType>> = [
  { value: "market", label: "Au prix du marché", description: "Acheté à la prochaine ouverture du marché, au prix du moment." },
  { value: "limit", label: "À mon prix (ordre limite)", description: "Acheté seulement si le cours descend jusqu'au prix que tu fixes." },
];

const SELL_TYPES: ReadonlyArray<ChoiceOption<OrderType>> = [
  { value: "market", label: "Au prix du marché", description: "Vendu à la prochaine ouverture du marché, au prix du moment." },
  { value: "limit", label: "Objectif de gain", description: "Vendu tout seul si le cours monte jusqu'au prix que tu vises." },
  { value: "stop", label: "Stop-loss", description: "Vendu tout seul si le cours tombe jusqu'à ton seuil : ça limite ta perte." },
];

/** Shares of the position offered as quick choices when selling. */
const SELL_SHARES = [
  { label: "25 %", share: 0.25 },
  { label: "50 %", share: 0.5 },
  { label: "Tout", share: 1 },
] as const;

const SYMBOL = { EUR: "€", USD: "$" } as const;

function estimateCaption(estimate: Estimate, instrument: InstrumentView): string {
  const price = formatPrice(estimate.price, instrument.quoteCcy);
  if (estimate.basis === "limit") return `Estimation à ton prix (${price}).`;
  if (estimate.basis === "stop") return `Estimation à ton seuil (${price}). Si le cours ouvre plus bas, la vente se fait à ce cours d'ouverture.`;
  return `Estimation au dernier cours (${price}). Le prix réel sera celui de la prochaine ouverture du marché.`;
}

function submitLabel(side: Side, type: OrderType, check: TicketCheck, instrument: InstrumentView): string {
  const { request } = check;
  if (side === "buy") return request?.amountEur !== undefined ? `Acheter pour ${formatEur(request.amountEur)}` : request?.qty !== undefined ? `Acheter ${holdingLabel(request.qty, instrument)}` : "Acheter";
  if (type === "stop") return "Placer le stop-loss";
  if (type === "limit") return "Placer l'objectif de gain";
  return request?.qty !== undefined ? `Vendre ${holdingLabel(request.qty, instrument)}` : "Vendre";
}

/** `nextDay` offers to advance the clock right from the message that tells the player to do so. */
type Feedback = { tone: "success" | "error"; text: string; nextDay?: boolean } | null;

type Fields = Omit<TicketDraft, "side" | "type">;

export function OrderTicket({
  view,
  instrument,
  openToday,
}: {
  view: SessionView;
  instrument: InstrumentView;
  /** False when this asset's market has no session on the current day. */
  openToday: boolean;
}) {
  const headingId = useId();
  const side = useGame((state) => state.ticketSide);
  const storedType = useGame((state) => state.ticketType);
  const placing = useGame((state) => state.placing);
  const synced = useGame((state) => state.synced);
  const advancing = useGame((state) => state.advancing);
  const [fields, setFields] = useState<Fields>(EMPTY_DRAFT);
  const [touched, setTouched] = useState<ReadonlySet<TicketField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  // A stop-loss only exists on the sell side.
  const type: OrderType = side === "buy" && storedType === "stop" ? "market" : storedType;
  const draft = useMemo<TicketDraft>(() => ({ ...fields, side, type }), [fields, side, type]);
  const context = useMemo(() => ticketContext(view, instrument), [view, instrument]);
  const check = useMemo(() => checkTicket(draft, context, view), [draft, context, view]);

  // "Passe au jour suivant pour le voir" is out of date once the day has changed.
  const day = view.day;
  useEffect(() => setFeedback((current) => (current?.tone === "success" ? null : current)), [day]);

  const currency = instrument.quoteCcy;
  const unit = SYMBOL[currency];
  const finished = view.status === "finished";
  const nothingToSell = side === "sell" && !(context.heldQty > 0);

  const update = (patch: Partial<Fields>): void => {
    setFields((current) => ({ ...current, ...patch }));
    setFeedback(null);
  };
  /** Where a typed price stands against the last close: "−5,0 % par rapport au dernier cours". */
  const versusLastClose = (text: string): string | null => {
    const value = parseDecimal(text);
    if (value === null || !(value > 0) || context.lastClose === null) return null;
    return `${formatPct((value / context.lastClose - 1) * 100)} par rapport au dernier cours`;
  };
  const touch = (field: TicketField): void => setTouched((current) => (current.has(field) ? current : new Set(current).add(field)));
  const errorOf = (field: TicketField): string | undefined => (submitted || touched.has(field) ? check.errors[field] : undefined);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitted(true);
    setFeedback(null);
    if (!check.request) {
      // Next frame: the fields are marked invalid by then, and the first one takes the focus.
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const outcome = await placeOrder(check.request);
    if (outcome.ok) {
      setFields((current) => ({ ...EMPTY_DRAFT, sizing: current.sizing }));
      setTouched(new Set());
      setSubmitted(false);
      setFeedback({
        tone: "success",
        text: outcome.replayed
          ? "La connexion a été coupée pendant l'envoi, mais ton ordre était bien arrivé. Vérifie-le dans « Ordres en attente »."
          : type === "market"
            ? "Ordre enregistré. Il s'exécutera à la prochaine ouverture du marché : passe au jour suivant pour le voir."
            : "Ordre enregistré. Il attend son prix : tu le retrouves dans « Ordres en attente ».",
        nextDay: !outcome.replayed && type === "market",
      });
      return;
    }
    if (outcome.reason === "offline") {
      setFeedback({ tone: "error", text: "Connexion interrompue : ton ordre n'a pas été envoyé. Réessaie dès qu'elle est rétablie." });
    } else if (outcome.reason === "failed") {
      setFeedback({ tone: "error", text: "Le serveur n'a pas confirmé ton ordre. Vérifie tes ordres en attente avant de le repasser." });
    } else {
      setFeedback({ tone: "error", text: REJECT_MESSAGES[outcome.reason] });
    }
  };

  return (
    <form ref={formRef} onSubmit={(event) => void onSubmit(event)} noValidate className="@container flex flex-col gap-3" aria-labelledby={headingId}>
      <div>
        <h2 id={headingId} className="text-sm font-semibold text-ink">
          Passer un ordre sur {instrument.name}
        </h2>
        {/* Every price typed below is measured against this one: it stays in view on a phone too. */}
        {context.lastClose !== null ? (
          <p className="num mt-0.5 text-xs text-ink-2">
            Dernier cours : <span className="font-semibold text-ink">{formatPrice(context.lastClose, currency)}</span>
          </p>
        ) : null}
      </div>

      <Segmented
        legend="Que veux-tu faire ?"
        options={SIDE_OPTIONS}
        value={side}
        onChange={(value) => {
          setTicketSide(value);
          setFeedback(null);
        }}
        disabled={finished}
      />

      {nothingToSell ? (
        <p className="rounded-control border border-line px-3 py-2.5 text-ink-2">
          Tu ne détiens pas {instrument.name} : il n'y a rien à vendre. Pour en acheter, repasse sur « Acheter ».
        </p>
      ) : (
        <>
          <ChoiceList
            legend={side === "buy" ? "À quel prix acheter ?" : "Comment vendre ?"}
            options={side === "buy" ? BUY_TYPES : SELL_TYPES}
            value={type}
            onChange={(value) => {
              setTicketType(value);
              setFeedback(null);
            }}
            disabled={finished}
          />
          {type === "market" && !openToday ? <Hint>Ce marché est fermé aujourd'hui : ton ordre attendra sa réouverture.</Hint> : null}

          {type === "limit" ? (
            <Field
              label={side === "buy" ? "Ton prix maximum" : "Cours visé"}
              unit={unit}
              value={fields.limitPrice}
              onChange={(event) => update({ limitPrice: event.target.value })}
              onBlur={() => touch("limitPrice")}
              error={errorOf("limitPrice")}
              hint={versusLastClose(fields.limitPrice) ?? (side === "buy" ? "Un prix sous le dernier cours." : "Un prix au-dessus du dernier cours.")}
              disabled={finished}
            />
          ) : null}
          {type === "stop" ? (
            <Field
              label="Seuil du stop-loss"
              unit={unit}
              value={fields.stopPrice}
              onChange={(event) => update({ stopPrice: event.target.value })}
              onBlur={() => touch("stopPrice")}
              error={errorOf("stopPrice")}
              hint={versusLastClose(fields.stopPrice) ?? "Un prix sous le dernier cours, par exemple 5 % plus bas."}
              disabled={finished}
            />
          ) : null}

          {side === "buy" && fields.sizing === "amount" ? (
            <Field
              label="Montant en euros"
              unit="€"
              placeholder="Ex. : 500"
              value={fields.amount}
              onChange={(event) => update({ amount: event.target.value })}
              onBlur={() => touch("amount")}
              error={errorOf("amount")}
              hint={`Liquidités disponibles (ton argent non investi) : ${formatEur(context.cashEur)}`}
              action={
                <QuickChoice onClick={() => update({ sizing: "qty" })} disabled={finished}>
                  Saisir une quantité
                </QuickChoice>
              }
              disabled={finished}
            />
          ) : null}
          {side === "buy" && fields.sizing === "qty" ? (
            <Field
              label={instrument.assetClass === "crypto" ? `Quantité de ${instrument.name}` : "Nombre d'actions"}
              placeholder="Ex. : 1,5"
              value={fields.qty}
              onChange={(event) => update({ qty: event.target.value })}
              onBlur={() => touch("qty")}
              error={errorOf("qty")}
              hint="Tu peux acheter une fraction, par exemple 0,5."
              action={
                <QuickChoice onClick={() => update({ sizing: "amount" })} disabled={finished}>
                  Saisir un montant en euros
                </QuickChoice>
              }
              disabled={finished}
            />
          ) : null}
          {side === "sell" ? (
            <Field
              label={type === "market" ? "Quantité à vendre" : "Quantité concernée"}
              value={fields.qty}
              onChange={(event) => update({ qty: event.target.value, sellAll: false })}
              onBlur={() => touch("qty")}
              error={errorOf("qty")}
              hint={`Tu détiens ${holdingLabel(context.heldQty, instrument)}.`}
              action={
                <span role="group" aria-label="Part de ta position" className="flex gap-3">
                  {SELL_SHARES.map(({ label, share }) => (
                    <QuickChoice
                      key={label}
                      disabled={finished}
                      onClick={() => update({ qty: toInputText(context.heldQty * share, 6), sellAll: share === 1 })}
                      aria-label={share === 1 ? "Toute la position" : `${label} de la position`}
                    >
                      {label}
                    </QuickChoice>
                  ))}
                </span>
              }
              disabled={finished}
            />
          ) : null}

          {side === "buy" ? (
            <div className="grid grid-cols-1 gap-3 @[20rem]:grid-cols-2">
              <Field
                label="Stop-loss (facultatif)"
                unit={unit}
                value={fields.stopLoss}
                onChange={(event) => update({ stopLoss: event.target.value })}
                onBlur={() => touch("stopLoss")}
                error={errorOf("stopLoss")}
                hint={versusLastClose(fields.stopLoss) ?? "Un prix : revend tout seul si le cours baisse jusque-là."}
                disabled={finished}
              />
              <Field
                label="Objectif de gain (facultatif)"
                unit={unit}
                value={fields.takeProfit}
                onChange={(event) => update({ takeProfit: event.target.value })}
                onBlur={() => touch("takeProfit")}
                error={errorOf("takeProfit")}
                hint={versusLastClose(fields.takeProfit) ?? "Un prix : revend tout seul si le cours monte jusque-là."}
                disabled={finished}
              />
            </div>
          ) : null}

          {check.estimate ? <EstimateBlock estimate={check.estimate} side={side} instrument={instrument} feeRate={view.feeRate} fx={context.fx} /> : null}

          {check.warnings.map((warning) => (
            <Warning key={warning}>{warning}</Warning>
          ))}

          {submitted && check.formError ? (
            <p role="alert" className="flex gap-2 text-xs text-ink">
              <TriangleAlert {...ICON} className="mt-px flex-none text-down" />
              <span>{check.formError}</span>
            </p>
          ) : null}

          <Button type="submit" busy={placing} disabled={finished || !synced} className="w-full">
            {submitLabel(side, type, check, instrument)}
          </Button>
          {!synced && !finished ? <p className="text-xs text-ink-2">Connexion au serveur en cours : les ordres reprendront dès qu'elle est rétablie.</p> : null}
        </>
      )}

      <div aria-live="polite">
        {feedback ? (
          <p className="flex gap-2 text-xs text-ink">
            {feedback.tone === "success" ? (
              <CircleCheck {...ICON} className="mt-px flex-none text-ink" />
            ) : (
              <TriangleAlert {...ICON} className="mt-px flex-none text-down" />
            )}
            <span>{feedback.text}</span>
          </p>
        ) : null}
        {feedback?.nextDay ? (
          <Button variant="secondary" size="compact" onClick={stepOneDay} disabled={!synced || advancing || finished} className="mt-2">
            <StepForward {...ICON} />
            Passer au jour suivant
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** A small text action on a field's label line. Under a finger its hit area grows to 44px without moving the layout. */
function QuickChoice({ children, ...rest }: { children: string; onClick: () => void; disabled: boolean; "aria-label"?: string }) {
  return (
    <button
      type="button"
      {...rest}
      className="-my-3 inline-flex min-h-11 items-center rounded-sm text-xs text-accent-soft underline disabled:cursor-not-allowed disabled:opacity-55 desk:my-0 desk:min-h-0"
    >
      {children}
    </button>
  );
}

function EstimateBlock({
  estimate,
  side,
  instrument,
  feeRate,
  fx,
}: {
  estimate: Estimate;
  side: Side;
  instrument: InstrumentView;
  feeRate: number;
  fx: number;
}) {
  return (
    <div className="rounded-control bg-raised px-3 py-2.5">
      <dl className="num m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
        <dt className="text-ink-2">{side === "buy" ? "Tu obtiendras environ" : "Tu vends"}</dt>
        <dd className="m-0 text-right text-ink">{unitsLabel(estimate.qty, instrument)}</dd>
        <dt className="text-ink-2">Frais ({formatRate(feeRate)})</dt>
        <dd className="m-0 text-right text-ink">{formatEur(estimate.feeEur)}</dd>
        {instrument.quoteCcy === "USD" ? (
          <>
            <dt className="text-ink-2">Taux de change du jour</dt>
            <dd className="m-0 text-right text-ink">1&nbsp;$ = {formatNumber(fx, { digits: 4 })}&nbsp;€</dd>
          </>
        ) : null}
        <dt className="font-semibold text-ink">{side === "buy" ? "Coût total en euros, frais compris" : "Tu recevras environ, frais déduits"}</dt>
        <dd className="m-0 text-right font-semibold text-ink">{formatEur(estimate.totalEur)}</dd>
      </dl>
      <p className="mt-1.5 text-xs text-ink-2">{estimateCaption(estimate, instrument)}</p>
    </div>
  );
}
