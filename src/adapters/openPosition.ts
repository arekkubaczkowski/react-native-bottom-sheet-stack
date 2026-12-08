import type { BottomSheetState, SheetDetent } from '../store/types';

/** Translate the manager's one-based open index to the adapter's zero-based list. */
export function openPositionIndex(
  sheet: BottomSheetState | undefined,
  count: number,
  findDetent: (value: SheetDetent) => number
): number | undefined {
  const restoring =
    sheet?.restoreDetent !== undefined || sheet?.restoreIndex !== undefined;
  const detent = restoring ? sheet?.restoreDetent : sheet?.initialDetent;
  if (detent !== undefined) {
    const found = findDetent(detent);
    if (found >= 0 && found < count) return found;
  }
  const index = restoring ? sheet?.restoreIndex : sheet?.initialIndex;
  return index !== undefined &&
    Number.isInteger(index) &&
    index >= 1 &&
    index <= count
    ? index - 1
    : undefined;
}
