import { Resend } from 'resend';

import type { EmailMessage, EmailProvider } from './provider.js';

export interface ResendEmailProviderConfig {
  apiKey: string;
  fromEmail: string;
  audienceId?: string;
}

export class ResendEmailProvider implements EmailProvider {
  private resendInstance: Resend | null = null;
  private readonly apiKey: string;
  private readonly fromEmail: string;
  private readonly audienceId?: string;

  constructor(config: ResendEmailProviderConfig) {
    this.apiKey = config.apiKey;
    this.fromEmail = config.fromEmail;
    this.audienceId = config.audienceId;
  }

  private getClient(): Resend {
    // Lazy so non-email routes (/stats, /unsubscribe, webhooks) do not crash if RESEND_API_KEY is unset.
    if (!this.resendInstance) this.resendInstance = new Resend(this.apiKey);
    return this.resendInstance;
  }

  async send(message: EmailMessage): Promise<{ id?: string }> {
    const { data, error } = await this.getClient().emails.send({
      from: this.fromEmail,
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      headers: {
        'List-Unsubscribe': `<${message.oneClickUnsubscribeUrl ?? message.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });

    if (error) {
      throw new Error(`Resend failed to send email: ${error.message}`);
    }

    return { id: data?.id };
  }

  async syncConfirmedContact(email: string): Promise<void> {
    if (!this.audienceId) return;

    const { error } = await this.getClient().contacts.create({
      audienceId: this.audienceId,
      email,
      unsubscribed: false,
    });

    if (error) {
      // Non-fatal: the Postgres ledger remains the source of truth.
      console.warn('Resend audience sync warning:', error.message);
    }
  }
}
