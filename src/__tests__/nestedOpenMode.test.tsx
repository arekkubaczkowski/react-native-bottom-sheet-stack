import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { BottomSheetContext } from '../BottomSheet.context';
import { BottomSheetManagerProvider } from '../BottomSheetManager.provider';
import type { OpenMode, ResolveNestedOpenMode } from '../index';
import { useBottomSheetManager } from '../useBottomSheetManager';
import { useBottomSheetControl } from '../useBottomSheetControl';
import { openAndSettle, setupSheetTest, statusOf, store } from './testUtils';

setupSheetTest();

const Sheet = () => null;
const portalId = 'portal-mode-sheet-a';

function renderOpener(
  sourceId?: string,
  resolve: ResolveNestedOpenMode = () => 'switch'
) {
  const resolver = jest.fn(resolve);
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <BottomSheetManagerProvider id="g1" resolveNestedOpenMode={resolver}>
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
  'uses explicit %s without calling the resolver',
  (mode: OpenMode, status) => {
    openAndSettle('parent');
    const { result, resolver } = renderOpener('parent');
    act(() => expect(result.current.portal({ mode })).toBe(true));
    expect(resolver).not.toHaveBeenCalled();
    expect(statusOf('parent')).toBe(status);
  }
);

it('passes the current top to a callback captured lower in the stack', () => {
  openAndSettle('origin');
  const { result, resolver, rerender } = renderOpener('origin');
  const { inline, portal } = result.current;
  act(() => openAndSettle('menu'));
  rerender({});
  expect(result.current.inline).toBe(inline);
  expect(result.current.portal).toBe(portal);
  act(() => expect(inline(<Sheet />, { id: 'target' })).toBe('target'));
  expect(resolver).toHaveBeenCalledWith({
    parentId: 'menu',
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
    act(() => expect(result.current.portal()).toBe(true));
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
