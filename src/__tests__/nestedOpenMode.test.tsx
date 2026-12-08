import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { BottomSheetContext } from '../BottomSheet.context';
import { BottomSheetManagerProvider } from '../BottomSheetManager.provider';
import type { OpenMode, ResolveNestedOpen } from '../index';
import { getSheetRef, setSheetRef } from '../refsMap';
import { useBottomSheetManager } from '../useBottomSheetManager';
import { useBottomSheetControl } from '../useBottomSheetControl';
import { openAndSettle, setupSheetTest, statusOf, store } from './testUtils';

setupSheetTest();

const Sheet = () => null;
const portalId = 'portal-mode-sheet-a';

function renderOpener(
  sourceId?: string,
  resolve: ResolveNestedOpen = () => ({ mode: 'switch' })
) {
  const resolver = jest.fn(resolve);
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <BottomSheetManagerProvider id="g1" resolveNestedOpen={resolver}>
        <BottomSheetContext.Provider
          value={sourceId ? { id: sourceId } : undefined}
        >
          {children}
        </BottomSheetContext.Provider>
      </BottomSheetManagerProvider>
    );
  }
  const hook = renderHook(
    () => ({
      inline: useBottomSheetManager().open,
      portal: useBottomSheetControl(portalId).open,
    }),
    { wrapper: Wrapper }
  );
  return { ...hook, resolver };
}

it.each([
  ['push', 'open'],
  ['switch', 'hidden'],
  ['replace', 'closing'],
] as const)(
  'keeps explicit %s when resolving the missing detent',
  (mode: OpenMode, status) => {
    openAndSettle('parent');
    const { result, resolver } = renderOpener('parent', () => ({
      mode: 'switch',
      initialDetent: '50%',
    }));
    act(() => expect(result.current.portal({ mode })).toBe(true));
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(statusOf('parent')).toBe(status);
    expect(store().sheetsById[portalId]?.initialDetent).toBe('50%');
  }
);

it('passes the current top to a callback captured lower in the stack', () => {
  openAndSettle('origin');
  const { result, resolver, rerender } = renderOpener('origin');
  const { inline, portal } = result.current;
  act(() => openAndSettle('menu'));
  setSheetRef('menu', {
    current: {
      expand: jest.fn(),
      close: jest.fn(),
      getVisibleDetent: () => '75%',
    },
  });
  rerender({});
  expect(result.current.inline).toBe(inline);
  expect(result.current.portal).toBe(portal);
  act(() => expect(inline(<Sheet />, { id: 'target' })).toBe('target'));
  expect(resolver).toHaveBeenCalledWith({
    parentId: 'menu',
    parentDetent: '75%',
    target: expect.objectContaining({
      kind: 'inline',
      id: 'target',
      groupId: 'g1',
    }),
  });
  expect(statusOf('menu')).toBe('hidden');
  expect(statusOf('origin')).toBe('open');
});

it.each([false, true])(
  'resolves a portal target (persistent %s)',
  (persistent) => {
    openAndSettle('parent');
    if (persistent) store().mount({ id: portalId, groupId: 'g1' });
    const { result, resolver } = renderOpener('parent');
    act(() => expect(result.current.portal()).toBe(true));
    expect(resolver).toHaveBeenCalledWith({
      parentId: 'parent',
      target: expect.objectContaining({ kind: 'portal', id: portalId }),
    });
    expect(statusOf('parent')).toBe('hidden');
    act(() => store().markOpen(portalId));
    act(() => expect(result.current.portal()).toBe(false));
    expect(resolver).toHaveBeenCalledTimes(1);
  }
);

it.each([undefined, 'missing', 'inactive', 'foreign'])(
  'skips policy for source %s',
  (source) => {
    openAndSettle('top');
    openAndSettle('foreign', 'g2');
    store().mount({ id: 'inactive', groupId: 'g1' });
    const { result, resolver } = renderOpener(source);
    const initialIndex = jest.fn(() => 2);
    act(() => expect(result.current.portal({ initialIndex })).toBe(true));
    expect(initialIndex).toHaveBeenCalledWith({});
    expect(store().sheetsById[portalId]?.initialIndex).toBe(2);
    expect(resolver).not.toHaveBeenCalled();
    expect(statusOf('top')).toBe('open');
  }
);

it('skips the manager policy for a different destination group', () => {
  openAndSettle('parent');
  openAndSettle('other', 'g2');
  const { result, resolver } = renderOpener('parent');
  act(() =>
    expect(
      result.current.inline(<Sheet />, { id: 'target', groupId: 'g2' })
    ).toBe('target')
  );
  expect(resolver).not.toHaveBeenCalled();
  expect(statusOf('other')).toBe('open');
});

it('falls back to push when the resolver returns undefined', () => {
  openAndSettle('parent');
  const { result, resolver } = renderOpener('parent', () => undefined);
  act(() => expect(result.current.portal()).toBe(true));
  expect(resolver).toHaveBeenCalledTimes(1);
  expect(statusOf('parent')).toBe('open');
});

it('opens while the top is closing without changing its closing status', () => {
  openAndSettle('origin');
  openAndSettle('top');
  const { result, resolver } = renderOpener('origin');
  act(() => {
    store().startClosing('top');
    expect(result.current.portal()).toBe(true);
  });
  expect(resolver).not.toHaveBeenCalled();
  expect(statusOf('top')).toBe('closing');
});

it('preserves an explicit initial detent while resolving mode', () => {
  openAndSettle('parent');
  const { result } = renderOpener('parent', () => ({
    mode: 'replace',
    initialDetent: '50%',
  }));
  act(() =>
    expect(
      result.current.inline(<Sheet />, { id: 'editor', initialDetent: '100%' })
    ).toBe('editor')
  );
  expect(statusOf('parent')).toBe('closing');
  expect(store().sheetsById.editor?.initialDetent).toBe('100%');
});

it('skips resolution when both open options are explicit', () => {
  openAndSettle('parent');
  const { result, resolver } = renderOpener('parent');
  act(() =>
    expect(result.current.portal({ mode: 'push', initialDetent: 320 })).toBe(
      true
    )
  );
  expect(resolver).not.toHaveBeenCalled();
});

it('allows a fixed-height target to push without a position', () => {
  openAndSettle('parent');
  const { result } = renderOpener('parent', () => ({ mode: 'push' }));
  act(() => expect(result.current.portal()).toBe(true));
  expect(statusOf('parent')).toBe('open');
  expect(store().sheetsById[portalId]?.initialDetent).toBeUndefined();
});

it('resolves inline position once from the current top, including an explicit undefined result', () => {
  openAndSettle('origin');
  const { result } = renderOpener('origin', () => ({
    mode: 'switch',
    initialDetent: '50%',
  }));
  act(() => openAndSettle('menu'));
  const sample = jest.fn(() => ({ index: 2, detent: '100%' as const }));
  setSheetRef('menu', {
    current: {
      expand: jest.fn(),
      close: jest.fn(),
      getVisiblePosition: sample,
    },
  });
  const initialDetent = jest.fn(() => undefined);
  const open = () =>
    result.current.inline(<Sheet />, { id: 'editor', initialDetent });
  act(() => expect(open()).toBe('editor'));
  expect(initialDetent).toHaveBeenCalledWith({
    parentId: 'menu',
    parentIndex: 2,
    parentDetent: '100%',
  });
  expect(store().sheetsById.editor?.initialDetent).toBeUndefined();
  expect(statusOf('menu')).toBe('hidden');
  act(() => expect(open()).toBeNull());
  expect(initialDetent).toHaveBeenCalledTimes(1);
  expect(sample).toHaveBeenCalledTimes(1);
});

it('reclaims the inline ref if a position callback throws before the store write', () => {
  const { result } = renderOpener();
  expect(() =>
    result.current.inline(<Sheet />, {
      id: 'editor',
      initialIndex: () => {
        throw new Error('position failed');
      },
    })
  ).toThrow('position failed');
  expect(getSheetRef('editor')).toBeUndefined();
  expect(store().sheetsById.editor).toBeUndefined();
});

it('keeps the explicit mode and lets the provider inherit an index from the current top', () => {
  openAndSettle('origin');
  openAndSettle('menu');
  setSheetRef('menu', {
    current: {
      expand: jest.fn(),
      close: jest.fn(),
      getVisiblePosition: () => ({ index: 3 }),
    },
  });
  const { result } = renderOpener('origin', ({ parentIndex }) => ({
    mode: 'replace',
    initialIndex: parentIndex,
  }));
  act(() => expect(result.current.portal({ mode: 'push' })).toBe(true));
  expect(statusOf('menu')).toBe('open');
  expect(store().sheetsById[portalId]?.initialIndex).toBe(3);
});

it('lets a per-call detent override a provider index independently of the mode', () => {
  openAndSettle('parent');
  const { result } = renderOpener('parent', () => ({
    mode: 'switch',
    initialIndex: 2,
  }));
  act(() => expect(result.current.portal({ initialDetent: '75%' })).toBe(true));
  expect(statusOf('parent')).toBe('hidden');
  expect(store().sheetsById[portalId]).toMatchObject({
    initialIndex: undefined,
    initialDetent: '75%',
  });
});
