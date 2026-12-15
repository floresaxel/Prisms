import { useEffect, useState, type AnimationEvent, type HTMLAttributes } from 'react';

import { glassRef } from './glass';

/** Long enough for the leave animation (theme.css px-glass-toast-out); the fallback if it never reports its end. */
const LEAVE_MS = 260;

/**
 * A toast that is a pane of clear glass (glass.ts, theme.css .px-glass). It
 * floats up into place when `message` arrives and sinks away when it is
 * cleared — staying mounted, still saying its last words, until it is gone. A
 * new message while it shows just changes the words.
 */
export function GlassToast({ message, className, ...rest }: { message: string | null } & Omit<HTMLAttributes<HTMLDivElement>, 'children'>) {
  const [said, setSaid] = useState(message);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (message) {
      setSaid(message);
      setLeaving(false);
      return undefined;
    }
    setLeaving(true);
    // reduced motion, or a tab in the background: don't wait on an animation that may never end
    const t = window.setTimeout(() => setSaid(null), LEAVE_MS);
    return () => window.clearTimeout(t);
  }, [message]);

  if (!said) return null;
  const onAnimationEnd = (e: AnimationEvent<HTMLDivElement>) => {
    if (leaving && e.target === e.currentTarget) setSaid(null);
  };
  return (
    <div ref={glassRef} className={`px-glass ${className ?? ''}`} data-state={leaving ? 'out' : 'in'} onAnimationEnd={onAnimationEnd} {...rest}>
      {said}
    </div>
  );
}
