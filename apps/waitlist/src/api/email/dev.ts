import type { PerkTier } from '../db/schema.js';
import type { EmailMessage, EmailProvider } from './provider.js';

/**
 * Local dev & test email provider. Records sent messages in memory and logs
 * actionable confirmation/referral links to the terminal when verbose.
 */
export class DevEmailProvider implements EmailProvider {
  readonly sent: EmailMessage[] = [];
  readonly syncedContacts: Array<{ email: string; perkTier: PerkTier; signupNumber: number }> = [];

  constructor(private readonly verbose = true) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    this.sent.push(message);
    if (this.verbose) {
      console.log(`\n[waitlist:dev-email] To: ${message.to} | Subject: ${message.subject}`);
      const urlMatch = message.text.match(/https?:\/\/\S+/);
      if (urlMatch) {
        console.log(`[waitlist:dev-email] Link: ${urlMatch[0]}`);
      }
      console.log('');
    }
    return { id: `dev-${this.sent.length}` };
  }

  async syncConfirmedContact(email: string, perkTier: PerkTier, signupNumber: number): Promise<void> {
    this.syncedContacts.push({ email, perkTier, signupNumber });
  }
}
