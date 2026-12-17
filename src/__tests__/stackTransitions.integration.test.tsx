import { Profiler, type PropsWithChildren, useLayoutEffect } from 'react';
import { Text } from 'react-native';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react-native';
import { useEvent } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import {
  BottomSheetHost,
  BottomSheetManagerProvider,
  BottomSheetPersistent,
  BottomSheetPortal,
  useBottomSheetControl,
  getSheetStatus,
  setOnBeforeClose,
  removeOnBeforeClose,
  useBottomSheetContext,
  useBottomSheetManager,
} from '../index';
import { SwmansionSheetAdapter } from '../adapters/swmansion';
import { mockAnimationFrames, setupSheetTest } from './testUtils';

interface NativeProps extends PropsWithChildren {
  index: number;
  onSettle(index: number): void;
  onIndexChange(index: number): void;
  onPositionChange(event: { index: number; position: number }): void;
}

// Observe what React actually commits to the native view. The manager, host,
// adapters and sheet lifecycle run together, just as they do in a consuming app.
const native = new Map<string, NativeProps>();
function MockBottomSheet(props: NativeProps) {
  const { id } = useBottomSheetContext();
  useLayoutEffect(() => {
    native.set(id, props);
    return () => {
      native.delete(id);
    };
  });
  return props.children;
}

jest.mock('react-native-worklets', () => ({ scheduleOnRN: jest.fn() }));
jest.mock('@swmansion/react-native-bottom-sheet', () => ({
  BottomSheet: (props: NativeProps) => <MockBottomSheet {...props} />,
}));

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, bottom: 34, right: 0 },
};

const commits: Record<string, number>[] = [];
function recordPositions() {
  commits.push(
    Object.fromEntries(Array.from(native, ([id, props]) => [id, props.index]))
  );
}

// Only the two endpoints may be committed. A frame with both sheets closed
// would be just as visible a regression as a frame with both open.
function expectTogether(
  before: Record<string, number>,
  after: Record<string, number>
) {
  expect(commits.at(-1)).toEqual(after);
  for (const pair of commits) expect([before, after]).toContainEqual(pair);
}

function App({
  children,
  group = 'live',
}: PropsWithChildren<{ group?: string }>) {
  return (
    <SafeAreaProvider initialMetrics={metrics}>
      <BottomSheetManagerProvider id={group}>
        {children}
        <Profiler id="stack" onRender={recordPositions}>
          <BottomSheetHost />
        </Profiler>
      </BottomSheetManagerProvider>
    </SafeAreaProvider>
  );
}

const sheet = (expandedIndex?: number) => (
  <SwmansionSheetAdapter
    detents={[0, '50%', '100%']}
    defaultIndex={1}
    expandedIndex={expandedIndex}
  >
    <Text>Content</Text>
  </SwmansionSheetAdapter>
);

function settle(id: string, index: number) {
  const view = native.get(id)!;
  expect(view.index).toBe(index);
  act(() => {
    view.onPositionChange({ index, position: 0 });
    view.onSettle(index);
  });
}

function drag(id: string, index: number) {
  act(() => native.get(id)!.onIndexChange(index));
  settle(id, index);
}

let nextFrame: () => void;

setupSheetTest();
beforeEach(() => {
  native.clear();
  commits.length = 0;
  nextFrame = mockAnimationFrames();
  (useEvent as jest.Mock).mockImplementation((handler) => handler);
});

const portalId = 'portal-mode-sheet-a';

function mountStack(wrapper: React.ComponentType<PropsWithChildren> = App) {
  const { result } = renderHook(
    () => ({
      manager: useBottomSheetManager(),
      portal: useBottomSheetControl(portalId),
    }),
    { wrapper }
  );
  const { manager, portal } = result.current;
  function open(id: string, options: Parameters<typeof manager.open>[1] = {}) {
    act(() => {
      expect(manager.open(sheet(), { id, ...options })).toBe(id);
    });
  }
  async function close(id: string) {
    await act(async () => {
      expect(await manager.close(id)).toEqual({ closed: true });
    });
    nextFrame();
  }
  return { manager, portal, open, close };
}

it('replaces a half-height sheet with a full-height sheet in one update and never restores it', async () => {
  const { open, close } = mountStack();
  open('settings');
  settle('settings', 1);
  commits.length = 0;
  open('products', { mode: 'replace', initialIndex: 2 });
  expectTogether({ settings: 1, products: 0 }, { settings: 0, products: 2 });
  settle('products', 2);
  settle('settings', 0);
  expect(native.has('settings')).toBe(false);
  await close('products');
  settle('products', 0);
  expect(getSheetStatus('settings')).toBeUndefined();
  expect(native.size).toBe(0);
});

it.each([
  { name: 'component default', options: {}, expected: 1 },
  { name: 'per-open index', options: { initialIndex: 2 }, expected: 2 },
  { name: 'per-open detent', options: { initialDetent: '100%' }, expected: 2 },
  { name: 'unsupported index', options: { initialIndex: 9 }, expected: 1 },
  {
    name: 'controlled index',
    options: { initialIndex: 2 },
    controlled: 1,
    expected: 1,
  },
] as const)(
  'chooses the first open height without an intermediate stop ($name)',
  ({ options, expected, ...row }) => {
    const { manager } = mountStack();
    const controlled = 'controlled' in row ? row.controlled : undefined;
    act(() => {
      manager.open(sheet(controlled), { id: 'settings', ...options });
    });
    nextFrame();
    const targets = commits.map(({ settings }) => settings).filter(Boolean);
    expect([...new Set(targets)]).toEqual([expected]);
    settle('settings', expected);
    expect(getSheetStatus('settings')).toBe('open');
  }
);

it('keeps the previous sheet at its dragged height throughout a push and back', async () => {
  const { open, close } = mountStack();
  open('settings');
  settle('settings', 1);
  drag('settings', 2);
  commits.length = 0;
  open('products', { mode: 'push' });
  settle('products', 1);
  await close('products');
  settle('products', 0);
  expect([...new Set(commits.map(({ settings }) => settings))]).toEqual([2]);
  expect(getSheetStatus('settings')).toBe('open');
});

it('switches back to the dragged position even after the child moves independently', async () => {
  const { open, close } = mountStack();
  open('settings');
  settle('settings', 1);
  drag('settings', 2);
  commits.length = 0;
  open('products', { mode: 'switch' });
  expectTogether({ settings: 2, products: 0 }, { settings: 0, products: 1 });
  settle('settings', 0);
  settle('products', 1);
  expect(getSheetStatus('settings')).toBe('hidden');
  drag('products', 2);
  commits.length = 0;
  await close('products');
  expectTogether({ settings: 0, products: 2 }, { settings: 2, products: 0 });
  settle('products', 0);
  settle('settings', 2);
  expect(getSheetStatus('settings')).toBe('open');
});

function WithPersistent({ children }: PropsWithChildren) {
  return (
    <App>
      <BottomSheetPersistent id={portalId}>{sheet()}</BottomSheetPersistent>
      {children}
    </App>
  );
}

it('keeps a persistent sheet closed until requested and resets a one-off height on reopen', async () => {
  const { portal, close } = mountStack(WithPersistent);
  nextFrame();
  settle(portalId, 0);
  expect(getSheetStatus(portalId)).toBe('hidden');
  act(() => {
    expect(portal.open({ initialIndex: 2 })).toBe(true);
  });
  nextFrame();
  settle(portalId, 2);
  await close(portalId);
  settle(portalId, 0);
  expect(getSheetStatus(portalId)).toBe('hidden');
  expect(native.get(portalId)?.index).toBe(0);
  act(() => {
    expect(portal.open()).toBe(true);
  });
  nextFrame();
  settle(portalId, 1);
  expect(getSheetStatus(portalId)).toBe('open');
});

it.each(['switch', 'replace'] as const)(
  'waits for the portal view before moving the outgoing sheet on %s',
  (mode) => {
    const { portal, open } = mountStack();
    open('settings');
    settle('settings', 1);
    act(() => {
      expect(portal.open({ mode, initialDetent: '100%' })).toBe(true);
    });
    nextFrame();
    nextFrame();
    expect(native.get('settings')?.index).toBe(1);
    // Mount the public portal late, as if its content took extra frames to arrive.
    render(
      <SafeAreaProvider initialMetrics={metrics}>
        <BottomSheetManagerProvider id="live">
          <BottomSheetPortal id={portalId}>{sheet()}</BottomSheetPortal>
        </BottomSheetManagerProvider>
      </SafeAreaProvider>
    );
    expect(native.get(portalId)?.index).toBe(0);
    nextFrame();
    settle('settings', 0);
    settle(portalId, 2);
    expect(getSheetStatus('settings')).toBe(
      mode === 'switch' ? 'hidden' : undefined
    );
    expect(getSheetStatus(portalId)).toBe('open');
  }
);

it('recovers the parent and accepts a new open if a switch portal never appears', () => {
  const { portal, open } = mountStack();
  open('settings', { initialIndex: 2 });
  settle('settings', 2);
  commits.length = 0;
  act(() => {
    expect(portal.open({ mode: 'switch' })).toBe(true);
  });
  for (let frame = 0; frame < 12; frame++) nextFrame();
  expect(getSheetStatus(portalId)).toBeUndefined();
  expect(getSheetStatus('settings')).toBe('open');
  expect([...new Set(commits.map(({ settings }) => settings))]).toEqual([2]);
  open('products');
  settle('products', 1);
});

it('returns through push and replace to the original switched sheet, skipping the replaced one', async () => {
  const { open, close } = mountStack();
  open('settings', { initialDetent: '100%' });
  settle('settings', 2);
  open('products', { mode: 'switch' });
  nextFrame();
  settle('settings', 0);
  settle('products', 1);
  open('details', { mode: 'replace', initialIndex: 2 });
  nextFrame();
  settle('products', 0);
  settle('details', 2);
  expect(getSheetStatus('products')).toBeUndefined();
  open('preview', { mode: 'push' });
  settle('preview', 1);
  await close('preview');
  settle('preview', 0);
  expect(native.get('details')?.index).toBe(2);
  expect(native.get('settings')?.index).toBe(0);
  await close('details');
  settle('settings', 2);
  settle('details', 0);
  expect([...native.keys()]).toEqual(['settings']);
  expect(getSheetStatus('settings')).toBe('open');
});

it('can reverse an unfinished switch and immediately reuse the child id at a different height', async () => {
  const { manager, open, close } = mountStack();
  open('settings');
  settle('settings', 1);
  open('products', { mode: 'switch', initialIndex: 2 });
  expect(native.get('products')?.index).toBe(2);
  act(() => {
    expect(manager.open(sheet(), { id: 'products' })).toBeNull();
  });
  await close('products');
  // Delayed notifications for the first animation arrive after the reversal.
  act(() => {
    native.get('settings')!.onSettle(0);
    native.get('products')!.onSettle(2);
  });
  expect(getSheetStatus('settings')).toBe('opening');
  expect(getSheetStatus('products')).toBe('closing');
  settle('products', 0);
  settle('settings', 1);
  open('products', { mode: 'switch' });
  nextFrame();
  settle('settings', 0);
  settle('products', 1);
  expect(getSheetStatus('products')).toBe('open');
});

it('keeps the parent hidden until the child accepts a request to close', async () => {
  const { open, close, manager } = mountStack();
  open('settings');
  settle('settings', 1);
  open('products', { mode: 'switch' });
  nextFrame();
  settle('settings', 0);
  settle('products', 1);
  setOnBeforeClose('products', () => false);
  await expect(manager.close('products')).resolves.toEqual({
    closed: false,
    reason: 'blocked',
  });
  nextFrame();
  expect(native.get('settings')?.index).toBe(0);
  expect(native.get('products')?.index).toBe(1);
  removeOnBeforeClose('products');
  await close('products');
  settle('products', 0);
  settle('settings', 1);
  expect(getSheetStatus('settings')).toBe('open');
});

function ProductsButton() {
  const { open } = useBottomSheetManager();
  return (
    <Text
      onPress={() =>
        open(sheet(), {
          id: 'products',
          mode: 'switch',
          initialIndex: ({ parentIndex }) => parentIndex,
        })
      }
    >
      Live Products
    </Text>
  );
}

it('inherits the current height on each nested open and returns after both a close and a swipe', async () => {
  const { manager, close } = mountStack();
  act(() => {
    manager.open(
      <SwmansionSheetAdapter detents={[0, '50%', '100%']} defaultIndex={1}>
        <ProductsButton />
      </SwmansionSheetAdapter>,
      { id: 'settings' }
    );
  });
  settle('settings', 1);
  fireEvent.press(screen.getByText('Live Products'));
  nextFrame();
  settle('settings', 0);
  settle('products', 1);
  await close('products');
  settle('products', 0);
  settle('settings', 1);

  // The next open should inherit the new height, even with the same id.
  drag('settings', 2);
  fireEvent.press(screen.getByText('Live Products'));
  settle('products', 2);
  settle('settings', 0);
  act(() => native.get('products')!.onIndexChange(0));
  nextFrame();
  settle('products', 0);
  settle('settings', 2);
  expect(getSheetStatus('products')).toBeUndefined();
  expect(getSheetStatus('settings')).toBe('open');
});

function SecondGroup({ children }: PropsWithChildren) {
  return <App group="chat">{children}</App>;
}

it('leaves a second group responsive while the first one waits for a portal', async () => {
  const live = mountStack();
  const chat = mountStack(SecondGroup);
  live.open('settings');
  settle('settings', 1);
  act(() => {
    live.portal.open({ mode: 'switch' });
  });
  nextFrame();
  chat.open('messages', { initialIndex: 2 });
  settle('messages', 2);
  await chat.close('messages');
  settle('messages', 0);
  expect(getSheetStatus('messages')).toBeUndefined();
  expect(getSheetStatus(portalId)).toBe('opening');
  expect(native.get('settings')?.index).toBe(1);
});
