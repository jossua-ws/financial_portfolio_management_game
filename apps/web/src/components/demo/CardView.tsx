/**
 * A decision card of the bot on screen: its title, when it was taken, its four facts, and the
 * figures behind it for whoever asks. Two shapes of the same content: the card being read (on the
 * raised surface, never a card inside a card), and a row of a list that opens in place.
 *
 * The sentences come from `lib/botCards.ts`; nothing is worded here.
 */
import { useId } from "react";
import type { ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleMinus, CirclePlus, Info, ShieldAlert, ShieldCheck, Target } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { CardFigure, CardText, CardTone } from "../../lib/botCards.ts";
import { ICON, cx } from "../ui.tsx";

/** The icon says what kind of moment the card is. It stays in the text colours: the words carry the meaning. */
const TONE_ICONS: Record<CardTone, LucideIcon> = {
  buy: CirclePlus,
  sell: CircleMinus,
  protect: ShieldCheck,
  loss: ShieldAlert,
  gain: Target,
};

const VERDICT_ICONS: Record<CardFigure["verdict"], LucideIcon> = {
  favorable: CircleCheck,
  unfavorable: CircleAlert,
  neutral: Info,
};

const VERDICT_LABELS: Record<CardFigure["verdict"], string> = {
  favorable: "Favorable",
  unfavorable: "Défavorable",
  neutral: "Pour information",
};

export function CardIcon({ tone, className }: { tone: CardTone; className?: string }) {
  const Icon = TONE_ICONS[tone];
  return <Icon {...ICON} size={18} className={cx("flex-none text-ink-2", className)} />;
}

/** The four facts, each under its label, in reading order. */
export function CardFacts({ text, className }: { text: CardText; className?: string }) {
  return (
    <dl className={cx("m-0 flex flex-col gap-2.5", className)}>
      {text.facts.map((fact) => (
        <div key={fact.label}>
          <dt className="text-xs font-semibold text-ink-2">{fact.label}</dt>
          <dd className="num m-0 max-w-[30rem] text-ink">{fact.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The indicator values behind the card, one line per rule, behind a disclosure: the card reads without them. */
export function CardFigures({ text, className }: { text: CardText; className?: string }) {
  if (text.figures.length === 0) return null;
  return (
    <details className={cx("group/figures", className)}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-xs text-accent-soft underline desk:min-h-7 [&::-webkit-details-marker]:hidden">
        <span className="group-open/figures:hidden">Voir les chiffres derrière cette fiche</span>
        <span className="hidden group-open/figures:inline">Masquer les chiffres</span>
      </summary>
      <ul className="m-0 mt-1 flex list-none flex-col gap-1.5 p-0">
        {text.figures.map((figure, index) => {
          const Icon = VERDICT_ICONS[figure.verdict];
          return (
            <li key={index} className="flex gap-2 text-xs text-ink">
              <Icon {...ICON} size={14} className="mt-0.5 flex-none text-ink-2" />
              <span className="num min-w-0 max-w-[30rem]">
                <span className="sr-only">{VERDICT_LABELS[figure.verdict]}. </span>
                {figure.text}
              </span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * The terms of the trade this card uses, each with its definition, behind a disclosure under the
 * facts: a word that is not known is explained where it was read, without leaving the card. The
 * whole lexicon is further down the column; these are its entries for this card.
 */
export function CardTerms({ text, className }: { text: CardText; className?: string }) {
  if (text.terms.length === 0) return null;
  return (
    <details className={cx("group/terms", className)}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-xs text-accent-soft underline desk:min-h-7 [&::-webkit-details-marker]:hidden">
        <span className="group-open/terms:hidden">Expliquer les mots de cette fiche</span>
        <span className="hidden group-open/terms:inline">Masquer les explications</span>
      </summary>
      <dl className="m-0 mb-1 mt-1 flex flex-col gap-2">
        {text.terms.map((entry) => (
          <div key={entry.id}>
            <dt className="text-xs font-semibold text-ink">{entry.term}</dt>
            <dd className="m-0 max-w-[30rem] text-xs text-ink-2">{entry.definition}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The card being read: on the raised surface, with whatever the screen puts under it (the way to go on). */
export function CardPanel({ text, headingId, children }: { text: CardText; headingId?: string; children?: ReactNode }) {
  const ownId = useId();
  const id = headingId ?? ownId;
  return (
    <article aria-labelledby={id} className="rounded-card bg-raised p-3 sm:p-4">
      <header className="flex items-start gap-2.5">
        <CardIcon tone={text.tone} className="mt-0.5" />
        <div className="min-w-0">
          <h3 id={id} className="text-sm font-semibold text-ink">
            {text.title}
          </h3>
          <p className="num text-xs text-ink-2">{text.when}</p>
        </div>
      </header>
      <CardFacts text={text} className="mt-3" />
      <CardTerms text={text} className="mt-2" />
      <CardFigures text={text} />
      {children}
    </article>
  );
}

/**
 * A card as a row of a list: its headline and its day, and the four facts when it is opened.
 * `onPoint` tells the screen that this row is being looked at (hovered, focused or opened), so
 * that a chart beside the list can show its day. `onOpen` tells it that the player opened the row
 * to read it, and only that: a screen can then bring the asset of the card into view, which a mere
 * hover must not do.
 */
export function CardRow({
  text,
  meta,
  extra,
  onPoint,
  onUnpoint,
  onOpen,
}: {
  text: CardText;
  /** Under the headline: the day, and whatever the list knows more ("exécuté à 322,40 €"). */
  meta: ReactNode;
  /** Shown with the facts when the row is open (the execution of the order). */
  extra?: ReactNode;
  onPoint?: () => void;
  onUnpoint?: () => void;
  onOpen?: () => void;
}) {
  return (
    <li className="border-b border-line/55">
      <details
        className="group/card"
        onToggle={(event) => {
          if (!event.currentTarget.open) return;
          onPoint?.();
          onOpen?.();
        }}
        onMouseEnter={onPoint}
        onMouseLeave={onUnpoint}
        onFocus={onPoint}
        onBlur={onUnpoint}
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-start gap-2.5 py-2.5 [&::-webkit-details-marker]:hidden">
          <CardIcon tone={text.tone} className="mt-0.5" />
          <span className="min-w-0 flex-1">
            <span className="num block text-ink">{text.headline}</span>
            <span className="num block text-xs text-ink-2">{meta}</span>
          </span>
          <ChevronDown {...ICON} className="mt-1 flex-none text-ink-2 transition-transform duration-150 ease-out group-open/card:rotate-180" />
        </summary>
        <div className="pb-3 pl-7">
          <CardFacts text={text} />
          {extra}
          <CardTerms text={text} className="mt-1" />
          <CardFigures text={text} />
        </div>
      </details>
    </li>
  );
}
