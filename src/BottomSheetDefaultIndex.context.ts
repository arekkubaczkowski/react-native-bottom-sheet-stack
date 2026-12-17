import { createContext, useContext, useState } from 'react';

import { useBottomSheetStore } from './store';

interface BottomSheetDefaultIndexContextValue {
  defaultIndex: number;
}

export const BottomSheetDefaultIndexContext =
  createContext<BottomSheetDefaultIndexContextValue | null>(null);

export function useBottomSheetDefaultIndex(id: string): number {
  const context = useContext(BottomSheetDefaultIndexContext);
  // A switch mounts its content first. Only the coordinator may start the
  // incoming animation, once it can also drive the outgoing adapter.
  const [mountIndex] = useState(() => {
    const sheet = useBottomSheetStore.getState().sheetsById[id];
    return sheet?.switchParentId !== undefined
      ? -1
      : (context?.defaultIndex ?? 0);
  });
  return mountIndex;
}
