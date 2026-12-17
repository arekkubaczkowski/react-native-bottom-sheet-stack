import { initBottomSheetCoordinator } from '../bottomSheetCoordinator';
import { setSheetRef } from '../refsMap';
import { makeRef, portal, store } from './testUtils';
import { resetBottomSheetRegistries } from '../testing';

// Frames are driven by hand: these tests care how many elapse, and `await`
// inside a fake-timer loop deadlocks.
type FrameCallback = (time: number) => void;

let frameQueue: FrameCallback[] = [];

const flushFrames = async (count = 1) => {
  for (let i = 0; i < count; i++) {
    const queued = frameQueue;
    frameQueue = [];
    queued.forEach((cb) => cb(0));
    await Promise.resolve();
  }
};

let unsubscribe: (() => void) | undefined;

beforeEach(() => {
  resetBottomSheetRegistries();
  frameQueue = [];
  jest
    .spyOn(global, 'requestAnimationFrame')
    .mockImplementation((cb: FrameCallback) => {
      frameQueue.push(cb);
      return frameQueue.length;
    });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  unsubscribe?.();
  unsubscribe = undefined;
  jest.restoreAllMocks();
});

describe('store to adapter sync', () => {
  it('expands the sheet when it starts opening', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const ref = makeRef();
    setSheetRef('a', ref);

    store().open(portal('a'));
    await flushFrames();

    expect(ref.current.expand).toHaveBeenCalledTimes(1);
  });

  it('closes the sheet when it starts closing', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const ref = makeRef();
    setSheetRef('a', ref);

    store().open(portal('a'));
    await flushFrames();
    store().markOpen('a');
    store().startClosing('a');
    await flushFrames();

    expect(ref.current.close).toHaveBeenCalledTimes(1);
  });

  it('ignores sheets belonging to another group', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const ref = makeRef();
    setSheetRef('x', ref);

    store().open(portal('x', 'g2'));
    await flushFrames(3);

    expect(ref.current.expand).not.toHaveBeenCalled();
  });

  // A portal sheet teleports its content before the adapter mounts, so the ref
  // can arrive late. A single attempt left 'closing' sheets stuck forever.
  it('retries until the adapter registers its ref', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;

    store().open(portal('a')); // no ref yet
    await flushFrames(2);

    const ref = makeRef();
    setSheetRef('a', ref);
    await flushFrames(2);

    expect(ref.current.expand).toHaveBeenCalledTimes(1);
  });

  it('retries a close that arrives before the ref does', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;

    store().open(portal('a'));
    store().markOpen('a');
    store().startClosing('a');
    await flushFrames(2);

    const ref = makeRef();
    setSheetRef('a', ref);
    await flushFrames(2);

    expect(ref.current.close).toHaveBeenCalledTimes(1);
  });

  it('gives up after a bounded number of frames and warns', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;

    store().open(portal('a')); // ref never arrives
    await flushFrames(15);

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('never registered a ref')
    );
  });

  it('forces a ref-less sheet closed so its group is not wedged', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;

    store().open(portal('a')); // ref never arrives
    await flushFrames(15);

    // Left in 'opening', the busy guard would reject every later open in the
    // group with no way back short of destroyAll().
    expect(store().sheetsById.a).toBeUndefined();

    const ref = makeRef();
    setSheetRef('b', ref);
    expect(store().open(portal('b')).opened).toBe(true);
  });

  it('does not expand a sheet that stopped opening while waiting', async () => {
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    const ref = makeRef();
    setSheetRef('a', ref);

    store().open(portal('a'));
    // Closed again before the frame callback runs.
    store().markOpen('a');
    store().startClosing('a');
    await flushFrames(2);

    expect(ref.current.expand).not.toHaveBeenCalled();
    expect(ref.current.close).toHaveBeenCalled();
  });

  it.each([true, false])(
    'waits for both switch refs, including on host startup (subscribed: %s)',
    async (subscribed) => {
      const parent = makeRef();
      setSheetRef('a', parent);
      store().open(portal('a'));
      store().markOpen('a');
      if (subscribed)
        unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
      store().open(portal('b'), 'switch');
      if (!subscribed)
        unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
      await flushFrames(3);
      expect(parent.current.close).not.toHaveBeenCalled();

      const child = makeRef();
      setSheetRef('b', child);
      expect(frameQueue).toHaveLength(1);
      await flushFrames();
      expect(parent.current.close).toHaveBeenCalledTimes(1);
      expect(child.current.expand).toHaveBeenCalledTimes(1);
      await flushFrames(12);
      expect(parent.current.close).toHaveBeenCalledTimes(1);
    }
  );

  it('waits for a replacement portal without holding up a separate close', async () => {
    const other = makeRef();
    const parent = makeRef();
    setSheetRef('other', other);
    setSheetRef('a', parent);
    store().open(portal('other'));
    store().markOpen('other');
    store().open(portal('a'));
    store().markOpen('a');
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    store().startClosing('other');
    store().open(portal('b'), 'replace');
    await flushFrames(2);
    expect(other.current.close).toHaveBeenCalledTimes(1);
    expect(parent.current.close).not.toHaveBeenCalled();
    const child = makeRef();
    setSheetRef('b', child);
    await flushFrames(2);
    expect(parent.current.close).toHaveBeenCalledTimes(1);
    expect(child.current.expand).toHaveBeenCalledTimes(1);
  });

  it('waits for the returning parent before closing its child', async () => {
    const parent = makeRef();
    const child = makeRef();
    setSheetRef('a', parent);
    setSheetRef('b', child);
    store().open(portal('a'));
    store().markOpen('a');
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    store().open(portal('b'), 'switch');
    await flushFrames();
    store().markOpen('b');
    setSheetRef('a', { current: null });
    store().startClosing('b');
    await flushFrames(2);
    expect(child.current.close).not.toHaveBeenCalled();
    setSheetRef('a', parent);
    await flushFrames(2);
    expect(child.current.close).toHaveBeenCalledTimes(1);
    expect(parent.current.expand).toHaveBeenCalledTimes(1);
  });

  it('never hides the parent when the switch child fails to mount', async () => {
    const parent = makeRef();
    setSheetRef('a', parent);
    store().open(portal('a'));
    store().markOpen('a');
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    store().open(portal('b'), 'switch');
    await flushFrames(12);
    expect(parent.current.close).not.toHaveBeenCalled();
    expect(store().sheetsById.b).toBeUndefined();
    expect(parent.current.expand).toHaveBeenCalledTimes(1);
  });

  it('discards queued commands across a switch, return and reopen with the same IDs', async () => {
    const parent = makeRef();
    const child = makeRef();
    setSheetRef('a', parent);
    setSheetRef('b', child);
    store().open(portal('a'));
    store().markOpen('a');
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    store().open(portal('b'), 'switch');
    store().startClosing('b');
    store().finishClosing('b');
    store().markOpen('a');
    store().open(portal('b'), 'switch');
    await flushFrames(2);
    expect(parent.current.close).toHaveBeenCalledTimes(1);
    expect(parent.current.expand).not.toHaveBeenCalled();
    expect(child.current.expand).toHaveBeenCalledTimes(1);
    expect(child.current.close).not.toHaveBeenCalled();
  });

  it('drives each nested switch once and restores one level at a time', async () => {
    const root = makeRef();
    const middle = makeRef();
    const top = makeRef();
    setSheetRef('a', root);
    setSheetRef('b', middle);
    setSheetRef('c', top);
    store().open(portal('a'));
    store().markOpen('a');
    const coordinator = initBottomSheetCoordinator('g1');
    unsubscribe = coordinator.unsubscribe;
    for (const id of ['b', 'c']) {
      store().open(portal(id), 'switch');
      coordinator.flushReady();
      coordinator.flushReady();
      store().markOpen(id);
      await flushFrames();
    }
    expect(root.current.close).toHaveBeenCalledTimes(1);
    expect(middle.current.close).toHaveBeenCalledTimes(1);
    expect(middle.current.expand).toHaveBeenCalledTimes(1);
    expect(top.current.expand).toHaveBeenCalledTimes(1);

    store().startClosing('c');
    await flushFrames();
    expect(middle.current.expand).toHaveBeenCalledTimes(2);
    expect(root.current.expand).not.toHaveBeenCalled();
    store().finishClosing('c');
    store().markOpen('b');
    store().startClosing('b');
    await flushFrames();
    expect(root.current.expand).toHaveBeenCalledTimes(1);
    expect(root.current.close).toHaveBeenCalledTimes(1);
  });

  it('drops queued work on teardown even if another host takes over before the frame', async () => {
    const child = makeRef();
    setSheetRef('a', child);
    const first = initBottomSheetCoordinator('g1');
    store().open(portal('a'));
    first.unsubscribe();
    unsubscribe = initBottomSheetCoordinator('g1').unsubscribe;
    await flushFrames();
    expect(child.current.expand).toHaveBeenCalledTimes(1);
  });

  it('stops reacting once unsubscribed', async () => {
    const stop = initBottomSheetCoordinator('g1').unsubscribe;
    const ref = makeRef();
    setSheetRef('a', ref);

    stop();
    store().open(portal('a'));
    await flushFrames(3);

    expect(ref.current.expand).not.toHaveBeenCalled();
  });
});
