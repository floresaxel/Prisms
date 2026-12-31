import { Resend } from 'resend';

import type { EmailMessage, EmailProvider } from './provider.js';

export interface ResendEmailProviderConfig {
  apiKey: string;
  fromEmail: string;
  audienceId?: string;
}

export class ResendEmailProvider implements EmailProvider {
  private readonly resend: Resend;
  private readonly fromEmail: string;
  private readonly audienceId?: string;

  constructor(config: ResendEmailProviderConfig) {
    this.resend = new Resend(config.apiKey);
    this.fromEmail = config.fromEmail;
    this.audienceId = config.audienceId;
  }

  async send(message: EmailMessage): Promise<{ id?: string }> {
    const { data, error } = await this.resend.emails.send({
      from: this.fromEmail,
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      headers: {
        'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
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

    const { error } = await this.resend.contacts.create({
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
