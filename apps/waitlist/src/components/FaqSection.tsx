import { CaretDown } from '@phosphor-icons/react';
import { useState } from 'react';

const FAQ_ITEMS = [
  {
    id: 'when',
    question: 'When does Prisms launch?',
    answer:
      'We are preparing staged early access waves now. Founding Members (#1 to #500) receive Wave 1 invites first, followed by Early Bird members in Wave 2.',
  },
  {
    id: 'redeem',
    question: 'How do I claim my perk when Prisms releases?',
    answer:
      'Create your account using the same email address you confirmed here and your Founding Member or Early Bird perk attaches automatically. Your launch invite email also includes a personal claim link in case you prefer a different email.',
  },
  {
    id: 'platforms',
    question: 'Which platforms will be supported?',
    answer:
      'Prisms runs on web, desktop (Windows and macOS), and mobile (iOS and Android). All clients share the same fast local store and sync seamlessly when connected.',
  },
  {
    id: 'privacy',
    question: 'How is my data handled and exported?',
    answer:
      'Every note exports cleanly as plain Markdown files, and full account backups export as a single versioned file with optional AES-256 passphrase encryption. You can unsubscribe from waitlist updates in one click at any time.',
  },
];

export function FaqSection() {
  const [openId, setOpenId] = useState<string | null>(FAQ_ITEMS[0]!.id);

  return (
    <section
      id="faq"
      className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:px-8 lg:py-24"
    >
      <h2 className="font-display text-3xl font-medium tracking-[-0.025em] text-ink sm:text-4xl">
        Common questions
      </h2>

      <div className="mt-8 divide-y divide-floor rounded-xl border border-floor bg-surface">
        {FAQ_ITEMS.map((item) => {
          const isOpen = openId === item.id;
          return (
            <div key={item.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpenId(isOpen ? null : item.id)}
                className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left text-base font-medium text-ink transition-colors hover:bg-surface-2/60"
              >
                <span>{item.question}</span>
                <CaretDown
                  size={18}
                  weight="bold"
                  className={`shrink-0 text-dim transition-transform duration-200 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>
              {isOpen ? (
                <div className="px-6 pb-5 text-sm leading-relaxed text-dim">
                  {item.answer}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
