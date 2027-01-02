/**
 * settings.update — the first wired command (§8.1, s10).
 *
 * Minimal-field patch (§2 principle 8): only the fields the user changed are
 * present; absent fields are never written. weather_location may be set to
 * null explicitly (clearing it) — that is different from omitting it.
 */
import { z } from 'zod';

// single source of truth: the same shape user_settings.weather_location uses
import { reservedHoursSchema, weatherLocationSchema } from '../domain/entities';

export const settingsUpdateSchema = z
  .strictObject({
    day_reset_hour: z.number().int().min(0).max(23).optional(),
    // SEC-3/F6: an IANA zone name is short ('America/Argentina/Buenos_Aires' is 30).
    timezone: z.string().min(1).max(100).optional(),
    weather_location: weatherLocationSchema.nullable().optional(),
    /** Built-in automation toggle (Annex L): show the generated journal day log. */
    journal_day_log: z.boolean().optional(),
    /** "Use this device's timezone": the account's zone follows the device's. */
    timezone_follow_device: z.boolean().optional(),
    /** Reserved hours: the whole list, replacing the last (null = back to the default). */
    reserved_hours: reservedHoursSchema.nullable().optional(),
    /** Whether sessions count by their focus factor; off = each counts in full. */
    focus_factor_enabled: z.boolean().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'settings.update requires at least one field',
  });
export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;

export const SETTINGS_UPDATE = 'settings.update' as const;
