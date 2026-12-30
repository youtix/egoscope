'use client';

import { AlertDialog } from '@base-ui/react/alert-dialog';
import { use, useEffect, useId, useRef, useState } from 'react';

import { BUTTON_LABEL_CLASSES, buttonClasses } from './button-styles';
import { ACTIONS_CLASSES, BACKDROP_CLASSES, POPUP_CLASSES, TITLE_CLASSES } from './dialog-styles';
import { FormContext } from './form-context';

import type { MouseEvent, ReactNode } from 'react';

/** One question of a confirmation: what it asks, what follows, and the words of the button that agrees. */
export type ConfirmationStep = Readonly<{
  title: string;
  description: string;
  confirmLabel: string;
}>;

export type ConfirmDialogProps = ConfirmationStep &
  Readonly<{
    /** The label of the button that opens the confirmation (IHM-62). */
    triggerLabel: string;
    /** `danger` for an action that erases data. */
    variant?: 'primary' | 'danger';
    /** The label of the button that closes the confirmation without acting. */
    cancelLabel: string;
    /** What the action changes or erases, under the first question (JOU-24, IHM-68). */
    children?: ReactNode;
    /**
     * A second question, asked once the first is agreed to, for an action that
     * cannot be undone, such as deleting a player's data (JOU-24).
     */
    secondStep?: ConfirmationStep;
    /**
     * Why the action is not available now, such as offline for an action that needs
     * the server: the trigger is disabled and this sentence shows under it, read
     * with it (IHM-57, IHM-58).
     */
    disabledReason?: string;
  }>;

/** Submits the form of the button that `event` presses, with the button as its submitter. */
function submitOwnForm(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
  const button = event.currentTarget;
  button.form?.requestSubmit(button);
}

type ConfirmTriggerProps = Readonly<{
  label: string;
  variant: 'primary' | 'danger';
  disabledReason: string | undefined;
}>;

/** The button that opens the confirmation: disabled, with its reason under it, when there is one (IHM-58). */
function ConfirmTrigger({ label, variant, disabledReason }: ConfirmTriggerProps): ReactNode {
  const reasonId = useId();
  const isDisabled = disabledReason !== undefined;
  const trigger = (
    <AlertDialog.Trigger
      className={buttonClasses(variant)}
      disabled={isDisabled}
      aria-describedby={isDisabled ? reasonId : undefined}
    >
      <span className={BUTTON_LABEL_CLASSES}>{label}</span>
    </AlertDialog.Trigger>
  );
  if (!isDisabled) {
    return trigger;
  }
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1">
      {trigger}
      <span id={reasonId} className="max-w-full text-sm text-ink-muted">
        {disabledReason}
      </span>
    </span>
  );
}

/**
 * Asks before a Form's submission: a button opens a dialog that asks the question
 * and says what follows, and only its confirm button submits the form; Cancel,
 * where the focus starts, or Escape closes it without acting. With `secondStep`,
 * the question is asked twice, the focus moving to the second one, as erasing a
 * player's data asks (JOU-24). Every button says what it does (IHM-62). Renders
 * only inside a Form, whose fields, errors and kept input it shares. An action
 * that is unavailable, such as one that needs the server while the phone is
 * offline, has a disabled trigger that says why (IHM-57, IHM-58), and a reason
 * that appears while the dialog is open closes it with nothing submitted.
 */
export function ConfirmDialog({
  triggerLabel,
  variant = 'primary',
  title,
  description,
  confirmLabel,
  cancelLabel,
  children,
  secondStep,
  disabledReason,
}: ConfirmDialogProps): ReactNode {
  const form = use(FormContext);
  const [open, setOpen] = useState(false);
  const [onSecondStep, setOnSecondStep] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (onSecondStep) {
      headingRef.current?.focus();
    }
  }, [onSecondStep]);
  if (form === undefined) {
    throw new Error('ConfirmDialog renders only inside a Form, whose submission it confirms.');
  }
  const step =
    onSecondStep && secondStep !== undefined ? secondStep : { title, description, confirmLabel };
  const changeOpen = (isOpen: boolean): void => {
    setOpen(isOpen);
    setOnSecondStep(false);
  };
  if (disabledReason !== undefined && open) {
    changeOpen(false);
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={changeOpen}>
      <ConfirmTrigger label={triggerLabel} variant={variant} disabledReason={disabledReason} />
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={BACKDROP_CLASSES} />
        <AlertDialog.Popup className={POPUP_CLASSES}>
          <AlertDialog.Title ref={headingRef} tabIndex={-1} className={TITLE_CLASSES}>
            {step.title}
          </AlertDialog.Title>
          <AlertDialog.Description>{step.description}</AlertDialog.Description>
          {!onSecondStep && children}
          <div className={ACTIONS_CLASSES}>
            <AlertDialog.Close className={buttonClasses('secondary')}>
              <span className={BUTTON_LABEL_CLASSES}>{cancelLabel}</span>
            </AlertDialog.Close>
            {secondStep === undefined || onSecondStep ? (
              <button
                key="confirm"
                type="submit"
                form={form.formId}
                className={buttonClasses(variant)}
                onClick={(event) => {
                  submitOwnForm(event);
                  changeOpen(false);
                }}
              >
                <span className={BUTTON_LABEL_CLASSES}>{step.confirmLabel}</span>
              </button>
            ) : (
              <button
                key="continue"
                type="button"
                className={buttonClasses(variant)}
                onClick={() => setOnSecondStep(true)}
              >
                <span className={BUTTON_LABEL_CLASSES}>{step.confirmLabel}</span>
              </button>
            )}
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
