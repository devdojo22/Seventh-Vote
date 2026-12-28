export const FOCUSABLE =
  'a[href]:not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

interface QueryRoot<T> {
  querySelector(selector: string): T | null;
}

export function initialFocusTarget<T>(panel: QueryRoot<T>): T | null {
  return panel.querySelector('[data-autofocus]') ?? panel.querySelector(FOCUSABLE);
}

interface TabPress {
  active: unknown;
  activeInside: boolean;
  backwards: boolean;
}

export function trapTab<T>(
  items: readonly T[],
  { active, activeInside, backwards }: TabPress,
): T | null {
  const first = items[0];
  const last = items.at(-1);
  if (first === undefined || last === undefined) return null;
  if (!activeInside) return backwards ? last : first;
  if (backwards) return active === first ? last : null;
  return active === last ? first : null;
}
