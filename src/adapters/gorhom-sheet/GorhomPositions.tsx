import { useImperativeHandle, type RefObject } from 'react';
import {
  useBottomSheetInternal,
  type BottomSheetProps,
} from '@gorhom/bottom-sheet';
import { useAnimatedReaction } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { SheetDetent } from '../../store';

export interface GorhomPositions {
  offsets: readonly number[];
  height: number;
  dynamicIndex?: number;
  points: readonly (string | number)[];
}

function offset(value: number | string, height: number) {
  const size =
    typeof value === 'number' ? value : (parseFloat(value) * height) / 100;
  return Math.max(0, height - size);
}

export function detentAt(
  { offsets, height, dynamicIndex, points }: GorhomPositions,
  index: number
): SheetDetent | undefined {
  const matches = points.filter(
    (value) => offset(value, height) === offsets[index]
  );
  if (matches.length > 1) return undefined;
  const match = matches[0];
  if (typeof match === 'number') return match;
  if (match?.endsWith('%')) return match as `${number}%`;
  return index === dynamicIndex ? 'content' : undefined;
}

export function indexOfDetent(
  { offsets, height, dynamicIndex, points }: GorhomPositions,
  value: SheetDetent
) {
  if (value === 'content') return dynamicIndex ?? -1;
  return points.includes(value) ? offsets.indexOf(offset(value, height)) : -1;
}

/** Gorhom v5.0 and v5.1 expose layout through separate shared values. */
interface LegacyLayout {
  animatedSnapPoints: { get(): number[] };
  animatedHandleHeight: { get(): number };
  animatedContainerHeight: { get(): number };
}

export function GorhomPositionReader({
  readerRef,
  snapPoints,
  noHandle,
  onReady,
}: {
  readerRef: RefObject<(() => GorhomPositions | undefined) | null>;
  snapPoints: BottomSheetProps['snapPoints'];
  noHandle: boolean;
  onReady: () => void;
}) {
  const internal = useBottomSheetInternal();
  const state = internal.animatedDetentsState;
  const layoutState = internal.animatedLayoutState;
  const legacy = internal as unknown as Partial<LegacyLayout>;
  const oldPoints = legacy.animatedSnapPoints;
  const oldHeight = legacy.animatedContainerHeight;
  const oldHandle = legacy.animatedHandleHeight;
  const readLayout = () => {
    'worklet';
    const measured = state?.get();
    const layout = layoutState?.get();
    const offsets = measured?.detents ?? oldPoints?.get();
    const height = layout?.containerHeight ?? oldHeight?.get() ?? -1;
    const handle = layout?.handleHeight ?? oldHandle?.get() ?? -1;
    if (
      height <= 0 ||
      !offsets?.length ||
      offsets[0]! < 0 ||
      (!noHandle && handle < 0)
    ) {
      return undefined;
    }
    return { offsets, height, dynamicIndex: measured?.dynamicDetentIndex };
  };
  useImperativeHandle(readerRef, () => () => {
    const layout = readLayout();
    if (!layout) return undefined;
    const points = Array.isArray(snapPoints)
      ? snapPoints
      : (snapPoints?.get() ?? []);
    return { ...layout, points };
  });
  useAnimatedReaction(
    () => readLayout() !== undefined,
    (isReady, previous) => {
      if (isReady && !previous) scheduleOnRN(onReady);
    }
  );
  return null;
}
