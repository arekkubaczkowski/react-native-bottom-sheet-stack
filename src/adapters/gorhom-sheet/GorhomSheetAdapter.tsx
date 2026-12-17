import BottomSheetOriginal, {
  useBottomSheetSpringConfigs,
  type BottomSheetProps,
} from '@gorhom/bottom-sheet';
import type { BottomSheetMethods } from '@gorhom/bottom-sheet/lib/typescript/types';
import React, { useImperativeHandle, useRef, useState } from 'react';
import { useAnimatedReaction } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type {
  AdapterBackdropProps,
  SheetAdapterRef,
} from '../../adapter.types';
import {
  GorhomPositionReader,
  detentAt,
  indexOfDetent,
  type GorhomPositions,
} from './GorhomPositions';
import { openPositionIndex } from '../openPosition';
import { useStableCallback } from '../../useStableCallback';
import {
  type BottomSheetState,
  useBottomSheetStore,
  useSheetPreventDismiss,
} from '../../store';
import { createSheetEventHandlers } from '../../bottomSheetCoordinator';
import { useBottomSheetDefaultIndex } from '../../BottomSheetDefaultIndex.context';
import { useAdapterBackdrop } from '../../useAdapterBackdrop';
import { useAdapterRef } from '../../useAdapterRef';
import { useAnimatedIndex } from '../../useAnimatedIndex';
import { useBackHandler } from '../../useBackHandler';
import { useBottomSheetContext } from '../../useBottomSheetContext';

/**
 * Props for {@link GorhomSheetAdapter}.
 *
 * Forwards the full prop surface of `@gorhom/bottom-sheet`, plus the manager's
 * own `backdrop`.
 *
 * **`backdropComponent` is deprecated.** It renders inside the sheet, so it is
 * not stack-aware and it suppresses the manager's shared backdrop to avoid
 * stacking two overlays. `backdrop={{ kind: 'custom', component }}` gives the
 * same rendering in the manager's own layer; the gorhom prop is removed in the
 * next major.
 */
export interface GorhomSheetAdapterProps
  extends BottomSheetProps,
    AdapterBackdropProps {}

const nullBackdrop = () => null;

function hasPositionHint(sheet: BottomSheetState | undefined) {
  return (
    sheet?.initialIndex !== undefined ||
    sheet?.initialDetent !== undefined ||
    sheet?.restoreIndex !== undefined ||
    sheet?.restoreDetent !== undefined
  );
}

export const GorhomSheetAdapter = React.forwardRef<
  SheetAdapterRef,
  GorhomSheetAdapterProps
>(
  (
    {
      children,
      onAnimate,
      onChange,
      onClose,
      enablePanDownToClose = true,
      backdrop,
      backdropComponent = nullBackdrop,
      animatedIndex: externalAnimatedIndex,
      ...props
    },
    forwardedRef
  ) => {
    const { id } = useBottomSheetContext();
    const ref = useAdapterRef(forwardedRef);
    const contextAnimatedIndex = useAnimatedIndex();
    const defaultIndex = useBottomSheetDefaultIndex(id);
    const preventDismiss = useSheetPreventDismiss(id);

    // A gorhom backdrop draws inside the sheet, so the sheet owns its backdrop:
    // suppress the manager's rather than stack two into a double-dark overlay.
    // An explicit `backdrop` prop is deliberate and outranks that inference.
    const usesDeprecatedBackdrop = backdropComponent !== nullBackdrop;
    useAdapterBackdrop(
      id,
      backdrop !== undefined
        ? backdrop
        : usesDeprecatedBackdrop
          ? false
          : undefined
    );

    if (__DEV__ && usesDeprecatedBackdrop) {
      console.warn(
        '[GorhomSheetAdapter] `backdropComponent` is deprecated and will be removed in the ' +
          'next major. It renders inside the sheet, so it is not stack-aware — use ' +
          "`backdrop={{ kind: 'custom', component }}` instead." +
          (backdrop
            ? ' Both were passed: `backdrop` wins, so the manager still renders its own and ' +
              'the two will stack.'
            : '')
      );
    }

    const gorhomRef = useRef<BottomSheetMethods | null>(null);

    const { handleDismiss, handleOpened, handleClosed } =
      createSheetEventHandlers(id);

    const positions = useRef<(() => GorhomPositions | undefined) | null>(null);
    // Keep an explicitly positioned first mount closed until dynamic sizing has
    // produced the effective list. Driving the default first causes a visible jump.
    const [mountIndex] = useState(() => {
      const sheet = useBottomSheetStore.getState().sheetsById[id];
      return hasPositionHint(sheet) ? -1 : defaultIndex;
    });
    const presentation = useRef<
      'closed' | 'closing' | 'waitingForLayout' | 'visible'
    >(mountIndex === -1 ? 'closed' : 'visible');
    const restoreTarget = useRef<number | undefined>(undefined);
    const expand = useStableCallback(() => {
      const sheet = useBottomSheetStore.getState().sheetsById[id];
      if (!sheet || (sheet.status !== 'opening' && sheet.status !== 'open'))
        return;
      const needsLayout =
        hasPositionHint(sheet) || presentation.current !== 'visible';
      const measured = needsLayout ? positions.current?.() : undefined;
      if (needsLayout && !measured) {
        presentation.current = 'waitingForLayout';
        return;
      }
      const alreadyVisible = presentation.current === 'visible';
      presentation.current = 'visible';
      const target =
        measured &&
        openPositionIndex(sheet, measured.offsets.length, (value) =>
          indexOfDetent(measured, value)
        );
      // Gorhom can finish an interrupted hide at the original slot without
      // emitting onChange. Observe that specific destination until it is reached.
      const restoring =
        sheet.restoreIndex !== undefined || sheet.restoreDetent !== undefined;
      restoreTarget.current =
        restoring && measured
          ? (target ?? measured.offsets.length - 1)
          : undefined;
      if (target === undefined) gorhomRef.current?.expand();
      else {
        gorhomRef.current?.snapToIndex(target);
        // A switch and back in the same frame can skip the hide. Gorhom
        // does not emit onChange when asked to snap to its current index.
        if (
          alreadyVisible &&
          sheet.restoreIndex !== undefined &&
          contextAnimatedIndex.get() === target
        ) {
          handleOpened();
        }
      }
    });
    const onReady = useStableCallback(() => {
      if (presentation.current === 'waitingForLayout') expand();
    });
    const readVisible = () => {
      const measured = positions.current?.();
      const visible = contextAnimatedIndex.get();
      if (!measured || !Number.isFinite(visible) || visible <= -1)
        return undefined;
      const index = Math.min(
        measured.offsets.length - 1,
        Math.max(0, Math.round(visible))
      );
      return { index: index + 1, detent: detentAt(measured, index) };
    };
    const finishRestore = useStableCallback((index: number) => {
      if (index !== restoreTarget.current) return;
      restoreTarget.current = undefined;
      handleOpened();
    });
    useImperativeHandle(ref, () => ({
      expand,
      close: () => {
        restoreTarget.current = undefined;
        if (
          presentation.current === 'closed' ||
          presentation.current === 'waitingForLayout'
        ) {
          presentation.current = 'closed';
          handleClosed();
        } else {
          presentation.current = 'closing';
          gorhomRef.current?.close();
        }
      },
      getVisibleIndex: () => readVisible()?.index,
      getVisiblePosition: () => {
        const visible = readVisible();
        return visible?.detent === undefined
          ? undefined
          : { index: visible.index, detent: visible.detent };
      },
    }));

    useAnimatedReaction(
      () => contextAnimatedIndex.value,
      (value, prev) => {
        externalAnimatedIndex?.set(value);
        // gorhom can drop its onChange under rapid open/close interruptions
        // (e.g. switch then immediate dismiss), leaving the sheet stuck mid-open.
        // The animated index is the reliable signal: report opened when it
        // crosses into an open snap point (idempotent via the status guard).
        if (value >= 0 && Number.isInteger(value) && value !== prev) {
          scheduleOnRN(finishRestore, value);
        }
        if (typeof prev === 'number' && prev < 0 && value >= 0) {
          scheduleOnRN(handleOpened);
        }
      }
    );

    useBackHandler(id, handleDismiss);

    const wrappedOnAnimate: BottomSheetProps['onAnimate'] = (
      fromIndex,
      toIndex,
      fromPosition,
      toPosition
    ) => {
      // toIndex === -1 means gorhom is animating toward closed state
      if (toIndex === -1) {
        handleDismiss();
      }
      onAnimate?.(fromIndex, toIndex, fromPosition, toPosition);
    };

    const wrappedOnChange: BottomSheetProps['onChange'] = (
      index,
      position,
      type
    ) => {
      if (index >= 0) {
        handleOpened();
      }
      onChange?.(index, position, type);
    };

    const wrappedOnClose = () => {
      onClose?.();
      const status = useBottomSheetStore.getState().sheetsById[id]?.status;
      // A late close from the switch must not remove a restoring parent.
      if (status === 'opening') return;
      presentation.current = 'closed';
      handleClosed();
    };

    const config = useBottomSheetSpringConfigs({
      stiffness: 400,
      damping: 80,
      mass: 0.7,
    });

    return (
      <BottomSheetOriginal
        animationConfigs={config}
        ref={gorhomRef}
        {...props}
        index={mountIndex}
        animatedIndex={contextAnimatedIndex}
        onChange={wrappedOnChange}
        onClose={wrappedOnClose}
        onAnimate={wrappedOnAnimate}
        backdropComponent={backdropComponent}
        enablePanDownToClose={preventDismiss ? false : enablePanDownToClose}
      >
        <GorhomPositionReader
          noHandle={props.handleComponent === null}
          readerRef={positions}
          snapPoints={props.snapPoints}
          onReady={onReady}
        />
        {children}
      </BottomSheetOriginal>
    );
  }
);

GorhomSheetAdapter.displayName = 'GorhomSheetAdapter';
