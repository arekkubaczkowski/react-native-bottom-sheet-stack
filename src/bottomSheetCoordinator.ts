import type { SheetAdapterEvents } from './adapter.types';
import { useBottomSheetStore } from './store';
import type {
  BottomSheetStatus,
  CascadeOptions,
  CloseAllResult,
  CloseResult,
} from './store';
import { getOnBeforeClose } from './onBeforeCloseRegistry';
import { getSheetRef } from './refsMap';

/**
 * Frames to keep retrying a ref call before giving up.
 *
 * The store can reach a terminal status before the adapter has mounted — a
 * portal sheet has to teleport its content into the `PortalHost` first. A
 * single attempt would be a silent no-op, leaving the sheet stuck in that
 * status forever (and, for 'opening', blocking every later open in the group).
 */
const REF_CALL_MAX_FRAMES = 10;

interface PendingDrive {
  status: Exclude<BottomSheetStatus, 'open'>;
  framesLeft: number;
  partner?: string;
}

function failMissingRef(id: string, status: BottomSheetStatus) {
  if (__DEV__) {
    console.warn(
      `[BottomSheet] Sheet "${id}" reached status "${status}" but its ` +
        'adapter never registered a ref, so the transition could not be driven. ' +
        'The sheet has been forced to a closed state so the rest of its group ' +
        'keeps working. Make sure the adapter forwards its ref (see useAdapterRef).'
    );
  }
  useBottomSheetStore.getState().finishClosing(id);
}

/** One frame per group, including transitions that predate the host effect. */
export function initBottomSheetCoordinator(groupId: string) {
  const pending = new Map<string, PendingDrive>();
  let scheduled = false;

  function schedule() {
    if (!scheduled && pending.size) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        flush(false);
        schedule();
      });
    }
  }

  function flush(layout: boolean) {
    // Ref calls can synchronously change the stack. Snapshot the commands,
    // then check their identity so even a same-id, same-status reopen is safe.
    for (const [id, drive] of [...pending]) {
      if (pending.get(id) !== drive) continue;
      const { partner } = drive;
      if (layout && partner === undefined) continue;
      const ref = getSheetRef(id)?.current;
      if (!ref) {
        if (!layout && --drive.framesLeft === 0) {
          pending.delete(id);
          failMissingRef(id, drive.status);
        }
        continue;
      }
      // A portal can arrive several frames late. Wait in both directions so
      // neither adapter gets a head start, without blocking unrelated closes.
      if (
        partner !== undefined &&
        pending.get(partner)?.partner === id &&
        !getSheetRef(partner)?.current
      )
        continue;
      pending.delete(id);
      if (drive.status === 'opening') ref.expand();
      else ref.close();
    }
  }

  const unsubscribe = useBottomSheetStore.subscribe(
    (s) =>
      new Map(
        (s.stackOrderByGroup[groupId] ?? []).map((id) => [
          id,
          s.sheetsById[id]?.status,
        ])
      ),
    (next, prev) => {
      for (const id of pending.keys()) {
        if (!next.has(id)) pending.delete(id);
      }
      for (const [id, status] of next) {
        // subscribeWithSelector supplies the same snapshot twice on startup.
        if (next !== prev && prev.get(id) === status) continue;
        if (status && status !== 'open') {
          const drive: PendingDrive = {
            status,
            framesLeft: REF_CALL_MAX_FRAMES,
          };
          pending.set(id, drive);
          if (status === 'opening') {
            // The stack is ordered bottom-up, so the parent is already queued.
            const parentId =
              useBottomSheetStore.getState().sheetsById[id]?.switchParentId;
            const parent =
              parentId === undefined ? undefined : pending.get(parentId);
            if (parent?.status === 'hidden') {
              drive.partner = parentId;
              parent.partner = id;
            }
          }
        } else {
          pending.delete(id);
        }
      }
      schedule();
    },
    { fireImmediately: true }
  );

  return {
    flushReadySwitch: () => flush(true),
    unsubscribe: () => {
      unsubscribe();
      pending.clear();
    },
  };
}

/** Reads the live sheet status outside React. Returns `undefined` if the sheet is absent. */
export function getSheetStatus(sheetId: string): BottomSheetStatus | undefined {
  return useBottomSheetStore.getState().sheetsById[sheetId]?.status;
}

/**
 * Attempts to close a sheet, respecting the onBeforeClose interceptor.
 *
 * If an onBeforeClose callback is registered for the sheet and it returns
 * `false` (or resolves to `false`), the close is cancelled.
 *
 * @returns A {@link CloseResult}. `closed: false` carries a reason, because
 * "the interceptor declined" and "there was nothing to close" are different
 * answers that callers routinely need to tell apart.
 */
export async function requestClose(sheetId: string): Promise<CloseResult> {
  const initialStatus =
    useBottomSheetStore.getState().sheetsById[sheetId]?.status;

  // This prevents duplicate interceptor calls during close animations
  if (initialStatus === 'closing') {
    return { closed: false, reason: 'not-closable' };
  }

  const interceptor = getOnBeforeClose(sheetId);

  if (interceptor) {
    try {
      const allowed = await new Promise<boolean>((resolve) => {
        const result = interceptor({
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        });

        // Discriminated on type, not truthiness: `false` is the documented way
        // to block, and a truthiness check would drop it and never settle.
        if (typeof result === 'boolean') {
          resolve(result);
        } else if (
          result &&
          typeof result === 'object' &&
          'then' in result &&
          typeof result.then === 'function'
        ) {
          result.then(resolve);
        }
        // Anything else (void) means the interceptor is using the callback
        // style: stay pending until onConfirm/onCancel fires.
      });

      if (!allowed) {
        return { closed: false, reason: 'blocked' };
      }
    } catch (error) {
      if (__DEV__) {
        console.warn(
          `[BottomSheet] onBeforeClose interceptor threw an error for sheet "${sheetId}". ` +
            'Close cancelled for safety. Fix the interceptor to avoid this warning.',
          error
        );
      }
      return { closed: false, reason: 'interceptor-error' };
    }
  }

  // Re-read rather than reusing the pre-interceptor snapshot: awaiting the
  // interceptor can mean awaiting a user, and the sheet may have been closed,
  // cleared or re-opened in the meantime.
  const state = useBottomSheetStore.getState();
  const currentStatus = state.sheetsById[sheetId]?.status;

  if (currentStatus === 'open' || currentStatus === 'opening') {
    state.startClosing(sheetId);
    return { closed: true };
  }

  // Nothing to close: hidden, already gone, or a status that cannot transition
  // to closing. No interceptor had an opinion — which is why this is its own
  // reason rather than being folded into `blocked`.
  return { closed: false, reason: 'not-closable' };
}

/**
 * The slice of `stack` a cascade should close, in bottom-to-top order.
 *
 * Both bounds only move the start later, so a `depth` cannot reach past an
 * `until` and vice versa — whichever closes fewer sheets holds.
 */
function resolveCascadeRange(
  stack: string[],
  options?: CascadeOptions
): string[] {
  let from = 0;

  if (options?.until !== undefined) {
    const index = stack.indexOf(options.until);
    if (index === -1) {
      // Closing the whole group would be the opposite of what a bounded call
      // asked for, so an unknown boundary closes nothing.
      if (__DEV__) {
        console.warn(
          `[BottomSheetStack] closeAll: "${options.until}" is not on this group's stack — closing nothing.`
        );
      }
      return [];
    }
    from = options.inclusive ? index : index + 1;
  }

  if (options?.depth !== undefined) {
    from = Math.max(from, stack.length - Math.max(0, options.depth));
  }

  return stack.slice(from);
}

/**
 * Default stagger delay between cascading close animations (ms).
 */
const DEFAULT_STAGGER_MS = 100;

/**
 * Closes all sheets in a group from top to bottom with cascading animation.
 *
 * Each sheet is closed with a staggered delay so the user sees them
 * peel off one-by-one (similar to `popToRoot` in React Navigation).
 *
 * If a sheet has an `onBeforeClose` interceptor that rejects, the cascade
 * stops at that sheet — sheets below it remain open.
 *
 * `until` and `depth` narrow the cascade to part of the stack; with both, the
 * one that closes fewer sheets wins, so neither can be widened past the other.
 *
 * @param groupId - The manager group to close sheets in.
 * @param options.stagger - Delay in ms between each close (default: 100).
 * @param options.until - Stop at this sheet instead of emptying the group.
 * @param options.inclusive - Whether `until` closes too (default: false).
 * @param options.depth - Close at most this many sheets, counting from the top.
 * @returns A {@link CloseAllResult} naming what closed and, if the cascade was
 * stopped, which sheet stopped it. Without this a blocked cascade is
 * indistinguishable from one that closed everything.
 */
export async function closeAllAnimated(
  groupId: string,
  options?: CascadeOptions
): Promise<CloseAllResult> {
  const stagger = options?.stagger ?? DEFAULT_STAGGER_MS;

  const state = useBottomSheetStore.getState();

  const stack = state.stackOrderByGroup[groupId] ?? [];
  const reversed = resolveCascadeRange(stack, options).reverse();
  const closed: string[] = [];

  for (const [index, sheetId] of reversed.entries()) {
    const currentState = useBottomSheetStore.getState();
    const sheet = currentState.sheetsById[sheetId];

    // Skip sheets that are already closing or hidden
    if (!sheet || sheet.status === 'closing' || sheet.status === 'hidden') {
      continue;
    }

    const result = await requestClose(sheetId);

    if (!result.closed) {
      if (result.reason === 'not-closable') {
        // Nothing to close here (it settled or vanished mid-cascade); that is
        // not a refusal, so keep going rather than stranding the sheets below.
        continue;
      }
      // An interceptor declined — stop and report where.
      return { completed: false, closed, stoppedAt: sheetId };
    }

    closed.push(sheetId);

    if (stagger > 0 && index < reversed.length - 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, stagger));
    }
  }

  return { completed: true, closed };
}

/**
 * Creates event handlers that adapters call to sync UI state back to the store.
 * Direction: Adapter Events → Store
 *
 * Adapters must call:
 * - `handleDismiss()` when the user initiates dismissal (swipe, backdrop tap, back button)
 * - `handleOpened()` when the show animation completes
 * - `handleClosed()` when the hide animation completes
 */
export function createSheetEventHandlers(sheetId: string): SheetAdapterEvents {
  const handleDismiss = () => {
    const interceptor = getOnBeforeClose(sheetId);

    if (interceptor) {
      requestClose(sheetId);
      return;
    }

    const state = useBottomSheetStore.getState();
    const currentStatus = state.sheetsById[sheetId]?.status;

    if (currentStatus === 'open' || currentStatus === 'opening') {
      state.startClosing(sheetId);
    }
  };

  const handleOpened = () => {
    const state = useBottomSheetStore.getState();
    const currentStatus = state.sheetsById[sheetId]?.status;

    if (currentStatus === 'opening') {
      state.markOpen(sheetId);
    }
  };

  const handleClosed = () => {
    const state = useBottomSheetStore.getState();
    const currentStatus = state.sheetsById[sheetId]?.status;

    if (currentStatus !== 'hidden') {
      state.finishClosing(sheetId);
    }
  };

  return {
    handleDismiss,
    handleOpened,
    handleClosed,
  };
}
