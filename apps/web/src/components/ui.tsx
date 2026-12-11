/**
 * The small set of controls every screen shares. One button shape, one field, one segmented
 * control: the same vocabulary from the home screen to the order ticket.
 */
import { useId } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";
import { Link } from "react-router";
import { ArrowDownRight, ArrowUpRight, CircleAlert, Info, LoaderCircle, Minus, RefreshCw, TriangleAlert } from "lucide-react";
import { describeFailure } from "../lib/api.ts";
import { directionOf } from "../lib/format.ts";

/** Icons share one size and one stroke; they never carry meaning alone. */
export const ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/* ------------------------------------------------------------------------------------------ buttons */

type ButtonVariant = "primary" | "secondary" | "quiet";

const BUTTON_BASE =
  "inline-flex min-w-0 select-none items-center justify-center gap-2 rounded-control text-sm font-semibold no-underline " +
  "transition-[filter,background-color,color,transform] duration-150 ease-out " +
  "disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent enabled:hover:brightness-110 enabled:active:translate-y-px",
  secondary: "border border-line bg-transparent text-ink enabled:hover:bg-raised enabled:active:translate-y-px",
  quiet: "text-accent-soft enabled:hover:bg-raised",
};

const BUTTON_SIZES = {
  /** 42px with a mouse, 44px under a finger. */
  regular: "h-11 px-4 desk:h-[42px]",
  compact: "h-11 px-3 desk:h-9",
} as const;

export function buttonClass(variant: ButtonVariant = "primary", size: keyof typeof BUTTON_SIZES = "regular", extra?: string): string {
  return cx(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], extra);
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: keyof typeof BUTTON_SIZES;
  /** Shows a spinner and blocks the button while a request is in flight. */
  busy?: boolean;
}

export function Button({ variant = "primary", size = "regular", busy = false, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      className={buttonClass(variant, size, className)}
    >
      {busy ? <LoaderCircle {...ICON} className="animate-spin motion-reduce:animate-none" /> : null}
      {children}
    </button>
  );
}

/** A link that looks like a button, for navigation that is the main action of a block. */
export function ButtonLink({
  to,
  variant = "primary",
  size = "regular",
  replace = false,
  className,
  children,
}: {
  to: string;
  variant?: ButtonVariant;
  size?: keyof typeof BUTTON_SIZES;
  /** The page it leads to takes the place of this one in the history: "back" then skips this one. */
  replace?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const hover = variant === "primary" ? "hover:brightness-110 active:translate-y-px" : "hover:bg-raised";
  return (
    <Link to={to} replace={replace} className={cx(buttonClass(variant, size, className), hover)}>
      {children}
    </Link>
  );
}

/**
 * A small text action next to a label ("Tout vendre"). Under a finger its hit area grows to 44px
 * without moving the layout.
 */
export function TextButton({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "-my-3 inline-flex min-h-11 items-center rounded-sm text-xs text-accent-soft underline desk:my-0 desk:min-h-0",
        "disabled:cursor-not-allowed disabled:opacity-55",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* --------------------------------------------------------------------------------------- segmented */

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  /** Read by assistive technology when the label is not self-explanatory (an icon, "×2"). */
  ariaLabel?: string;
}

/**
 * A single choice among a few options. Built on native radio inputs: arrow keys move the choice,
 * and the group has a real name.
 */
export function Segmented<T extends string>({
  legend,
  hideLegend = false,
  options,
  value,
  onChange,
  disabled = false,
  className,
}: {
  legend: string;
  hideLegend?: boolean;
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={cx("m-0 min-w-0 border-0 p-0", className)} disabled={disabled}>
      <legend className={hideLegend ? "sr-only" : "mb-1 p-0 text-xs text-ink-2"}>{legend}</legend>
      <div
        className="grid overflow-hidden rounded-control border border-line"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option) => (
          <label key={option.value} className="relative min-w-0 border-l border-line first:border-l-0">
            <input
              type="radio"
              className="peer sr-only"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
              aria-label={option.ariaLabel}
            />
            <span
              className={
                "flex h-11 items-center justify-center whitespace-nowrap px-1 text-center text-sm font-medium text-ink-2 " +
                "transition-colors duration-150 ease-out hover:text-ink desk:h-9 " +
                "peer-checked:bg-raised peer-checked:font-semibold peer-checked:text-ink " +
                "peer-focus-visible:focus-ring-inset peer-disabled:cursor-not-allowed peer-disabled:opacity-55"
              }
            >
              {option.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  /** One sentence saying what choosing this does: the vocabulary is explained where it is met. */
  description: string;
}

/**
 * A single choice whose options need a sentence each. Native radio inputs in a list: the whole row
 * is the target, and the description is read with the option.
 */
export function ChoiceList<T extends string>({
  legend,
  hideLegend = false,
  options,
  value,
  onChange,
  disabled = false,
}: {
  legend: string;
  /** Hides the legend from the eye when a title beside the list already names it. */
  hideLegend?: boolean;
  options: ReadonlyArray<ChoiceOption<T>>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" disabled={disabled}>
      <legend className={hideLegend ? "sr-only" : "mb-1 p-0 text-xs text-ink-2"}>{legend}</legend>
      <div className="overflow-hidden rounded-control border border-line">
        {options.map((option) => (
          <label
            key={option.value}
            className={
              "flex min-h-11 cursor-pointer gap-2.5 border-t border-line px-3 py-2 transition-colors duration-150 ease-out first:border-t-0 " +
              "has-[:checked]:bg-raised has-[:focus-visible]:focus-ring-inset has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-55"
            }
          >
            <input
              type="radio"
              className="mt-0.5 h-4 w-4 flex-none"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">{option.label}</span>
              <span className="block text-xs text-ink-2">{option.description}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/* ------------------------------------------------------------------------------------------ switches */

/**
 * An option that is on or off. A native checkbox announced as a switch; its state is also written
 * beside it, so that it never depends on the colour of the track. The name comes from the element
 * `labelledBy` points at (the title of the setting).
 */
export function Switch({
  checked,
  onChange,
  labelledBy,
  describedBy,
  disabled = false,
  onLabel = "Activé",
  offLabel = "Désactivé",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  labelledBy: string;
  describedBy?: string;
  disabled?: boolean;
  onLabel?: string;
  offLabel?: string;
}) {
  return (
    <label className={cx("group inline-flex min-h-11 items-center gap-2.5 desk:min-h-9", disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer")}>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
      />
      <span
        aria-hidden="true"
        className={
          "relative h-6 w-10 flex-none rounded-full border border-line bg-page transition-colors duration-150 ease-out " +
          "peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-soft"
        }
      >
        <span className="absolute left-[3px] top-[3px] h-4 w-4 rounded-full bg-ink-2 transition-transform duration-150 ease-out group-has-[:checked]:translate-x-4 group-has-[:checked]:bg-on-accent" />
      </span>
      {/* The switch itself says "on" or "off" to assistive technology: this word is for the eye. */}
      <span aria-hidden="true" className="text-sm font-medium text-ink">
        {checked ? onLabel : offLabel}
      </span>
    </label>
  );
}

/* ------------------------------------------------------------------------------------------- fields */

interface SelectFieldProps<T extends string> {
  label: string;
  /** Hides the label from the eye when the row already carries it as its title. */
  hideLabel?: boolean;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** A single choice in a native list, for more options than a segmented control holds. Same box as a field. */
export function SelectField<T extends string>({ label, hideLabel = false, options, value, onChange, hint, disabled = false, className }: SelectFieldProps<T>) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={cx("min-w-0", className)}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "mb-1 block text-xs text-ink-2"}>
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        aria-describedby={hint ? hintId : undefined}
        className={
          "h-11 w-full min-w-0 rounded-control border border-line bg-page px-2 text-base text-ink transition-colors duration-150 ease-out " +
          "hover:border-ink-2 disabled:cursor-not-allowed disabled:opacity-55 desk:h-[38px] desk:text-sm"
        }
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {hint ? (
        <p id={hintId} className="mt-1 text-xs text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  /** Always-visible help under the field. */
  hint?: ReactNode;
  error?: string | undefined;
  /** Unit shown inside the field, on the right: "€", "$". */
  unit?: string;
  /** A small action on the label's line, e.g. "Tout vendre". */
  action?: ReactNode;
}

export function Field({ label, hint, error, unit, action, className, ...input }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  // The error replaces the hint: it says the same thing, applied to what was typed.
  const shownHint = error ? null : hint;
  const describedBy = error ? errorId : shownHint ? hintId : undefined;
  return (
    <div className={cx("min-w-0", className)}>
      <div className="mb-1 flex items-end justify-between gap-2">
        <label htmlFor={id} className="text-xs text-ink-2">
          {label}
        </label>
        {action}
      </div>
      <div className="relative">
        <input
          inputMode="decimal"
          autoComplete="off"
          {...input}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cx(
            "num h-11 w-full min-w-0 rounded-control border bg-page px-2.5 text-base text-ink desk:h-[38px] desk:text-sm",
            "transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:opacity-55",
            error ? "border-down" : "border-line hover:border-ink-2",
            unit ? "pr-8" : null,
          )}
        />
        {unit ? (
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-ink-2">
            {unit}
          </span>
        ) : null}
      </div>
      {error ? (
        <p id={errorId} className="mt-1 flex gap-1.5 text-xs text-ink">
          <CircleAlert {...ICON} size={14} className="mt-px flex-none text-down" />
          <span>{error}</span>
        </p>
      ) : null}
      {shownHint ? (
        <p id={hintId} className="mt-1 text-xs text-ink-2">
          {shownHint}
        </p>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------------------------- delta */

/**
 * A change or a gain: sign, arrow and colour together, never the colour alone.
 * `value` decides the direction once rounded the way `children` shows it.
 */
export function Delta({
  value,
  digits = 2,
  className,
  children,
}: {
  value: number;
  digits?: number;
  className?: string;
  children: ReactNode;
}) {
  const direction = directionOf(value, digits);
  const Arrow = direction > 0 ? ArrowUpRight : direction < 0 ? ArrowDownRight : Minus;
  const tone = direction > 0 ? "text-up" : direction < 0 ? "text-down" : "text-ink-2";
  return (
    <span className={cx("num inline-flex items-center gap-1 whitespace-nowrap font-semibold", tone, className)}>
      <Arrow {...ICON} className="flex-none" />
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------------------------------- states */

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx("animate-pulse rounded-control bg-raised motion-reduce:animate-none", className)} />;
}

/** Announces a loading block to assistive technology while skeletons hold its place. */
export function Loading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/** What went wrong, then what to do about it, then the way to do it. */
export function ErrorState({
  error,
  title,
  detail,
  onRetry,
  action,
  className,
}: {
  /** A failed request: its title and detail are derived from it unless given. */
  error?: unknown;
  title?: string;
  detail?: string;
  onRetry?: (() => void) | undefined;
  action?: ReactNode;
  className?: string;
}) {
  const text = error !== undefined ? describeFailure(error) : null;
  // A caller's title names what failed ("Tes parties n'ont pas pu être chargées"); the reason then becomes the detail.
  const shownTitle = title ?? text?.title ?? "Une erreur est survenue";
  const shownDetail = detail ?? (title !== undefined && text ? [text.title, text.detail].filter(Boolean).join(". ") : text?.detail) ?? null;
  return (
    <div role="alert" className={cx("flex flex-col items-start gap-3 rounded-card border border-line bg-card p-4 sm:p-5", className)}>
      <div className="flex gap-3">
        <TriangleAlert {...ICON} size={20} className="mt-0.5 flex-none text-down" />
        <div className="min-w-0">
          <p className="font-semibold text-ink">{shownTitle}</p>
          {shownDetail ? <p className="mt-0.5 max-w-[60ch] text-ink-2">{shownDetail}</p> : null}
        </div>
      </div>
      {onRetry || action ? (
        <div className="flex flex-wrap gap-2 pl-8">
          {onRetry ? (
            <Button variant="secondary" size="compact" onClick={onRetry}>
              <RefreshCw {...ICON} />
              Réessayer
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  );
}

/** An empty list says what will appear here and how to make it appear. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="py-2">
      <p className="font-medium text-ink">{title}</p>
      {children ? <p className="mt-0.5 max-w-[60ch] text-ink-2">{children}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

/** A short piece of context with an information icon, as under the order ticket. */
export function Hint({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cx("flex gap-2 text-xs text-ink-2", className)}>
      <Info {...ICON} className="mt-px flex-none text-accent-soft" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A non-blocking warning: something the player should know before going on. */
export function Warning({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cx("flex gap-2 text-xs text-ink", className)}>
      <TriangleAlert {...ICON} className="mt-px flex-none text-ink-2" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
