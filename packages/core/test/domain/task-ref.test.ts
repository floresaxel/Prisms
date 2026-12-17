/** The short ID people read on a task and a template (domain/task-ref.ts). */
import { describe, expect, it } from 'vitest';

import { taskRef, templateRef } from '../../src/domain/task-ref';

describe('task IDs', () => {
  it('a plain task is its number; one from a template starts with the template’s', () => {
    expect(taskRef({ ref_number: 143, template_number: null })).toBe('#143');
    expect(taskRef({ ref_number: 144, template_number: 3 })).toBe('#T3-144');
    expect(taskRef({ ref_number: 151, template_number: 3 })).toBe('#T3-151');
    expect(templateRef({ ref_number: 3 })).toBe('T3');
  });

  it('there is none before the row has synced', () => {
    expect(taskRef({ ref_number: null, template_number: null })).toBeNull();
    expect(templateRef({ ref_number: null })).toBeNull();
  });
});
