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

// Same configured height, even if it is at a different index in the editor.
editor.open({ initialDetent: ({ parentDetent }) => parentDetent ?? '50%' });

// A fixed index in the editor. SWM's first open position is 1.
editor.open({ initialIndex: 1 });
```

Both hooks accept one position option per open. The callback runs synchronously once after acceptance, before the stack changes. Its optional fields are `parentId`, `parentIndex`, and `parentDetent`. The current open top of the destination stack supplies the position even when the opener was created lower on that stack. Root opens and stale, closing or foreign sources have no parent context. Adapters may omit position reporting.

An explicit position option owns the position for this call. Returning `undefined` uses the child's opening configuration, even if a provider supplies a position. The provider can still supply an omitted mode. On a fresh persistent open the callback runs again. Subsequent gestures and switch restoration are independent of this opening hint.

In the example app, open **Software Mansion Sheet → Detents**. The parent has two open positions (50% and 100%). The preview adds a 25% position at the start:

| Parent position | Match index | Match height |
| --- | --- | --- |
| 1 (50%) | 1 (25%) | 2 (50%) |
| 2 (100%) | 2 (50%) | 3 (100%) |

Drag the preview to a different position and tap **Back to detents** to return to the parent at its previous position.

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
- `parentDetent` is optional. SWM reports a configured detent value such as `'50%'`, `'100%'`, a number in layout units, or `'content'`. During a drag it samples the nearest open detent. Adapters can omit position reporting.
- `target` is the inline or portal open payload. Persistent sheets open as portals.
- Both open hooks accept `mode` and `initialDetent`. Each explicit option wins independently. For example, `open({ mode: 'push' })` on a portal control can still inherit a detent. Providing both options skips the resolver.
- An omitted mode defaults to `push`. Without a detent hint the target uses its own opening configuration. Root opens, stale or foreign sources, and a closing top skip resolution. The store rejects duplicate or busy opens before calling the resolver.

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
