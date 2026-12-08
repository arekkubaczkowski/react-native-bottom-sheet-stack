---
sidebar_position: 4
---

# Navigation Modes

The library supports three navigation modes for managing bottom sheet stacks:

| Mode | Description |
|------|-------------|
| `push` | Stack a new sheet on top. Previous sheet remains visible underneath. |
| `switch` | Hide current sheet and show new one. Previous sheet is restored when new one closes. |
| `replace` | Close current sheet and open new one. Previous sheet is removed from stack. |

## Push Mode

Push stacks sheets on top of each other. Each sheet remains in the stack until explicitly closed.

```tsx
open(<SheetA />, { mode: 'push' });
// Stack: [SheetA]

open(<SheetB />, { mode: 'push' });
// Stack: [SheetA, SheetB]

// Close SheetB -> Stack: [SheetA]
```

## Switch Mode

Switch hides the current sheet and shows the new one. When the new sheet is closed, the previous sheet is restored.

```tsx
open(<SheetA />, { mode: 'push' });
// Stack: [SheetA (visible)]

open(<SheetB />, { mode: 'switch' });
// Stack: [SheetA (hidden), SheetB (visible)]

// Close SheetB -> SheetA becomes visible again
```

## Replace Mode

Replace closes the current sheet entirely and opens a new one in its place.

```tsx
open(<SheetA />, { mode: 'push' });
// Stack: [SheetA]

open(<SheetB />, { mode: 'replace' });
// Stack: [SheetB] (SheetA is removed)
```

## Set the opening position per call

```tsx
// Same position in the detent list, even if the two sheets use different heights.
open(<Editor />, { initialIndex: ({ parentIndex }) => parentIndex });

// Same configured value, even if it is at a different index in the editor.
editor.open({ initialDetent: ({ parentDetent }) => parentDetent ?? '50%' });

// A fixed index in the editor. The first open position is 1.
editor.open({ initialIndex: 1 });
```

Both hooks accept one position option per open. The callback runs synchronously once after acceptance, before the stack changes. Its optional fields are `parentId`, `parentIndex`, and `parentDetent`. The current open top of the destination stack supplies the position even when the opener was created lower on that stack. Root opens and stale, closing or foreign sources have no parent context. Adapters may omit position reporting.

An explicit position option owns the position for this call. Returning `undefined` uses the child's opening configuration, even if a provider supplies a position. The provider can still supply an omitted mode. On a fresh persistent open the callback runs again. Subsequent gestures and switch restoration are independent of this opening hint.

Manager indices start at **1** and count only open positions. Each adapter keeps its own configuration props.

| Adapter | Open positions | What a detent value means |
| --- | --- | --- |
| Software Mansion | Open entries in `detents`, after the closed entry at index 0 | A configured percentage, height in layout units or `'content'` |
| Gorhom | Effective snap points, including the sorted point inserted by dynamic sizing | A configured percentage or height in layout units. Gorhom 5.2+ also identifies its content-sized point as `'content'` when it has no matching configured value. |
| Actions Sheet | Native snap indices 0, 1, … map to manager indices 1, 2, … | `snapPoints={[50, 100]}` exposes `'50%'` and `'100%'` of the sheet’s **content**. The native library appends 100 when omitted. |
| Modal adapters | A single presentation, with no snap points | These adapters ignore position hints. |

Percentages use each adapter’s own reference height. Use an index to copy a slot, or a detent to copy a configured value. A missing value or out-of-range index falls back to the target’s opening configuration. When a switch returns, the parent first tries its saved value, then its saved index if that slot still exists.

In the example app, open **Software Mansion Sheet → Detents**. The parent has two open positions (50% and 100%). The preview adds a 25% position at the start:

| Parent position | Match index | Match height |
| --- | --- | --- |
| 1 (50%) | 1 (25%) | 2 (50%) |
| 2 (100%) | 2 (50%) | 3 (100%) |

Drag the preview to a different position and tap **Back to detents** to return to the parent at its previous position. Choose **Switch to Gorhom at this index** to repeat the transition across adapters. The Gorhom preview can switch to Actions Sheet using the configured value.

## Nested opens

Use the provider’s optional `resolveNestedOpen` callback to choose a transition when one sheet opens another. For example, an editor with half-height and full-height detents can open at the height the user dragged the current sheet to. A fixed-height confirmation can simply stack on top.

```tsx
import type { ResolveNestedOpen } from 'react-native-bottom-sheet-stack';

const resolveNestedOpen: ResolveNestedOpen = ({ target, parentDetent }) => {
  if (target.id === 'confirmation') return { mode: 'push' };
  if (target.id === 'editor') {
    return { mode: 'switch', initialDetent: parentDetent };
  }
  return undefined;
};

<BottomSheetManagerProvider id="main" resolveNestedOpen={resolveNestedOpen}>
  {children}
</BottomSheetManagerProvider>
```

- `parentId` identifies the open sheet at the top of the destination group when `open()` runs. A callback created further down the stack can open a child from a nested menu.
- `parentIndex` and `parentDetent` are optional. To inherit the open slot across the whole group, use `resolveNestedOpen={({ parentIndex }) => ({ initialIndex: parentIndex })}`. An adapter can report an index alone when it cannot identify a configured value.
- `target` is the inline or portal open payload. Persistent sheets open as portals.
- Both open hooks accept `mode` and either `initialIndex` or `initialDetent`. Each explicit option wins independently. For example, `open({ mode: 'push' })` on a portal control can still inherit a detent. Providing both options skips the resolver.
- An omitted mode defaults to `push`. Without a position hint the target uses its own opening configuration. Root opens, stale or foreign sources, and a closing top skip resolution. The store rejects duplicate or busy opens before calling the resolver.

The SWM child matches the value against its own detents. See [SWM opening position](/built-in-adapters/swmansion#opening-position) for prop precedence and switch restoration.

## Usage Example

```tsx
function NavigationExample() {
  const { open } = useBottomSheetManager();

  return (
    <View>
      <Button
        title="Push Sheet"
        onPress={() => open(<MySheet />, { mode: 'push' })}
      />
      <Button
        title="Switch Sheet"
        onPress={() => open(<MySheet />, { mode: 'switch' })}
      />
      <Button
        title="Replace Sheet"
        onPress={() => open(<MySheet />, { mode: 'replace' })}
      />
    </View>
  );
}
```
