import { describe, expect, it, vi } from 'vitest';
import { moveTabFocus, nextTabIndex } from './tab-keys';

describe('nextTabIndex', () => {
  it('steps right and wraps from the last tab to the first', () => {
    expect(nextTabIndex('ArrowRight', 0, 3)).toBe(1);
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0);
  });

  it('steps left and wraps from the first tab to the last', () => {
    expect(nextTabIndex('ArrowLeft', 2, 3)).toBe(1);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2);
  });

  it('jumps to the first tab with Home and the last with End', () => {
    expect(nextTabIndex('Home', 2, 5)).toBe(0);
    expect(nextTabIndex('End', 1, 5)).toBe(4);
  });

  it('stays on the only tab of a one-tab list', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      expect(nextTabIndex(key, 0, 1)).toBe(0);
    }
  });

  it('returns null for other keys, including Enter, Space and the vertical arrows', () => {
    for (const key of ['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown', 'a']) {
      expect(nextTabIndex(key, 1, 3)).toBeNull();
    }
  });

  it('returns null for an empty list', () => {
    expect(nextTabIndex('ArrowRight', 0, 0)).toBeNull();
  });
});

function tabList(count: number) {
  const tabs = Array.from({ length: count }, () => ({ focus: vi.fn() }));
  const list = { querySelectorAll: vi.fn(() => tabs) };
  return { tabs, list };
}

function keyDown(key: string, target: unknown, currentTarget: unknown, modifiers = {}) {
  return {
    key,
    target,
    currentTarget,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...modifiers,
    preventDefault: vi.fn(),
  };
}

const press = (event: ReturnType<typeof keyDown>) => moveTabFocus(event as never);

describe('moveTabFocus', () => {
  it('focuses the next tab, asks the list for its tabs, and stops the key’s default action', () => {
    const { tabs, list } = tabList(3);
    const event = keyDown('ArrowRight', tabs[0], list);
    press(event);
    expect(list.querySelectorAll).toHaveBeenCalledWith('[role="tab"]');
    expect(tabs[1]!.focus).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('wraps, and handles Home and End', () => {
    const { tabs, list } = tabList(3);
    press(keyDown('ArrowLeft', tabs[0], list));
    expect(tabs[2]!.focus).toHaveBeenCalledOnce();
    press(keyDown('Home', tabs[2], list));
    expect(tabs[0]!.focus).toHaveBeenCalledOnce();
    press(keyDown('End', tabs[0], list));
    expect(tabs[2]!.focus).toHaveBeenCalledTimes(2);
  });

  it('leaves Enter and Space to the focused tab, so they select it as a click', () => {
    const { tabs, list } = tabList(3);
    for (const key of ['Enter', ' ']) {
      const event = keyDown(key, tabs[1], list);
      press(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    for (const tab of tabs) expect(tab.focus).not.toHaveBeenCalled();
  });

  it('ignores keys pressed with Alt, Ctrl or Meta, such as Alt+Left for Back', () => {
    const { tabs, list } = tabList(3);
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
      const event = keyDown('ArrowLeft', tabs[1], list, { [modifier]: true });
      press(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    for (const tab of tabs) expect(tab.focus).not.toHaveBeenCalled();
  });

  it('ignores keys from anything in the list that is not one of its tabs', () => {
    const { tabs, list } = tabList(3);
    const event = keyDown('ArrowRight', { focus: vi.fn() }, list);
    press(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    for (const tab of tabs) expect(tab.focus).not.toHaveBeenCalled();
  });
});
