import { useEffect, useLayoutEffect, useRef, type ForwardedRef } from 'react';

import type { SheetAdapterRef, SheetRef } from './adapter.types';
import { useMaybeBottomSheetContext } from './BottomSheet.context';
import { useMaybeBottomSheetRef } from './BottomSheetRef.context';
import { getSheetRef, setSheetRef } from './refsMap';
import { useBottomSheetStore } from './store';

/**
 * Returns the correct ref for a custom adapter.
 *
 * Handles the internal ref routing between portal/persistent mode
 * (where the ref comes from context) and inline mode (where the ref
 * is forwarded by `useBottomSheetManager`).
 *
 * Usage:
 * ```tsx
 * const MyAdapter = React.forwardRef<SheetAdapterRef, Props>(
 *   ({ children }, forwardedRef) => {
 *     const ref = useAdapterRef(forwardedRef);
 *     useImperativeHandle(ref, () => ({ expand: ..., close: ... }));
 *   }
 * );
 * ```
 */
export function useAdapterRef(
  forwardedRef: ForwardedRef<SheetAdapterRef> | undefined
): SheetRef | ForwardedRef<SheetAdapterRef> | undefined {
  const contextRef = useMaybeBottomSheetRef();
  const id = useMaybeBottomSheetContext()?.id;
  const localRef = useRef<SheetAdapterRef>(null);
  const ref = contextRef ?? forwardedRef ?? (id ? localRef : undefined);
  const mountedOpen = useRef(false);

  // The root element can be a view wrapping an adapter with its own ref.
  // Register that handle before host layout, preserving the caller's ref
  // identity and restoring the original binding for an error fallback.
  useLayoutEffect(() => {
    if (!id || !ref || typeof ref !== 'object') return;
    // The host can drive and settle an opening before passive effects run.
    mountedOpen.current =
      useBottomSheetStore.getState().sheetsById[id]?.status === 'open';
    const original = getSheetRef(id);
    if (!original || original === ref) return;
    setSheetRef(id, ref);
    return () => {
      if (getSheetRef(id) === ref) setSheetRef(id, original);
    };
  }, [id, ref]);

  // The coordinator drives status *changes*, so an adapter mounting under a
  // live status has nobody to drive it: under `open` it opens itself; under
  // `closing` it cannot animate a close it never opened, so the sheet is ended
  // in the store, as on a ref timeout. Passive effect: the
  // imperative handle is attached by then.
  useEffect(() => {
    if (!id || typeof ref !== 'object') {
      return;
    }
    const status = useBottomSheetStore.getState().sheetsById[id]?.status;
    if (status === 'open' && mountedOpen.current) {
      ref?.current?.expand();
    } else if (status === 'closing') {
      useBottomSheetStore.getState().finishClosing(id);
    }
  }, [id, ref]);

  return ref;
}
