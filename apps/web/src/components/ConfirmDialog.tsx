/**
 * A confirmation for an action that cannot be undone. Built on the native <dialog>: focus moves
 * inside, Tab stays inside, Escape cancels, and focus returns to the button that opened it.
 */
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { Button } from "./ui.tsx";

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  busy = false,
  confirmDisabled = false,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  /** Keeps the confirmation out of reach until the dialog's own condition is met (a word to type). */
  confirmDisabled?: boolean;
  /** Shown when the confirmed action failed; the dialog stays open. */
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current && !busy) onCancel();
      }}
      className="m-auto w-[min(calc(100vw-2rem),28rem)] rounded-panel border border-line bg-card p-0 text-ink shadow-float"
    >
      <div className="p-5">
        <h2 id={titleId} className="text-heading">
          {title}
        </h2>
        <div className="mt-2 flex flex-col gap-2 text-ink-2">{children}</div>
        {error ? (
          <p role="alert" className="mt-3 text-ink">
            {error}
          </p>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button onClick={onConfirm} busy={busy} disabled={confirmDisabled}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
