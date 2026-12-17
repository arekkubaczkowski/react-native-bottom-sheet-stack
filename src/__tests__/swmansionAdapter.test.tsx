import {
  Profiler,
  type ComponentProps,
  type PropsWithChildren,
  type ReactElement,
} from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, render, renderHook } from '@testing-library/react-native';
import {
  useAnimatedStyle,
  useEvent,
  useHandler,
} from 'react-native-reanimated';
import * as reanimated from 'react-native-reanimated';

import { BottomSheetHost } from '../BottomSheetHost';
import { BottomSheetContext } from '../BottomSheet.context';
import { BottomSheetManagerProvider } from '../BottomSheetManager.provider';
import { BottomSheetRefContext } from '../BottomSheetRef.context';
import * as swmansionSubpath from '../adapters/swmansion';
import { SwmansionSheetAdapter } from '../adapters/swmansion';
import type { SheetAdapterRef } from '../adapter.types';
import { ensureAnimatedIndex, getAnimatedIndex } from '../animatedRegistry';
import { initBottomSheetCoordinator } from '../bottomSheetCoordinator';
import { setOnBeforeClose } from '../onBeforeCloseRegistry';
import { useBottomSheetControl } from '../useBottomSheetControl';
import { setSheetRef } from '../refsMap';
import { portal, setupSheetTest, stackOf, statusOf, store } from './testUtils';

type NativeProps = Record<string, any>;

const mockNativeProps: NativeProps[] = [];

// The native sheet is replaced by a recorder: these tests are about what the
// adapter tells it and what the adapter does with what it reports back.
jest.mock('@swmansion/react-native-bottom-sheet', () => ({
  BottomSheet: (props: Record<string, any>) => {
    mockNativeProps.push(props);
    return (
      <>
        {props.surface}
        {props.children}
      </>
    );
  },
}));

let mockKeyboardHeight = 0;

// The keyboard peer is not installed at the repo root; its own suite covers
// the inset. Here only what the adapter hands it matters.
jest.mock('../adapters/swmansion/SwmansionKeyboardInset', () => ({
  SwmansionKeyboardInset: () => null,
}));

const INSETS = { top: 47, left: 0, right: 0, bottom: 34 };
const initialMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: INSETS,
};

const native = () => mockNativeProps[mockNativeProps.length - 1]!;

type AdapterProps = Partial<ComponentProps<typeof SwmansionSheetAdapter>>;

const makeAdapterRef = () => ({ current: null as SheetAdapterRef | null });

// Module scope, not inside a test: the compiler outlines components, and an
// outlined component loses whatever it captured from a test body.
const tree = (
  id: string,
  ref: { current: SheetAdapterRef | null },
  props: AdapterProps
): ReactElement => (
  <SafeAreaProvider initialMetrics={initialMetrics}>
    <BottomSheetManagerProvider id="g1">
      <BottomSheetContext.Provider value={{ id }}>
        <BottomSheetRefContext.Provider value={ref}>
          <SwmansionSheetAdapter {...props}>
            {props.children ?? <Text>body</Text>}
          </SwmansionSheetAdapter>
        </BottomSheetRefContext.Provider>
      </BottomSheetContext.Provider>
    </BottomSheetManagerProvider>
  </SafeAreaProvider>
);

/** Simulate the opening drive in standalone adapter tests without a host. */
const renderOpening = (props: AdapterProps = {}, id = 'a') => {
  store().open(portal(id));
  const ref = makeAdapterRef();
  setSheetRef(id, ref);
  const view = render(tree(id, ref, props));
  act(() => ref.current!.expand());
  return {
    ...view,
    ref,
    rerender: (next: AdapterProps) => view.rerender(tree(id, ref, next)),
  };
};

/** A persistent sheet: registered `hidden`, adapter mounted at the closed index. */
const renderPersistent = (props: AdapterProps = {}, id = 'p') => {
  store().mount({ id, groupId: 'g1' });
  const ref = makeAdapterRef();
  setSheetRef(id, ref);
  const view = render(tree(id, ref, props));
  return {
    ...view,
    ref,
    rerender: (next: AdapterProps) => view.rerender(tree(id, ref, next)),
  };
};

const settle = (index: number) => act(() => native().onSettle(index));
const userSnap = async (index: number) => {
  await act(async () => {
    native().onIndexChange(index);
  });
};

// Frames are driven by hand, as in coordinatorSync.test.ts: the coordinator
// retries across `requestAnimationFrame`, and these tests care how many frames
// elapse.
type FrameCallback = (time: number) => void;
let frameQueue: FrameCallback[] = [];

const flushFrames = async (count = 1) => {
  for (let i = 0; i < count; i++) {
    await act(async () => {
      const queued = frameQueue;
      frameQueue = [];
      queued.forEach((cb) => cb(0));
      await Promise.resolve();
    });
  }
};

let unsubscribe: (() => void) | undefined;

setupSheetTest();

beforeEach(() => {
  mockNativeProps.length = 0;
  mockKeyboardHeight = 0;
  frameQueue = [];
  (useEvent as jest.Mock).mockClear();
  jest
    .spyOn(global, 'requestAnimationFrame')
    .mockImplementation((cb: FrameCallback) => {
      frameQueue.push(cb);
      return frameQueue.length;
    });
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = undefined;
});

describe('coordinated transitions', () => {
  it('keeps a portal closed through the mount settle until the parent is ready', async () => {
    store().open(portal('parent'));
    store().markOpen('parent');
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    store().open(portal('child'), 'switch');
    const ref = makeAdapterRef();
    setSheetRef('child', ref);
    render(tree('child', ref, { detents: [0, '50%'] }));
    settle(0);
    await flushFrames(2);
    expect(native().index).toBe(0);
    const parent = { current: { expand: jest.fn(), close: jest.fn() } };
    setSheetRef('parent', parent);
    await flushFrames();
    expect(parent.current.close).toHaveBeenCalledTimes(1);
    expect(native().index).toBe(1);
  });

  it.each([
    ['switch', 'ios'],
    ['switch', 'android'],
    ['push', 'ios'],
    ['push', 'android'],
    ['replace', 'ios'],
    ['replace', 'android'],
  ] as const)(
    'commits the expected inline %s targets on %s',
    async (mode, platform) => {
      jest.replaceProperty(Platform, 'OS', platform);
      const commits: number[][] = [];
      const latest = (duration: number) =>
        mockNativeProps
          .filter((props) => props.settleDuration === duration)
          .at(-1);
      const recordCommit = () => {
        const child = latest(302);
        if (child) commits.push([latest(301)!.index, child.index]);
      };
      render(
        <SafeAreaProvider initialMetrics={initialMetrics}>
          <BottomSheetManagerProvider id="g1">
            <Profiler id="host" onRender={recordCommit}>
              <BottomSheetHost />
            </Profiler>
          </BottomSheetManagerProvider>
        </SafeAreaProvider>
      );
      const mount = (id: string, duration: number) => {
        const ref = makeAdapterRef();
        setSheetRef(id, ref);
        act(() => {
          store().open(
            {
              kind: 'inline',
              id,
              groupId: 'g1',
              initialIndex: 1,
              content: (
                <SwmansionSheetAdapter
                  ref={ref}
                  detents={[0, '50%', '100%']}
                  settleDuration={duration}
                >
                  <Text>{id}</Text>
                </SwmansionSheetAdapter>
              ),
            },
            mode
          );
        });
        return () => latest(duration)!;
      };
      const parent = mount('parent', 301);
      expect(
        mockNativeProps.find((props) => props.settleDuration === 301)?.index
      ).toBe(0);
      expect(parent().index).toBe(1);
      await flushFrames();
      act(() => parent().onSettle(1));

      const child = mount('child', 302);
      expect(commits[0]).toEqual([1, 0]);
      const target = mode === 'push' ? [1, 1] : [0, 1];
      expect(commits.at(-1)).toEqual(target);
      for (const pair of commits) {
        expect([[1, 0], target]).toContainEqual(pair);
      }
      await flushFrames();
      expect(parent().index).toBe(mode === 'push' ? 1 : 0);
      expect(child().index).toBe(1);
      act(() => child().onSettle(1));
      expect(statusOf('child')).toBe('open');
      if (mode !== 'push') act(() => parent().onSettle(0));
      expect(statusOf('parent')).toBe(
        mode === 'replace' ? undefined : mode === 'push' ? 'open' : 'hidden'
      );
      act(() => store().startClosing('child'));
      await flushFrames();
      expect(child().index).toBe(0);
      if (mode !== 'replace') expect(parent().index).toBe(1);
    }
  );
});

describe('lifecycle', () => {
  it('opens on the settle of the open detent and closes on the settle of the closed one', async () => {
    renderOpening({ detents: [0, 'content'] });
    expect(native().index).toBe(1);

    settle(1);
    expect(statusOf('a')).toBe('open');

    await userSnap(0);
    expect(statusOf('a')).toBe('closing');

    settle(0);
    expect(store().sheetsById.a).toBeUndefined();
    expect(stackOf('g1')).toEqual([]);
  });

  it('does not report open for an expand() that lands while the sheet is still rising', () => {
    const { ref } = renderOpening();

    act(() => ref.current!.expand());
    expect(statusOf('a')).toBe('opening');

    settle(1);
    expect(statusOf('a')).toBe('open');
  });

  it('reports closed itself when asked to close a sheet that already rests closed', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderPersistent();
    settle(0);

    act(() => {
      store().open(portal('p'));
      store().startClosing('p');
    });
    await flushFrames(2);

    expect(native().index).toBe(0);
    expect(statusOf('p')).toBe('hidden');
    expect(stackOf('g1')).toEqual([]);
    expect(store().open(portal('p'))).toMatchObject({ opened: true });
  });

  it('waits for the native settle when asked to close a sheet that is still moving', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderPersistent();

    act(() => {
      store().open(portal('p'));
      store().startClosing('p');
    });
    await flushFrames(2);
    expect(statusOf('p')).toBe('closing');

    settle(0);
    expect(statusOf('p')).toBe('hidden');
  });

  it('reports open itself when asked to expand a sheet that already rests open', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderOpening();
    await flushFrames();
    settle(1);
    expect(statusOf('a')).toBe('open');

    setSheetRef('b', { current: { expand: jest.fn(), close: jest.fn() } });
    act(() => {
      store().open(portal('b'), 'switch');
      store().startClosing('b');
    });
    expect(statusOf('a')).toBe('opening');
    await flushFrames(2);

    expect(native().index).toBe(1);
    expect(statusOf('a')).toBe('open');
    // `b`'s stub adapter never reports its own close.
    expect(stackOf('g1')).toEqual(['a', 'b']);
    expect(statusOf('b')).toBe('closing');
  });

  it('still reports open itself after detents shrank under the resting sheet', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const { rerender } = renderOpening({ detents: [0, 300, 600] });
    await flushFrames();
    settle(2);
    // Native clamps to the last detent on its own and settles nothing.
    rerender({ detents: [0, 300] });
    expect(native().index).toBe(1);

    setSheetRef('b', { current: { expand: jest.fn(), close: jest.fn() } });
    act(() => {
      store().open(portal('b'), 'switch');
      store().startClosing('b');
    });
    await flushFrames(2);

    expect(statusOf('a')).toBe('open');
  });

  it.each([
    { start: 1, dragged: 2, detent: '100%', childIndex: 3, byIndex: false },
    { start: 1, dragged: 2, detent: '100%', childIndex: 2, byIndex: true },
    { start: 2, dragged: 1, detent: '50%', childIndex: 2, byIndex: false },
  ])(
    'inherits $detent and restores it after switch',
    async ({ start, dragged, detent, childIndex, byIndex }) => {
      unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
      (useEvent as jest.Mock).mockImplementation((handler) => handler);
      const parent = () =>
        mockNativeProps.filter((props) => props.settleDuration === 301).at(-1)!;
      const child = () =>
        mockNativeProps.filter((props) => props.settleDuration === 302).at(-1)!;
      const childId = 'portal-mode-sheet-a';
      renderPersistent(
        {
          detents: [0, '25%', '50%', '100%'],
          defaultIndex: 1,
          settleDuration: 302,
        },
        childId
      );
      renderOpening({
        detents: [0, '50%', '100%'],
        expandedIndex: start,
        settleDuration: 301,
      });
      await flushFrames();
      act(() => parent().onSettle(start));
      act(() => {
        parent().onIndexChange(dragged);
        parent().onPositionChange({ index: dragged, position: dragged * 300 });
      });
      act(() => parent().onSettle(dragged));
      const { result } = renderHook(() => useBottomSheetControl(childId), {
        wrapper: ({ children }: PropsWithChildren) => (
          <BottomSheetManagerProvider id="g1">
            <BottomSheetContext.Provider value={{ id: 'a' }}>
              {children}
            </BottomSheetContext.Provider>
          </BottomSheetManagerProvider>
        ),
      });
      act(() =>
        expect(
          result.current.open(
            byIndex
              ? {
                  mode: 'switch',
                  initialIndex: ({ parentIndex }) => parentIndex,
                }
              : {
                  mode: 'switch',
                  initialDetent: ({ parentDetent }) => parentDetent,
                }
          )
        ).toBe(true)
      );
      const record = store().sheetsById[childId];
      expect(byIndex ? record?.initialIndex : record?.initialDetent).toBe(
        byIndex ? dragged : detent
      );
      await flushFrames();
      expect(parent().index).toBe(0);
      expect(child().index).toBe(childIndex);
      act(() => {
        parent().onPositionChange({ index: 0, position: 0 });
        parent().onSettle(0);
        child().onSettle(childIndex);
        child().onIndexChange(1);
      });
      expect(child().index).toBe(1);
      act(() => store().startClosing(childId));
      await flushFrames();
      expect(parent().index).toBe(dragged);
      act(() => {
        parent().onSettle(dragged);
        child().onSettle(0);
      });
      expect(statusOf('a')).toBe('open');
      act(() => {
        store().open(portal(childId));
      });
      await flushFrames();
      expect(child().index).toBe(1);
    }
  );

  it.each([
    { newDetents: [0, 200, 400, 800], expected: 3 },
    { newDetents: [0, 200, 400], expected: 1 },
  ])(
    'restores by saved slot then by default when the saved value disappears: $expected',
    ({ newDetents, expected }) => {
      store().open({ ...portal('parent'), initialIndex: 2 });
      const ref = makeAdapterRef();
      setSheetRef('parent', ref);
      const view = render(
        tree('parent', ref, { detents: [0, 250, 500, 1000], defaultIndex: 1 })
      );
      act(() => ref.current!.expand());
      act(() => {
        native().onSettle(2);
        native().onIndexChange(3);
        ensureAnimatedIndex('parent').set(2);
        native().onSettle(3);
        store().open(portal('child'), 'switch');
        ref.current!.close();
      });
      view.rerender(
        tree('parent', ref, { detents: newDetents, defaultIndex: 1 })
      );
      act(() => {
        store().markOpen('child');
        store().startClosing('child');
        ref.current!.expand();
      });
      expect(native().index).toBe(expected);
    }
  );

  it.each([
    { detents: [0, 320], expected: 1 },
    { detents: [0, 320, 640], expected: 2 },
  ])(
    'uses the child configuration for an unsupported detent',
    ({ detents, expected }) => {
      store().open({ ...portal('child'), initialDetent: '50%' });
      const ref = makeAdapterRef();
      render(tree('child', ref, { detents }));
      act(() => ref.current!.expand());
      expect(native().index).toBe(expected);
    }
  );

  it.each([0, -1, 1.5, 4])(
    'falls back to defaultIndex for invalid initialIndex %s',
    (initialIndex) => {
      store().open(portal('child'), undefined, undefined, { initialIndex });
      const ref = makeAdapterRef();
      render(
        tree('child', ref, {
          detents: [0, 100, 200],
          defaultIndex: 1,
          defaultExpandedIndex: 2,
        })
      );
      act(() => ref.current!.expand());
      expect(native().index).toBe(1);
    }
  );

  it('gives an explicit adapter expandedIndex priority over a matching hint', () => {
    store().open({ ...portal('child'), initialDetent: '50%' });
    const ref = makeAdapterRef();
    render(
      tree('child', ref, { detents: [0, '50%', '100%'], expandedIndex: 2 })
    );
    act(() => ref.current!.expand());
    expect(native().index).toBe(2);
  });

  it('restores a sheet the user dragged closed when an interceptor declines the close', async () => {
    renderOpening();
    settle(1);
    // The registry alone, without useOnBeforeClose: detent 0 stays draggable.
    setOnBeforeClose('a', () => false);

    await userSnap(0);
    expect(statusOf('a')).toBe('open');
    expect(native().index).toBe(0);

    settle(0);
    expect(statusOf('a')).toBe('open');
    expect(stackOf('g1')).toEqual(['a']);
    expect(native().index).toBe(1);
  });

  it('ignores a closed settle that is older than the open that followed it', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderPersistent();

    expect(store().open(portal('p'))).toMatchObject({ opened: true });
    settle(0);
    expect(statusOf('p')).toBe('opening');
    expect(stackOf('g1')).toEqual(['p']);

    await flushFrames();
    expect(native().index).toBe(1);
    settle(1);
    expect(statusOf('p')).toBe('open');
  });

  it('finishes a close the user flung back open', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderOpening();
    await flushFrames();
    settle(1);

    act(() => {
      store().startClosing('a');
    });
    await flushFrames();
    expect(native().index).toBe(0);

    await userSnap(1);
    settle(1);
    expect(statusOf('a')).toBe('closing');
    expect(native().index).toBe(0);

    settle(0);
    expect(statusOf('a')).toBeUndefined();
    expect(stackOf('g1')).toEqual([]);
  });

  it('ignores a late hide settle while a return is waiting for its child', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderOpening();
    await flushFrames();
    settle(1);
    const child = makeAdapterRef();
    child.current = { expand: jest.fn(), close: jest.fn() };
    setSheetRef('b', child);
    act(() => {
      store().open(portal('b'), 'switch');
    });
    await flushFrames();
    act(() => {
      store().markOpen('b');
      child.current = null;
      store().startClosing('b');
    });
    settle(0);
    await flushFrames();
    expect(native().index).toBe(0);
    child.current = { expand: jest.fn(), close: jest.fn() };
    await flushFrames();
    expect(child.current.close).toHaveBeenCalledTimes(1);
    expect(native().index).toBe(1);
  });

  it('leaves a sheet parked by switch alone when its closed settle arrives', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderOpening();
    await flushFrames();
    settle(1);

    setSheetRef('b', { current: { expand: jest.fn(), close: jest.fn() } });
    act(() => {
      store().open(portal('b'), 'switch');
    });
    await flushFrames();
    expect(native().index).toBe(0);

    settle(0);
    expect(statusOf('a')).toBe('hidden');
    expect(stackOf('g1')).toEqual(['a', 'b']);
  });
});

describe('bridge rules', () => {
  it('waits for the settle when a persistent sheet is closed while rising, after a full cycle', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderPersistent();
    settle(0);
    act(() => {
      store().open(portal('p'));
    });
    await flushFrames();
    settle(1);
    act(() => {
      store().startClosing('p');
    });
    await flushFrames();
    settle(0);
    expect(statusOf('p')).toBe('hidden');

    act(() => {
      store().open(portal('p'));
    });
    await flushFrames();
    act(() => {
      store().startClosing('p');
    });
    await flushFrames();

    expect(statusOf('p')).toBe('closing');
    settle(0);
    expect(statusOf('p')).toBe('hidden');
  });

  it('answers an expand() and a close() in one batch on a sheet resting closed', () => {
    const { ref } = renderPersistent();
    settle(0);
    store().open(portal('p'));

    act(() => {
      ref.current!.expand();
      store().startClosing('p');
      ref.current!.close();
    });

    expect(native().index).toBe(0);
    expect(statusOf('p')).toBe('hidden');
  });

  it('waits for native when a stale closed settle lands while it heads up, then the sheet is closed', () => {
    const { ref } = renderPersistent();
    store().open(portal('p'));
    act(() => ref.current!.expand());
    // The mount's own settle, reported after the open was already sent.
    settle(0);

    act(() => {
      store().startClosing('p');
      ref.current!.close();
    });
    expect(statusOf('p')).toBe('closing');

    settle(0);
    expect(statusOf('p')).toBe('hidden');
  });

  it('sends a switch-parked sheet the user dragged up back down', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    renderOpening();
    await flushFrames();
    settle(1);
    setSheetRef('b', { current: { expand: jest.fn(), close: jest.fn() } });
    act(() => {
      store().open(portal('b'), 'switch');
    });
    await flushFrames();
    settle(0);

    await userSnap(1);
    settle(1);

    expect(native().index).toBe(0);
    expect(statusOf('a')).toBe('hidden');
  });

  it('puts a sheet still opening back up when an undecided interceptor holds the close', async () => {
    renderOpening();
    setOnBeforeClose('a', () => new Promise<boolean>(() => {}));

    await userSnap(0);
    settle(0);

    expect(statusOf('a')).toBe('opening');
    expect(native().index).toBe(1);
  });

  it('announces every open, not only the first', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const onIndexChange = jest.fn();
    renderPersistent({ onIndexChange });
    settle(0);

    for (let cycle = 0; cycle < 2; cycle++) {
      act(() => {
        store().open(portal('p'));
      });
      await flushFrames();
      settle(1);
      act(() => {
        store().startClosing('p');
      });
      await flushFrames();
      settle(0);
    }

    expect(onIndexChange.mock.calls).toEqual([
      [1, 0],
      [1, 0],
    ]);
  });

  it("calls the consumer's onSettle after the adapter has acted on it", () => {
    const seen: (string | undefined)[] = [];
    const onSettle = jest.fn(() => {
      seen.push(statusOf('a'));
    });
    renderOpening({ onSettle });

    settle(1);

    expect(onSettle).toHaveBeenCalledWith(1);
    expect(seen).toEqual(['open']);
  });

  it('wraps the native view for the position worklet and forces animateIn', () => {
    renderOpening();

    expect(typeof native().wrapNativeView).toBe('function');
    expect(native().animateIn).toBe(true);
  });

  it('clamps a settle that names a detent shrunk away since', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const { rerender } = renderOpening({ detents: [0, 300, 600] });
    await flushFrames();
    rerender({ detents: [0, 300] });
    settle(2);
    expect(statusOf('a')).toBe('open');

    setSheetRef('b', { current: { expand: jest.fn(), close: jest.fn() } });
    act(() => {
      store().open(portal('b'), 'switch');
      store().startClosing('b');
    });
    await flushFrames(2);

    expect(statusOf('a')).toBe('open');
  });
});

describe('settle watchdog', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['requestAnimationFrame', 'nextTick'] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // Fabric mounted the open and the close as one transaction: native never
  // moved, so it settles nothing.
  const swallowedOpenAndClose = () => {
    const view = renderPersistent();
    settle(0);
    store().open(portal('p'));
    act(() => view.ref.current!.expand());
    act(() => {
      store().startClosing('p');
      view.ref.current!.close();
    });
    expect(statusOf('p')).toBe('closing');
    return view;
  };

  it('reports the target once native is seen resting on it', () => {
    swallowedOpenAndClose();

    act(() => jest.advanceTimersByTime(450 + 1000));

    expect(statusOf('p')).toBe('hidden');
    expect(store().open(portal('p'))).toMatchObject({ opened: true });
  });

  it('reports the target anyway once native has rested on another detent through every recheck', () => {
    swallowedOpenAndClose();
    // Resting on detent 1 while the target is 0.
    getAnimatedIndex('p')!.set(0);

    act(() => jest.advanceTimersByTime(450 + 1000 + 3 * 1000));
    expect(statusOf('p')).toBe('closing');

    act(() => jest.advanceTimersByTime(1000));
    expect(statusOf('p')).toBe('hidden');
  });

  it('never finishes a close under a finger holding the sheet between detents', () => {
    swallowedOpenAndClose();
    getAnimatedIndex('p')!.set(-0.4);

    act(() => jest.advanceTimersByTime(60_000));
    expect(statusOf('p')).toBe('closing');

    // Released, and native comes to rest on the target.
    getAnimatedIndex('p')!.set(-1);
    act(() => jest.advanceTimersByTime(1000));
    expect(statusOf('p')).toBe('hidden');
  });

  it('drops a timer whose target a user snap has replaced', async () => {
    const onIndexChange = jest.fn();
    const { ref } = renderOpening({ detents: [0, 300, 600], onIndexChange });
    act(() => ref.current!.expand());
    await userSnap(1);

    act(() => jest.advanceTimersByTime(60_000));

    expect(statusOf('a')).toBe('opening');
    expect(onIndexChange.mock.calls).toEqual([
      [2, 0],
      [1, 2],
    ]);
  });

  it('drops a timer whose drive native has since settled', () => {
    const { ref } = renderPersistent();
    settle(0);
    store().open(portal('p'));
    act(() => ref.current!.expand());
    settle(1);
    expect(statusOf('p')).toBe('open');
    getAnimatedIndex('p')!.set(0);
    // The store has started a close the coordinator has not driven yet; a
    // late report of the open settle would read it as a fling and pull the
    // sheet down on its own.
    act(() => {
      store().startClosing('p');
    });

    act(() => jest.advanceTimersByTime(60_000));

    expect(native().index).toBe(1);
  });

  it('clears its timer on unmount', () => {
    const { unmount } = swallowedOpenAndClose();
    unmount();

    act(() => jest.advanceTimersByTime(60_000));

    expect(statusOf('p')).toBe('closing');
  });

  it('stays out of the way when the settle arrives', () => {
    const { ref } = renderOpening();
    act(() => ref.current!.expand());
    settle(1);
    expect(statusOf('a')).toBe('open');

    act(() => {
      store().startClosing('a');
      ref.current!.close();
    });
    act(() => jest.advanceTimersByTime(300));
    settle(0);
    expect(statusOf('a')).toBeUndefined();

    act(() => jest.advanceTimersByTime(10_000));
    expect(statusOf('a')).toBeUndefined();
  });

  it('follows settleDuration', () => {
    const view = renderPersistent({ settleDuration: 2000 });
    settle(0);
    store().open(portal('p'));
    act(() => view.ref.current!.expand());
    act(() => {
      store().startClosing('p');
      view.ref.current!.close();
    });

    act(() => jest.advanceTimersByTime(2000 + 999));
    expect(statusOf('p')).toBe('closing');
    act(() => jest.advanceTimersByTime(1));
    expect(statusOf('p')).toBe('hidden');
  });
});

describe('controlled index', () => {
  it('follows a user snap between open detents', async () => {
    const onIndexChange = jest.fn();
    renderOpening({ detents: [0, 300, 600], onIndexChange });
    settle(2);

    await userSnap(1);

    expect(native().index).toBe(1);
    expect(onIndexChange).toHaveBeenLastCalledWith(1, 2);
    expect(statusOf('a')).toBe('open');
  });

  it('never hands native an index its detents do not cover', () => {
    const { rerender } = renderOpening({ detents: [0, 300, 600] });
    expect(native().index).toBe(2);

    rerender({ detents: [0, 300] });

    for (const props of mockNativeProps) {
      expect(props.index).toBeLessThan(props.detents.length);
    }
    expect(native().index).toBe(1);
  });

  it.each([
    [0, 1],
    [1.5, 2],
    [NaN, 2],
  ])('clamps expandedIndex %p to %p and warns', (expandedIndex, expected) => {
    renderOpening({ detents: [0, 300, 600], expandedIndex });

    expect(native().index).toBe(expected);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('expandedIndex')
    );
  });

  it('clamps an expandedIndex above the last detent without a warning, since detents may shrink under it', () => {
    renderOpening({ detents: [0, 300, 600], expandedIndex: 5 });

    expect(native().index).toBe(2);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('ignores an open settle that left native before a programmatic close reached it', () => {
    const onIndexChange = jest.fn();
    const { ref } = renderOpening({ onIndexChange });
    act(() => ref.current!.expand());

    act(() => {
      store().startClosing('a');
      ref.current!.close();
    });
    settle(1);

    expect(native().index).toBe(0);
    expect(onIndexChange.mock.calls).toEqual([[1, 0]]);
    settle(0);
    expect(statusOf('a')).toBeUndefined();
  });

  it('moves an open sheet when expandedIndex changes', () => {
    const onIndexChange = jest.fn();
    const { rerender } = renderOpening({
      detents: [0, 300, 600],
      expandedIndex: 1,
      onIndexChange,
    });
    settle(1);
    expect(onIndexChange.mock.calls).toEqual([[1, 0]]);
    onIndexChange.mockClear();

    rerender({ detents: [0, 300, 600], expandedIndex: 2, onIndexChange });

    expect(native().index).toBe(2);
    expect(onIndexChange).not.toHaveBeenCalled();
  });

  it('moves an open sheet to the last detent when expandedIndex is unset', () => {
    const { rerender } = renderOpening({
      detents: [0, 300, 600],
      expandedIndex: 1,
    });
    settle(1);

    rerender({ detents: [0, 300, 600] });

    expect(native().index).toBe(2);
  });

  it('keeps a closed sheet closed when expandedIndex changes', () => {
    const { rerender, ref } = renderPersistent({
      detents: [0, 300, 600],
      expandedIndex: 1,
    });

    rerender({ detents: [0, 300, 600], expandedIndex: 2 });
    expect(native().index).toBe(0);

    act(() => ref.current!.expand());
    expect(native().index).toBe(2);
  });

  it('does not move an open sheet when a detent is added above it', () => {
    const { rerender } = renderOpening({ detents: [0, 300] });
    settle(1);

    rerender({ detents: [0, 300, 600] });

    expect(native().index).toBe(1);
  });

  it('warns once, not on every render, when the first detent cannot close the sheet', () => {
    const { rerender } = renderOpening({ detents: [200, 400] });
    rerender({ detents: [200, 400], cornerRadius: 4 });
    rerender({ detents: [200, 400], cornerRadius: 8 });

    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('closed first detent')
    );
  });

  it('announces a programmatic open once, from the closed index', () => {
    const onIndexChange = jest.fn();
    const { ref } = renderOpening({ detents: [0, 300, 600], onIndexChange });

    act(() => ref.current!.expand());
    act(() => ref.current!.expand());

    expect(onIndexChange).toHaveBeenCalledTimes(1);
    expect(onIndexChange).toHaveBeenCalledWith(2, 0);
  });

  it('stays quiet when a drag is released back onto the same detent', async () => {
    const onIndexChange = jest.fn();
    renderOpening({ detents: [0, 300, 600], onIndexChange });
    settle(2);
    expect(onIndexChange.mock.calls).toEqual([[2, 0]]);
    onIndexChange.mockClear();

    await userSnap(2);

    expect(onIndexChange).not.toHaveBeenCalled();
  });

  it('announces the way back up after an interceptor declines a dragged close', async () => {
    const onIndexChange = jest.fn();
    renderOpening({ onIndexChange });
    settle(1);
    expect(onIndexChange.mock.calls).toEqual([[1, 0]]);
    onIndexChange.mockClear();
    setOnBeforeClose('a', () => false);

    await userSnap(0);
    settle(0);

    expect(onIndexChange.mock.calls).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });

  it('announces the way back down after a closing sheet is flung up', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const onIndexChange = jest.fn();
    renderOpening({ onIndexChange });
    await flushFrames();
    settle(1);
    act(() => {
      store().startClosing('a');
    });
    await flushFrames();

    await userSnap(1);
    settle(1);

    expect(onIndexChange.mock.calls.slice(-2)).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  it('treats a 0% detent as closed', async () => {
    renderOpening({ detents: ['0%', '50%'] });
    settle(1);
    expect(console.warn).not.toHaveBeenCalled();

    await userSnap(0);
    settle(0);

    expect(store().sheetsById.a).toBeUndefined();
  });
});

describe('props handed to the native sheet', () => {
  it('keeps the sheet below the status bar by offsetting the host, not natively', () => {
    renderOpening();

    expect(native().style[1]).toEqual({ top: INSETS.top });
    expect(native().topInset).toBe(0);
  });

  it('honours topInset', () => {
    const { rerender } = renderOpening({ topInset: 12 });
    expect(native().style[1]).toEqual({ top: 12 });
    expect(native().topInset).toBe(0);

    rerender({ topInset: 0 });
    expect(native().style[1]).toEqual({ top: 0 });
  });

  it('clamps a negative topInset to 0 and warns', () => {
    renderOpening({ topInset: -20 });

    expect(native().style[1]).toEqual({ top: 0 });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('topInset')
    );
  });

  it('lets topInset win over a top in style', () => {
    renderOpening({ topInset: 12, style: { top: 99, opacity: 0.5 } });

    expect(StyleSheet.flatten(native().style)).toEqual({
      top: 12,
      opacity: 0.5,
    });
  });

  it('never forwards modal-only props, even from an untyped caller', () => {
    renderOpening({
      modal: true,
      windowOverlay: true,
      onCloseRequest: () => {},
      scrimColor: 'red',
      scrimAccessibilityLabel: 'Close',
    } as AdapterProps);

    for (const key of [
      'modal',
      'windowOverlay',
      'onCloseRequest',
      'scrimColor',
      'scrimAccessibilityLabel',
    ]) {
      expect(native()).not.toHaveProperty(key);
    }
  });

  it('drops what upstream removed instead of aliasing it', () => {
    expect(swmansionSubpath).not.toHaveProperty('programmatic');
    // @ts-expect-error removed in 3.0 — use topInset={0}
    renderOpening({ extendUnderStatusBar: true });
    expect(native().style[1]).toEqual({ top: INSETS.top });
    // @ts-expect-error removed in 3.0 — use scrollCoordination="none"
    renderOpening({ disableScrollableNegotiation: true }, 'b');
    expect(native().scrollCoordination).toBeUndefined();
  });

  it('never lets the native sheet unmount its content at the closed detent', () => {
    renderPersistent({ lazy: true } as AdapterProps);

    expect(native().lazy).toBe(false);
  });

  it('rounds the default surface through surfaceStyle', () => {
    renderOpening();

    expect(native().surfaceStyle).toEqual([
      { borderTopLeftRadius: 20, borderTopRightRadius: 20 },
      undefined,
    ]);
  });

  it('applies cornerRadius to a custom surface and leaves one without it square', () => {
    const surface = <View testID="custom-surface" />;
    const { rerender } = renderOpening({ surface });
    expect(native().surfaceStyle[0]).toBeNull();

    rerender({ surface, cornerRadius: 12 });
    expect(native().surfaceStyle[0]).toEqual({
      borderTopLeftRadius: 12,
      borderTopRightRadius: 12,
    });

    rerender({ cornerRadius: 0 });
    expect(native().surfaceStyle[0]).toBeNull();
  });

  it('steps aside when surfaceStyle sets a radius of its own', () => {
    const surfaceStyle = { borderRadius: 32, boxShadow: '0 -4 16 #0003' };
    renderOpening({ surfaceStyle, cornerRadius: 12 });

    expect(native().surfaceStyle).toEqual([null, surfaceStyle]);
  });

  it('keeps its corners when surfaceStyle only adds a shadow', () => {
    const surfaceStyle = { shadowOpacity: 0.3, shadowRadius: 12 };
    renderOpening({ surfaceStyle });

    expect(native().surfaceStyle).toEqual([
      { borderTopLeftRadius: 20, borderTopRightRadius: 20 },
      surfaceStyle,
    ]);
  });

  it('leaves clipping to the native surface shape', () => {
    const view = renderOpening({ handle: true, fullHeight: true });

    expect(JSON.stringify(view.toJSON())).not.toContain('overflow');
    expect(JSON.stringify(view.toJSON())).not.toContain('borderTopLeftRadius');
  });

  it('does not wrap a detached sheet in a card of its own', () => {
    const view = renderOpening({ detached: true });

    const rendered = JSON.stringify(view.toJSON());
    expect(rendered).not.toContain('marginBottom');
    expect(rendered).not.toContain('overflow');
  });

  it('floats a detached sheet on native insets with every corner rounded', () => {
    renderOpening({ detached: true, detents: [0, 300, 'content'] });

    const gaps = { left: 16, right: 16, bottom: INSETS.bottom };
    expect(native().detents).toEqual([
      0,
      { value: 300, insets: gaps },
      { value: 'content', insets: gaps },
    ]);
    expect(native().surfaceStyle[0]).toEqual({ borderRadius: 20 });
    expect(native().surface).toBeTruthy();
  });

  it('keeps insets a detached detent states for itself', () => {
    const own = { left: 4, right: 4, bottom: 4 };
    renderOpening({
      detached: true,
      horizontalInset: 24,
      bottomInset: 48,
      detents: [0, { value: 300, insets: own }, 600],
    });

    expect(native().detents).toEqual([
      0,
      { value: 300, insets: own },
      { value: 600, insets: { left: 24, right: 24, bottom: 48 } },
    ]);
  });

  it('makes the closed detent programmatic while dismissal is blocked', () => {
    renderOpening({ detents: [{ value: 0 }, 'content'], handle: true });
    expect(native().detents[0]).toEqual({ value: 0 });

    act(() => store().setPreventDismiss('a', true));

    expect(native().detents).toEqual([
      { value: 0, programmatic: true },
      'content',
    ]);
  });

  it('expands to the full height the sheet has, unless detents say otherwise', () => {
    const { rerender } = renderOpening({ fullHeight: true });
    expect(native().detents).toEqual([0, 1_000_000]);

    rerender({ fullHeight: true, detents: [0, 400] });
    expect(native().detents).toEqual([0, 400]);
  });
});

describe('keyboard inset', () => {
  beforeEach(() => {
    (useAnimatedStyle as jest.Mock).mockImplementation((update) => update());
    const height = reanimated.makeMutable(0);
    jest.spyOn(height, 'get').mockImplementation(() => mockKeyboardHeight);
    const numberValues: {
      useSharedValue: typeof reanimated.useSharedValue<number>;
    } = reanimated;
    jest.spyOn(numberValues, 'useSharedValue').mockReturnValue(height);
  });

  afterEach(() => {
    (useAnimatedStyle as jest.Mock).mockImplementation(() => ({}));
    jest.mocked(reanimated.useSharedValue).mockRestore();
  });

  it('keeps the detached bottom gap above the keyboard instead of padding the content', () => {
    const props: AdapterProps = { detached: true, keyboardBehavior: 'inset' };
    const { rerender } = renderOpening(props);

    mockKeyboardHeight = 300;
    rerender(props);
    expect(StyleSheet.flatten(native().style)).toMatchObject({ bottom: 300 });
    expect(native().detents[1].insets.bottom).toBe(INSETS.bottom);

    const fixed: AdapterProps = {
      ...props,
      detents: [0, { value: '100%', insets: { bottom: 48 } }],
    };
    rerender(fixed);
    expect(StyleSheet.flatten(native().style)).toMatchObject({ bottom: 300 });
    expect(native().detents[1].insets.bottom).toBe(48);
    expect(
      StyleSheet.flatten(native().children.props.style).paddingBottom
    ).toBeUndefined();

    mockKeyboardHeight = 0;
    rerender(fixed);
    expect(StyleSheet.flatten(native().style).bottom).toBe(0);
  });

  it('leaves a detached sheet in place unless keyboard avoidance is enabled', () => {
    mockKeyboardHeight = 300;
    renderOpening({ detached: true, style: { bottom: 12 } });
    expect(StyleSheet.flatten(native().style).bottom).toBe(12);
  });

  it('keeps padding an anchored sheet and accounts for an explicit bottom inset', () => {
    mockKeyboardHeight = 300;
    renderOpening({
      keyboardBehavior: 'inset',
      detents: [0, { value: 400, insets: { bottom: 24 } }],
    });
    expect(StyleSheet.flatten(native().style).bottom).toBeUndefined();
    expect(StyleSheet.flatten(native().children.props.style)).toMatchObject({
      flex: 1,
      paddingBottom: 276,
    });
  });
});

describe('handle', () => {
  it('hides the default pill and its content inset while dismissal is blocked', () => {
    const view = renderOpening({ handle: { color: 'pill-color' } });
    const surfaceJson = () =>
      JSON.stringify(render(<>{native().surface}</>).toJSON());
    expect(surfaceJson()).toContain('pill-color');
    expect(JSON.stringify(view.toJSON())).toContain('paddingTop');

    act(() => store().setPreventDismiss('a', true));

    expect(surfaceJson()).not.toContain('pill-color');
    expect(JSON.stringify(view.toJSON())).not.toContain('paddingTop');
  });

  it('keeps a custom handle element while dismissal is blocked, so a close button in it stays reachable', () => {
    const view = renderOpening({
      handle: <View testID="custom-handle" />,
    });
    expect(view.queryByTestId('custom-handle')).toBeTruthy();

    act(() => store().setPreventDismiss('a', true));

    expect(view.queryByTestId('custom-handle')).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).toContain('paddingTop');
  });

  it('renders a custom handle above the content so it can take touches', () => {
    renderOpening({ handle: <View testID="custom-handle" /> });

    const inSurface = render(<>{native().surface}</>);
    expect(inSurface.queryByTestId('custom-handle')).toBeNull();
    const inContent = render(<>{native().children}</>);
    expect(inContent.queryByTestId('custom-handle')).toBeTruthy();
  });
});

describe('position stream', () => {
  type PositionHandler = (event: { index: number; position: number }) => void;

  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'web');
    let previousDependencies: unknown[] = [];
    let boundHandler: PositionHandler | undefined;

    (useHandler as jest.Mock).mockImplementation(
      (_, dependencies: unknown[]) => {
        const doDependenciesDiffer =
          dependencies.length !== previousDependencies.length ||
          dependencies.some(
            (value, index) => !Object.is(value, previousDependencies[index])
          );
        previousDependencies = dependencies;
        return { doDependenciesDiffer };
      }
    );
    (useEvent as jest.Mock).mockImplementation(
      (handler: PositionHandler, _, rebuild: boolean) => {
        if (!boundHandler || rebuild) boundHandler = handler;
        return boundHandler;
      }
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    (useHandler as jest.Mock)
      .mockReset()
      .mockReturnValue({ doDependenciesDiffer: false });
    (useEvent as jest.Mock).mockReset();
  });

  it('drives animatedIndex one below the native detent index, and animatedPosition as reported', () => {
    const animatedPosition = ensureAnimatedIndex('position-probe');
    renderOpening({ animatedPosition });

    expect((useEvent as jest.Mock).mock.calls[0]![1]).toEqual([
      'onPositionChange',
    ]);
    native().onPositionChange({ index: 0.25, position: 120 });

    expect(getAnimatedIndex('a')!.value).toBe(-0.75);
    expect(animatedPosition.value).toBe(120);
  });

  it('updates only the current animatedPosition, including after attaching and detaching it', () => {
    const before = ensureAnimatedIndex('position-before');
    const after = ensureAnimatedIndex('position-after');
    const { rerender } = renderOpening();

    rerender({ animatedPosition: before });
    native().onPositionChange({ index: 0.5, position: 120 });
    expect(before.value).toBe(120);

    const handlerBeforeSwap = native().onPositionChange;
    rerender({ animatedPosition: before, handle: true });
    expect(native().onPositionChange).toBe(handlerBeforeSwap);
    rerender({ animatedPosition: after });
    native().onPositionChange({ index: 1, position: 300 });
    expect(before.value).toBe(120);
    expect(after.value).toBe(300);

    rerender({});
    native().onPositionChange({ index: 0.25, position: 80 });
    expect(after.value).toBe(300);
    expect(getAnimatedIndex('a')!.value).toBe(-0.75);
  });
});

it('samples live drag progress before native reports the new snap index', () => {
  (useEvent as jest.Mock).mockImplementation((handler) => handler);
  const { ref } = renderOpening({
    detents: [0, '20%', '55%', '90%'],
    expandedIndex: 1,
  });
  settle(1);
  native().onPositionChange({ index: 2.7, position: 610 });
  expect(ref.current?.getVisibleDetent?.()).toBe('90%');
  native().onPositionChange({ index: 1.7, position: 430 });
  expect(ref.current?.getVisibleDetent?.()).toBe('55%');
});
