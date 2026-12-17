import React from 'react';
import { render, renderHook, act } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  BottomSheetHost,
  BottomSheetManagerProvider,
  getSheetStatus,
  useBottomSheetManager,
} from '../index';
import { SwmansionSheetAdapter } from '../adapters/swmansion';
import { useAnimatedReaction } from 'react-native-reanimated';
import { initBottomSheetCoordinator } from '../bottomSheetCoordinator';
import {
  detentAt,
  indexOfDetent,
} from '../adapters/gorhom-sheet/GorhomPositions';
import { ActionsSheetAdapter } from '../adapters/actions-sheet';
import { GorhomSheetAdapter } from '../adapters/gorhom-sheet';
import { BottomSheetContext } from '../BottomSheet.context';
import type { SheetAdapterRef } from '../adapter.types';
import { ensureAnimatedIndex } from '../animatedRegistry';
import {
  makeRef,
  mockAnimationFrames,
  openAndSettle,
  portal,
  setupSheetTest,
  store,
} from './testUtils';
import { setSheetRef } from '../refsMap';

const mockShow = jest.fn();
const mockSnap = jest.fn();
const mockExpand = jest.fn();
const mockClose = jest.fn();
let mockGorhom: { onChange(index: number): void; onClose(): void };
const mockGorhomMount = jest.fn();
let mockActionIndex = 0;
let mockActionClose: () => void;
let mockActionIsOpen = false;
function mockShared<T>(value: T) {
  return {
    value,
    get() {
      return this.value;
    },
  };
}
const mockLayout = {
  animatedLayoutState: mockShared({ containerHeight: 800, handleHeight: 24 }),
  animatedDetentsState: mockShared({
    detents: [600, 400, 0],
    dynamicDetentIndex: 1,
  }),
};
let mockInternal: object = mockLayout;
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) =>
    fn(...args),
}));
jest.mock('@gorhom/bottom-sheet', () => ({
  __esModule: true,
  default: (props: {
    ref: React.Ref<unknown>;
    children: React.ReactNode;
    index: number;
    onChange(index: number): void;
    onClose(): void;
  }) => {
    mockGorhom = props;
    mockGorhomMount(props.index);
    require('react').useImperativeHandle(props.ref, () => ({
      snapToIndex: mockSnap,
      expand: mockExpand,
      close: mockClose,
    }));
    return props.children;
  },
  useBottomSheetInternal: () => mockInternal,
  useBottomSheetSpringConfigs: () => ({}),
}));
jest.mock('react-native-actions-sheet', () => ({
  __esModule: true,
  default: (props: { ref: React.Ref<unknown>; onClose: () => void }) => {
    mockActionClose = props.onClose;
    require('react').useImperativeHandle(props.ref, () => ({
      show: mockShow,
      isOpen: () => mockActionIsOpen,
      snapToIndex: mockSnap,
      hide: jest.fn(),
      currentSnapIndex: () => mockActionIndex,
    }));
    return null;
  },
}));
interface SwmEvents {
  index: number;
  onSettle(index: number): void;
  onIndexChange(index: number): void;
}
let mockSwm: SwmEvents;
jest.mock('@swmansion/react-native-bottom-sheet', () => ({
  BottomSheet: (props: SwmEvents) => {
    mockSwm = props;
    return null;
  },
}));
jest.mock('../adapters/swmansion/SwmansionKeyboardInset', () => ({
  SwmansionKeyboardInset: () => null,
}));
const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
setupSheetTest();
beforeEach(() => {
  jest.clearAllMocks();
  mockActionIndex = 0;
  mockInternal = mockLayout;
  mockActionIsOpen = false;
  mockLayout.animatedLayoutState.value.handleHeight = 24;
});

const mount = (id: string, kind: 'actions' | 'gorhom' | 'swm') => {
  const ref = React.createRef<SheetAdapterRef>();
  setSheetRef(id, ref);
  render(
    <BottomSheetContext.Provider value={{ id }}>
      {kind === 'swm' ? (
        <SafeAreaProvider initialMetrics={metrics}>
          <SwmansionSheetAdapter
            ref={ref}
            detents={[0, '50%', '100%']}
            defaultIndex={1}
          >
            {null}
          </SwmansionSheetAdapter>
        </SafeAreaProvider>
      ) : kind === 'actions' ? (
        <ActionsSheetAdapter ref={ref} snapPoints={[25, 50]}>
          {null}
        </ActionsSheetAdapter>
      ) : (
        <GorhomSheetAdapter ref={ref} snapPoints={['25%', '100%']}>
          {null}
        </GorhomSheetAdapter>
      )}
    </BottomSheetContext.Provider>
  );
  return ref;
};

function Stack({ children }: React.PropsWithChildren) {
  return (
    <SafeAreaProvider initialMetrics={metrics}>
      <BottomSheetManagerProvider id="live">
        {children}
        <BottomSheetHost />
      </BottomSheetManagerProvider>
    </SafeAreaProvider>
  );
}

it.each([
  { name: 'default height', options: {}, target: 2 },
  { name: 'middle index', options: { initialIndex: 2 }, target: 1 },
  { name: 'exact detent', options: { initialDetent: '25%' }, target: 0 },
] as const)(
  'switches from SWM to Gorhom at the $name after measurement and back',
  async ({ options, target }) => {
    const nextFrame = mockAnimationFrames();
    const { result } = renderHook(useBottomSheetManager, { wrapper: Stack });
    act(() => {
      result.current.open(
        <SwmansionSheetAdapter detents={[0, '50%', '100%']} defaultIndex={1}>
          {null}
        </SwmansionSheetAdapter>,
        { id: 'settings' }
      );
    });
    expect(mockSwm.index).toBe(1);
    act(() => mockSwm.onSettle(1));

    mockLayout.animatedLayoutState.value.handleHeight = -1;
    act(() => {
      result.current.open(
        <GorhomSheetAdapter snapPoints={['25%', '100%']}>
          {null}
        </GorhomSheetAdapter>,
        { id: 'products', mode: 'switch', ...options }
      );
    });
    nextFrame();
    expect(mockSwm.index).toBe(1);
    expect(mockGorhomMount).toHaveBeenLastCalledWith(-1);
    expect(mockExpand).not.toHaveBeenCalled();
    expect(mockSnap).not.toHaveBeenCalled();

    expect(getSheetStatus('products')).toBe('opening');
    mockLayout.animatedLayoutState.value.handleHeight = 24;
    nextFrame();
    nextFrame();
    expect(mockSwm.index).toBe(0);
    if (target === 2) {
      expect(mockExpand).toHaveBeenCalledTimes(1);
      expect(mockSnap).not.toHaveBeenCalled();
    } else {
      expect(mockSnap.mock.calls).toEqual([[target]]);
      expect(mockExpand).not.toHaveBeenCalled();
    }
    act(() => {
      mockSwm.onSettle(0);
      mockGorhom.onChange(target);
    });
    expect(getSheetStatus('products')).toBe('open');
    await act(async () => {
      await result.current.close('products');
    });
    nextFrame();
    nextFrame();
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(mockSwm.index).toBe(1);
    act(() => {
      mockGorhom.onClose();
      mockSwm.onSettle(1);
    });
    expect(getSheetStatus('products')).toBeUndefined();
    expect(getSheetStatus('settings')).toBe('open');
  }
);

it.each(['switch', 'replace'] as const)(
  'waits for Gorhom to measure before starting either side of %s',
  (mode) => {
    const parent = makeRef();
    setSheetRef('parent', parent);
    openAndSettle('parent');
    const coordinator = initBottomSheetCoordinator('g1');
    try {
      store().open(portal('child'), mode);
      mockLayout.animatedLayoutState.value.handleHeight = -1;
      mount('child', 'gorhom');
      act(() => coordinator.flushReady());
      expect(parent.current.close).not.toHaveBeenCalled();
      expect(mockExpand).not.toHaveBeenCalled();
      mockLayout.animatedLayoutState.value.handleHeight = 24;
      act(() => coordinator.flushReady());
      expect(parent.current.close).toHaveBeenCalledTimes(1);
      expect(mockExpand).toHaveBeenCalledTimes(1);
    } finally {
      coordinator.unsubscribe();
    }
  }
);

it('restores a dynamic Gorhom point after switching to an Actions Sheet using a provider index', () => {
  openAndSettle('parent');
  mount('parent', 'gorhom');
  ensureAnimatedIndex('parent').set(1);
  jest.useFakeTimers();
  const unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
  try {
    act(() => {
      store().open(portal('child'), undefined, {
        sourceId: 'parent',
        resolve: ({ parentIndex }) => ({
          mode: 'switch',
          initialIndex: parentIndex,
        }),
      });
    });
    expect(store().sheetsById.parent).toMatchObject({
      restoreIndex: 2,
      restoreDetent: 'content',
    });
    mount('child', 'actions');
    act(() => jest.advanceTimersByTime(40));
    expect(mockShow).toHaveBeenLastCalledWith(1);
    act(() => {
      store().markOpen('child');
      store().startClosing('child');
      jest.advanceTimersByTime(40);
    });
    expect(mockSnap).toHaveBeenLastCalledWith(1);
  } finally {
    unsubscribe();
    jest.useRealTimers();
  }
});
it('stages a Gorhom switch without position hints until the paired drive', () => {
  openAndSettle('origin');
  mount('origin', 'actions');
  const coordinator = initBottomSheetCoordinator('g1');
  try {
    store().open(portal('child'), 'switch');
    mount('child', 'gorhom');
    expect(mockGorhomMount).toHaveBeenCalledWith(-1);
    expect(mockExpand).not.toHaveBeenCalled();
    act(() => coordinator.flushReady());
    expect(mockExpand).toHaveBeenCalledTimes(1);
  } finally {
    coordinator.unsubscribe();
  }
});

it('maps the appended Actions Sheet 100 percent point into the measured Gorhom list', () => {
  openAndSettle('parent');
  const parent = mount('parent', 'actions');
  mockActionIndex = 2;
  act(() => {
    store().open(
      portal('child'),
      'switch',
      { sourceId: 'parent' },
      { initialDetent: ({ parentDetent }) => parentDetent }
    );
  });
  const child = mount('child', 'gorhom');
  act(() => child.current!.expand());
  expect(mockSnap).toHaveBeenLastCalledWith(2);
  act(() => {
    store().markOpen('child');
    store().startClosing('child');
    parent.current!.expand();
  });
  expect(mockShow).toHaveBeenLastCalledWith(2);
});
it('falls back to the Actions Sheet default for an unsupported layout-unit height', () => {
  store().open({ ...portal('child'), initialDetent: 50 });
  const child = mount('child', 'actions');
  act(() => child.current!.expand());
  expect(mockShow).toHaveBeenLastCalledWith(undefined);
});

it('restores by index when the legacy Gorhom layout can only identify a slot', () => {
  mockInternal = {
    animatedSnapPoints: mockShared([600, 400, 0]),
    animatedContainerHeight: mockShared(800),
    animatedHandleHeight: mockShared(24),
  };
  openAndSettle('parent');
  const parent = mount('parent', 'gorhom');
  ensureAnimatedIndex('parent').set(1);
  expect(parent.current!.getVisiblePosition!()).toBeUndefined();
  expect(parent.current!.getVisibleIndex!()).toBe(2);
  act(() => {
    store().open(portal('child'), 'switch');
    store().markOpen('child');
    store().startClosing('child');
    parent.current!.expand();
  });
  expect(mockSnap).toHaveBeenLastCalledWith(1);
});
it.each([0, -1, 1.5, 4])(
  'uses Gorhom’s ordinary expansion for invalid index %s',
  (initialIndex) => {
    store().open({ ...portal('child'), initialIndex });
    const child = mount('child', 'gorhom');
    act(() => child.current!.expand());
    expect(mockExpand).toHaveBeenCalled();
    expect(mockSnap).not.toHaveBeenCalled();
  }
);
it.each([true, false])(
  'waits for measurements and respects an intervening close (%s)',
  (cancel) => {
    mockLayout.animatedLayoutState.value.handleHeight = -1;
    store().open({ ...portal('child'), initialDetent: '100%' });
    const child = mount('child', 'gorhom');
    act(() => child.current!.expand());
    expect(mockSnap).not.toHaveBeenCalled();
    expect(child.current!.getVisiblePosition!()).toBeUndefined();

    const readyReaction = jest
      .mocked(useAnimatedReaction)
      .mock.calls.find(([prepare]) => prepare() === undefined)!;
    if (cancel) {
      act(() => {
        store().startClosing('child');
        child.current!.close();
      });
    }
    mockLayout.animatedLayoutState.value.handleHeight = 24;
    act(() => readyReaction[1](readyReaction[0](), undefined));
    if (cancel) {
      expect(mockSnap).not.toHaveBeenCalled();
      expect(store().sheetsById.child).toBeUndefined();
    } else {
      expect(mockSnap).toHaveBeenCalledTimes(1);
      expect(mockSnap).toHaveBeenCalledWith(2);
    }
  }
);
it('matches configured values in Gorhom without guessing a unit for coincident heights', () => {
  const snapshot = {
    points: [400, '50%', '100%'],
    offsets: [400, 400, 0],
    dynamicIndex: 2,
    height: 800,
  };
  expect(detentAt(snapshot, 0)).toBeUndefined();
  expect(detentAt(snapshot, 2)).toBe('100%');
  expect(indexOfDetent(snapshot, 'content')).toBe(2);
  expect(indexOfDetent(snapshot, '75%')).toBe(-1);
});

it('resamples a persistent child on reopen and clears its saved return position', () => {
  openAndSettle('origin');
  mount('origin', 'actions');
  store().mount({ id: 'editor', groupId: 'g1' });
  const child = mount('editor', 'gorhom');
  const open = () =>
    store().open(portal('editor'), 'push', {
      sourceId: 'origin',
      resolve: ({ parentIndex }) => ({ initialIndex: parentIndex }),
    });
  act(() => {
    mockActionIndex = 0;
    open();
    child.current!.expand();
  });
  expect(mockSnap).toHaveBeenLastCalledWith(0);
  act(() => {
    store().markOpen('editor');
    ensureAnimatedIndex('editor').set(1);
    store().open(portal('menu'), 'switch');
    store().markOpen('menu');
    store().startClosing('menu');
    store().finishClosing('menu');
    store().markOpen('editor');
    store().startClosing('editor');
    store().finishClosing('editor');
    mockActionIndex = 2;
    open();
    child.current!.expand();
  });
  expect(mockSnap).toHaveBeenLastCalledWith(2);
  expect(store().sheetsById.editor?.restoreIndex).toBeUndefined();
});

it('replays an Actions Sheet return after its in-flight hide completes', () => {
  jest.useFakeTimers();
  try {
    openAndSettle('parent');
    const parent = mount('parent', 'actions');
    mockActionIndex = 1;
    mockActionIsOpen = true;
    act(() => {
      store().open(portal('child'), 'switch');
      parent.current!.close();
      store().markOpen('child');
      store().startClosing('child');
      parent.current!.expand();
    });
    mockShow.mockClear();
    act(() => {
      mockActionIsOpen = false;
      mockActionClose();
      jest.advanceTimersByTime(40);
    });
    expect(store().sheetsById.parent?.status).toBe('opening');
    expect(mockShow).toHaveBeenCalledWith(1);
  } finally {
    jest.useRealTimers();
  }
});

it('settles an immediate return before Gorhom starts hiding the parent', () => {
  openAndSettle('parent');
  const parent = mount('parent', 'gorhom');
  ensureAnimatedIndex('parent').set(1);
  act(() => {
    store().open(portal('child'), 'switch');
    store().startClosing('child');
    parent.current!.expand();
  });
  expect(store().sheetsById.parent?.status).toBe('open');
  expect(mockSnap).toHaveBeenLastCalledWith(1);
});

it.each(['gorhom', 'actions'] as const)(
  'copies the second SWM slot to %s and restores the dragged parent',
  (kind) => {
    store().open(portal('parent'));
    const parent = mount('parent', 'swm');
    act(() => {
      parent.current!.expand();
      mockSwm.onSettle(1);
      mockSwm.onIndexChange(2);
      ensureAnimatedIndex('parent').set(1);
      mockSwm.onSettle(2);
      store().open(
        portal('child'),
        'switch',
        { sourceId: 'parent' },
        { initialIndex: ({ parentIndex }) => parentIndex }
      );
      parent.current!.close();
    });
    const child = mount('child', kind);
    act(() => child.current!.expand());
    expect(kind === 'gorhom' ? mockSnap : mockShow).toHaveBeenLastCalledWith(1);
    act(() => {
      mockSwm.onSettle(0);
      store().markOpen('child');
      store().startClosing('child');
      parent.current!.expand();
    });
    expect(mockSwm.index).toBe(2);
  }
);
it.each(['gorhom', 'actions'] as const)(
  'copies the full-height value from %s to the second SWM slot',
  (kind) => {
    openAndSettle('parent');
    mount('parent', kind);
    ensureAnimatedIndex('parent').set(2);
    mockActionIndex = 2;
    act(() => {
      store().open(
        portal('child'),
        'switch',
        { sourceId: 'parent' },
        { initialDetent: ({ parentDetent }) => parentDetent }
      );
    });
    const child = mount('child', 'swm');
    expect(mockSwm.index).toBe(0);
    act(() => child.current!.expand());
    expect(mockSwm.index).toBe(2);
  }
);

it('settles a restore which interrupts a hide above the first Gorhom snap point', () => {
  openAndSettle('parent');
  const parent = mount('parent', 'gorhom');
  ensureAnimatedIndex('parent').set(2);
  act(() => {
    store().open(portal('child'), 'switch');
    parent.current!.close();
    ensureAnimatedIndex('parent').set(1.7);
    store().startClosing('child');
    parent.current!.expand();
  });
  const reaction = jest
    .mocked(useAnimatedReaction)
    .mock.calls.find(([prepare]) => prepare() === 1.7)!;
  expect(store().sheetsById.parent?.status).toBe('opening');
  expect(mockSnap).toHaveBeenLastCalledWith(2);
  act(() => {
    ensureAnimatedIndex('parent').set(2);
    reaction[1](reaction[0](), 1.7);
  });
  expect(store().sheetsById.parent?.status).toBe('open');
});
