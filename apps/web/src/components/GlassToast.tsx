import { useEffect, useState, type AnimationEvent, type HTMLAttributes, type ReactNode } from 'react';

import { glassRef } from './glass';

/** Long enough for the leave animation (theme.css px-glass-toast-out); the fallback if it never reports its end. */
const LEAVE_MS = 260;

/** A button on the toast — the Agenda's Undo. */
export interface GlassToastAction {
  label: string;
  onClick: () => void;
  testId?: string;
}

/**
 * A toast that is a pane of clear glass (glass.ts, theme.css .px-glass). It
 * floats up into place when `message` arrives and sinks away when it is
 * cleared — staying mounted, still saying its last words, until it is gone. A
 * new message while it shows just changes the words. An `action` puts a button
 * after the words (theme.css .px-glass-toast-act).
 */
export function GlassToast({
  message,
  action,
  className,
  ...rest
}: { message: ReactNode; action?: GlassToastAction } & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  const [said, setSaid] = useState<{ message: ReactNode; action?: GlassToastAction } | null>(message ? { message, action } : null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (message) {
      setSaid({ message, action });
      setLeaving(false);
      return undefined;
    }
    setLeaving(true);
    // reduced motion, or a tab in the background: don't wait on an animation that may never end
    const t = window.setTimeout(() => setSaid(null), LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [message, action]);

  if (!said) return null;
  const onAnimationEnd = (e: AnimationEvent<HTMLDivElement>) => {
    if (leaving && e.target === e.currentTarget) setSaid(null);
  };
  return (
    <div ref={glassRef} className={`px-glass ${className ?? ''}`} data-state={leaving ? 'out' : 'in'} onAnimationEnd={onAnimationEnd} {...rest}>
      {said.action ? <span className="px-glass-toast-msg">{said.message}</span> : said.message}
      {said.action && (
        <button
          type="button"
          className="px-glass-toast-act"
          data-testid={said.action.testId}
          // gone while it leaves: a second press must not undo twice
          disabled={leaving}
          onClick={said.action.onClick}
        >
          {said.action.label}
        </button>
      )}
    </div>
  );
}
