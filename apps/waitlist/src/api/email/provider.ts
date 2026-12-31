import type { PerkTier } from '../db/schema.js';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  unsubscribeUrl: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<{ id?: string; devPreviewUrl?: string }>;
  syncConfirmedContact(email: string, perkTier: PerkTier, signupNumber: number): Promise<void>;
}
