import { describe, expect, it } from 'vitest';
import { FOCUSABLE, initialFocusTarget, trapTab } from './focus-trap';

function panelWith(matches: Record<string, object>) {
  return { querySelector: (selector: string) => matches[selector] ?? null };
}

describe('initialFocusTarget', () => {
  const autofocus = { name: 'Back' };
  const firstFocusable = { name: 'close' };

  it('prefers the [data-autofocus] element over the first focusable one', () => {
    const panel = panelWith({ '[data-autofocus]': autofocus, [FOCUSABLE]: firstFocusable });
    expect(initialFocusTarget(panel)).toBe(autofocus);
  });

  it('falls back to the first focusable element', () => {
    expect(initialFocusTarget(panelWith({ [FOCUSABLE]: firstFocusable }))).toBe(firstFocusable);
  });

  it('returns null when there is nothing to focus', () => {
    expect(initialFocusTarget(panelWith({}))).toBeNull();
  });
});

describe('FOCUSABLE', () => {
  it('leaves out elements with tabindex="-1" in every part of the selector', () => {
    const parts = FOCUSABLE.split(',').map((part) => part.trim());
    expect(parts).toHaveLength(6);
    for (const part of parts) expect(part).toMatch(/:not\(\[tabindex="-1"\]\)$/);
  });

  it('still covers links, enabled form controls and other tabindex elements', () => {
    expect(FOCUSABLE.split(',').map((part) => part.trim().split(':')[0])).toEqual([
      'a[href]',
      'button',
      'input',
      'select',
      'textarea',
      '[tabindex]',
    ]);
    for (const control of ['button', 'input', 'select', 'textarea']) {
      expect(FOCUSABLE).toContain(`${control}:not([disabled])`);
    }
  });
});

const first = { name: 'close' };
const middle = { name: 'tab' };
const last = { name: 'source link' };
const items = [first, middle, last];

const tab = (active: unknown, activeInside = true) =>
  trapTab(items, { active, activeInside, backwards: false });
const shiftTab = (active: unknown, activeInside = true) =>
  trapTab(items, { active, activeInside, backwards: true });

describe('trapTab', () => {
  it('Tab on the last element wraps to the first', () => {
    expect(tab(last)).toBe(first);
  });

  it('Shift+Tab on the first element wraps to the last', () => {
    expect(shiftTab(first)).toBe(last);
  });

  it('leaves every other move inside the dialog to the browser', () => {
    expect(tab(first)).toBeNull();
    expect(tab(middle)).toBeNull();
    expect(shiftTab(middle)).toBeNull();
    expect(shiftTab(last)).toBeNull();
  });

  it('leaves focus on an element that is inside but not in the list to the browser', () => {
    const heading = { name: 'heading with tabindex -1' };
    expect(tab(heading)).toBeNull();
    expect(shiftTab(heading)).toBeNull();
  });

  it('brings focus that has left the dialog back: Tab to the first, Shift+Tab to the last', () => {
    const body = { name: 'body' };
    expect(tab(body, false)).toBe(first);
    expect(shiftTab(body, false)).toBe(last);
    expect(tab(null, false)).toBe(first);
    expect(shiftTab(null, false)).toBe(last);
  });

  it('keeps focus on the only element both ways', () => {
    const only = { name: 'only' };
    expect(trapTab([only], { active: only, activeInside: true, backwards: false })).toBe(only);
    expect(trapTab([only], { active: only, activeInside: true, backwards: true })).toBe(only);
    expect(trapTab([only], { active: null, activeInside: false, backwards: false })).toBe(only);
  });

  it('does nothing in a dialog with no focusable elements', () => {
    expect(trapTab([], { active: null, activeInside: true, backwards: false })).toBeNull();
    expect(trapTab([], { active: null, activeInside: false, backwards: true })).toBeNull();
  });
});
