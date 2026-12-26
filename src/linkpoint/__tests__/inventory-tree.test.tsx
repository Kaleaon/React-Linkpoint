import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { app } from '../app';
import { slBridge } from '../sl-bridge';
import { InventoryTree } from '../../components/InventoryTree';
import { AppProvider } from '../../context/AppContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { host: HTMLElement; root: Root } | null = null;

async function mount(props: any = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(InventoryTree, props));
  });
  mounted = { host, root };
  return host;
}

const buttonByText = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll('button')].find((b) => (b.textContent || '').trim().includes(text)) as
    HTMLButtonElement | undefined;

const click = async (el: Element | null | undefined) => {
  await act(async () => {
    (el as HTMLElement)?.click();
  });
};

describe('InventoryTree Accessibility & Single-Pointer Movement', () => {
  beforeEach(() => {
    // Set up test inventory state
    app.inventory.folders.clear();
    app.inventory.items.clear();

    const rootFolder = {
      id: 'root-id',
      name: 'My Inventory',
      type: 'folder',
      parent: null,
      children: ['folder-clothes', 'folder-objects', 'item-note'],
    };

    const folderClothes = {
      id: 'folder-clothes',
      name: 'Clothing',
      type: 'folder',
      parent: 'root-id',
      children: ['item-shirt', 'item-pants'],
    };

    const folderObjects = {
      id: 'folder-objects',
      name: 'Objects',
      type: 'folder',
      parent: 'root-id',
      children: [],
    };

    const itemShirt = {
      id: 'item-shirt',
      name: 'Blue Shirt',
      type: 'item',
      parent: 'folder-clothes',
    };

    const itemPants = {
      id: 'item-pants',
      name: 'Black Pants',
      type: 'item',
      parent: 'folder-clothes',
    };

    const itemNote = {
      id: 'item-note',
      name: 'Welcome Notecard',
      type: 'item',
      parent: 'root-id',
    };

    app.inventory.rootFolder = rootFolder;
    app.inventory.folders.set('root-id', rootFolder);
    app.inventory.folders.set('folder-clothes', folderClothes);
    app.inventory.folders.set('folder-objects', folderObjects);
    app.inventory.items.set('item-shirt', itemShirt);
    app.inventory.items.set('item-pants', itemPants);
    app.inventory.items.set('item-note', itemNote);
  });

  afterEach(async () => {
    if (mounted) {
      await act(async () => {
        mounted!.root.unmount();
      });
      mounted.host.remove();
      mounted = null;
    }
    vi.restoreAllMocks();
  });

  it('renders ARIA tree container with role="tree"', async () => {
    const host = await mount();
    const tree = host.querySelector('[role="tree"]');
    expect(tree).not.toBeNull();
    expect(tree?.getAttribute('aria-label')).toBe('Inventory Tree');
  });

  it('renders nodes with role="treeitem", aria-expanded, aria-selected, and aria-labelledby', async () => {
    const host = await mount({ selectedId: 'folder-clothes' });
    const treeItems = host.querySelectorAll('[role="treeitem"]');
    expect(treeItems.length).toBeGreaterThan(0);

    const rootNode = host.querySelector('#inventory-node-root-id');
    expect(rootNode).not.toBeNull();

    // Root folder should have aria-expanded="true" (expanded by default)
    expect(rootNode?.getAttribute('aria-expanded')).toBe('true');

    // Label element ID check
    const labelId = rootNode?.getAttribute('aria-labelledby');
    expect(labelId).toBe('inventory-label-root-id');
    const labelEl = host.querySelector(`#${labelId}`);
    expect(labelEl?.textContent).toBe('My Inventory');

    // Selected node should have aria-selected="true"
    const clothesNode = host.querySelector('#inventory-node-folder-clothes');
    expect(clothesNode?.getAttribute('aria-selected')).toBe('true');
  });

  it('toggles aria-expanded when a folder expand button is clicked', async () => {
    const host = await mount();
    const clothesNode = host.querySelector('#inventory-node-folder-clothes');
    expect(clothesNode?.getAttribute('aria-expanded')).toBe('false');

    // Expand button is rendered as a sibling of role="treeitem", not nested inside it
    expect(clothesNode?.querySelector('button[aria-label="Expand Clothing"]')).toBeNull();
    const expandBtn = clothesNode?.parentElement?.querySelector(
      'button[aria-label="Expand Clothing"]',
    );
    expect(expandBtn).not.toBeNull();

    await click(expandBtn);

    expect(clothesNode?.getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('Blue Shirt');
    expect(host.textContent).toContain('Black Pants');
  });

  it('provides single-pointer Move Up and Move Down buttons in context menu and updates order', async () => {
    const host = await mount();

    // Action button for Clothing folder
    const actionBtn = host.querySelector('button[aria-label="Actions for Clothing"]');
    expect(actionBtn).not.toBeNull();

    await click(actionBtn);

    // Context menu should show Move Up, Move Down, Move to Folder
    const menu = host.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();

    const moveDownBtn = buttonByText(host, 'Move Down');
    expect(moveDownBtn).not.toBeNull();

    // Click Move Down for Clothing
    await click(moveDownBtn);

    // Check rootFolder children order: Clothing ('folder-clothes') should now be after Objects ('folder-objects')
    const rootFolder = app.inventory.folders.get('root-id');
    expect(rootFolder.children).toEqual(['folder-objects', 'folder-clothes', 'item-note']);

    // Check status announcement region
    const statusRegion = host.querySelector('[role="status"]');
    expect(statusRegion?.textContent).toContain('Moved Clothing down');
  });

  it('provides single-pointer Move to Folder option and moves item to target folder', async () => {
    const moveSpy = vi
      .spyOn(slBridge, 'moveInventoryItem')
      .mockResolvedValue({ success: true, itemId: 'item-note', targetFolderId: 'folder-objects' });
    (slBridge as any).connected = true;

    const host = await mount();

    // Open context menu for Welcome Notecard
    const actionBtn = host.querySelector('button[aria-label="Actions for Welcome Notecard"]');
    expect(actionBtn).not.toBeNull();
    await click(actionBtn);

    const moveToFolderBtn = buttonByText(host, 'Move to Folder');
    expect(moveToFolderBtn).not.toBeNull();
    await click(moveToFolderBtn);

    // Target Folder Dialog should open
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Select target folder for Welcome Notecard');

    const select = dialog?.querySelector('select') as HTMLSelectElement;
    expect(select).not.toBeNull();

    // Select Objects folder as destination
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(select, 'folder-objects');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const confirmBtn = buttonByText(dialog as HTMLElement, 'Move to Folder');
    expect(confirmBtn).not.toBeNull();
    await click(confirmBtn);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(moveSpy).toHaveBeenCalledWith('item-note', 'folder-objects');

    // Check item-note was moved into folder-objects
    const itemNote = app.inventory.items.get('item-note');
    expect(itemNote.parent).toBe('folder-objects');

    const objectsFolder = app.inventory.folders.get('folder-objects');
    expect(objectsFolder.children).toContain('item-note');

    const rootFolder = app.inventory.folders.get('root-id');
    expect(rootFolder.children).not.toContain('item-note');

    // Live region check
    const statusRegion = host.querySelector('[role="status"]');
    expect(statusRegion?.textContent).toContain('Moved Welcome Notecard to folder Objects');

    (slBridge as any).connected = false;
  });

  it('applies theme tokens from ThemeProvider to InventoryTree container, rows, icons, and menus', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        createElement(
          AppProvider,
          null,
          createElement(
            ThemeProvider,
            null,
            createElement(InventoryTree, { rootFolderId: 'root-id', selectedId: 'folder-clothes' }),
          ),
        ),
      );
    });

    const container = host.querySelector('.inventory-tree-container') as HTMLElement;
    expect(container).not.toBeNull();
    expect(container.style.backgroundColor).toBeTruthy();

    const selectedRow = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;
    expect(selectedRow).not.toBeNull();
    expect(selectedRow.style.backgroundColor).toBeTruthy();

    // Open context menu to check popover theme tokens (sibling trigger outside role="treeitem")
    const actionBtn = selectedRow.parentElement?.querySelector(
      'button[aria-label="Actions for Clothing"]',
    ) as HTMLButtonElement;
    expect(actionBtn).not.toBeNull();
    await click(actionBtn);

    const menu = host.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.style.backgroundColor).toBeTruthy();
    expect(menu.style.border).toBeTruthy();

    await act(async () => {
      root.unmount();
    });
    document.body.removeChild(host);
  });

  it('manages roving tabindex assigning tabIndex=0 to selected node or first node when unselected', async () => {
    // Unselected tree: first node (root-id) gets tabIndex=0, others get -1
    const hostUnselected = await mount();
    const rootNode = hostUnselected.querySelector('#inventory-node-root-id');
    const clothesNode = hostUnselected.querySelector('#inventory-node-folder-clothes');
    const objectsNode = hostUnselected.querySelector('#inventory-node-folder-objects');

    expect(rootNode?.getAttribute('tabindex')).toBe('0');
    expect(clothesNode?.getAttribute('tabindex')).toBe('-1');
    expect(objectsNode?.getAttribute('tabindex')).toBe('-1');

    // Clean up
    if (mounted) {
      await act(async () => {
        mounted!.root.unmount();
      });
      mounted.host.remove();
      mounted = null;
    }

    // Selected tree: selected node gets tabIndex=0
    const hostSelected = await mount({ selectedId: 'folder-clothes' });
    const selRootNode = hostSelected.querySelector('#inventory-node-root-id');
    const selClothesNode = hostSelected.querySelector('#inventory-node-folder-clothes');

    expect(selRootNode?.getAttribute('tabindex')).toBe('-1');
    expect(selClothesNode?.getAttribute('tabindex')).toBe('0');
  });

  it('navigates through visible items using ArrowDown and ArrowUp', async () => {
    const host = await mount();
    const rootNode = host.querySelector('#inventory-node-root-id') as HTMLElement;
    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;
    const objectsNode = host.querySelector('#inventory-node-folder-objects') as HTMLElement;

    expect(rootNode.getAttribute('tabindex')).toBe('0');

    // Press ArrowDown from root node
    await act(async () => {
      rootNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });

    expect(rootNode.getAttribute('tabindex')).toBe('-1');
    expect(clothesNode.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(clothesNode);

    // Press ArrowDown to next item
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });

    expect(clothesNode.getAttribute('tabindex')).toBe('-1');
    expect(objectsNode.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(objectsNode);

    // Press ArrowUp back to clothes node
    await act(async () => {
      objectsNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });

    expect(objectsNode.getAttribute('tabindex')).toBe('-1');
    expect(clothesNode.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(clothesNode);
  });

  it('navigates to first and last items using Home and End keys', async () => {
    const host = await mount();
    const rootNode = host.querySelector('#inventory-node-root-id') as HTMLElement;
    const noteNode = host.querySelector('#inventory-node-item-note') as HTMLElement;

    // Press End from root
    await act(async () => {
      rootNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });

    expect(noteNode.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(noteNode);

    // Press Home to return to root
    await act(async () => {
      noteNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });

    expect(rootNode.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(rootNode);
  });

  it('expands/collapses folders and jumps to parent using ArrowRight and ArrowLeft', async () => {
    const host = await mount();
    const rootNode = host.querySelector('#inventory-node-root-id') as HTMLElement;
    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;

    // Move to Clothing folder
    await act(async () => {
      rootNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(clothesNode.getAttribute('aria-expanded')).toBe('false');

    // Press ArrowRight to expand Clothing folder
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    expect(clothesNode.getAttribute('aria-expanded')).toBe('true');
    const statusRegion = host.querySelector('[role="status"]');
    expect(statusRegion?.textContent).toContain('Expanded Clothing');

    // Verify children are now visible
    const shirtNode = host.querySelector('#inventory-node-item-shirt') as HTMLElement;
    expect(shirtNode).not.toBeNull();

    // ArrowDown into shirt node
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(shirtNode);

    // ArrowLeft on leaf node jumps to parent folder (Clothing)
    await act(async () => {
      shirtNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(document.activeElement).toBe(clothesNode);
    expect(clothesNode.getAttribute('tabindex')).toBe('0');

    // ArrowLeft on expanded folder collapses it
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(clothesNode.getAttribute('aria-expanded')).toBe('false');
    expect(statusRegion?.textContent).toContain('Collapsed Clothing');
  });

  it('selects and toggles folder expansion on Enter and Space', async () => {
    const onSelect = vi.fn();
    const host = await mount({ onSelect });
    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;

    expect(clothesNode.getAttribute('aria-expanded')).toBe('false');

    // Press Enter on Clothing folder
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'folder-clothes' }));
    expect(clothesNode.getAttribute('aria-expanded')).toBe('true');

    // Press Space on Clothing folder
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });

    expect(clothesNode.getAttribute('aria-expanded')).toBe('false');
  });

  it('supports action menu keyboard focus isolation and escape dismissal without breaking roving state', async () => {
    const host = await mount();
    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;

    // Move roving focus to clothesNode
    await act(async () => {
      clothesNode.focus();
    });
    expect(clothesNode.getAttribute('tabindex')).toBe('0');

    // Open action menu via shortcut Shift+F10
    await act(async () => {
      clothesNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
      );
    });

    const menu = host.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();

    const menuItems = host.querySelectorAll('[role="menuitem"]');
    expect(menuItems.length).toBe(5);

    // First item receives focus on menu open
    expect(document.activeElement).toBe(menuItems[0]);

    // ArrowDown navigates menu items
    await act(async () => {
      menuItems[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(menuItems[1]);

    // Escape closes menu and restores focus to clothesNode
    await act(async () => {
      menuItems[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(clothesNode);
    expect(clothesNode.getAttribute('tabindex')).toBe('0');
  });

  it('keeps role="treeitem" free of nested interactive controls and exposes menu ARIA state on sibling trigger', async () => {
    const host = await mount();

    const assertNoNestedInteractive = () => {
      const treeItems = host.querySelectorAll('[role="treeitem"]');
      expect(treeItems.length).toBeGreaterThan(0);
      treeItems.forEach((item) => {
        const nested = item.querySelectorAll(
          'button, a[href], input, select, textarea, [role="menu"], [role="menuitem"]',
        );
        expect(nested.length).toBe(0);
      });
    };

    assertNoNestedInteractive();

    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;
    const actionBtn = clothesNode.parentElement?.querySelector(
      'button[aria-label="Actions for Clothing"]',
    ) as HTMLButtonElement;
    expect(actionBtn).not.toBeNull();
    expect(actionBtn.getAttribute('tabindex')).toBe('-1');
    expect(actionBtn.getAttribute('aria-haspopup')).toBe('menu');
    expect(actionBtn.getAttribute('aria-expanded')).toBe('false');
    expect(actionBtn.getAttribute('aria-controls')).toBeNull();

    await click(actionBtn);

    const menu = host.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.id).toBe('inventory-menu-folder-clothes');
    expect(actionBtn.getAttribute('aria-expanded')).toBe('true');
    expect(actionBtn.getAttribute('aria-controls')).toBe(menu.id);
    assertNoNestedInteractive();

    // Scrolling the tree closes the open menu and restores focus to the mounted treeitem
    const container = host.querySelector('.inventory-tree-container') as HTMLElement;
    await act(async () => {
      container.dispatchEvent(new Event('scroll'));
    });

    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(actionBtn.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(clothesNode);
  });

  it('supports keyboard multi-selection with Space, Ctrl+Space, Shift+Space, and Shift+Arrow keys', async () => {
    const onSelectionChange = vi.fn();
    const host = await mount({ onSelectionChange });

    // Expand Clothing folder so Blue Shirt and Black Pants are visible alongside Welcome Notecard
    const expandBtn = host.querySelector('button[aria-label="Expand Clothing"]');
    await click(expandBtn);

    const shirtNode = host.querySelector('#inventory-node-item-shirt') as HTMLElement;
    const pantsNode = host.querySelector('#inventory-node-item-pants') as HTMLElement;
    const noteNode = host.querySelector('#inventory-node-item-note') as HTMLElement;
    expect(shirtNode).not.toBeNull();
    expect(pantsNode).not.toBeNull();
    expect(noteNode).not.toBeNull();

    // 1. Plain Space selects Blue Shirt and sets anchor
    await act(async () => {
      shirtNode.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');
    expect(pantsNode.getAttribute('aria-selected')).toBe('false');
    expect(onSelectionChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'item-shirt' }),
    ]);

    // 2. Ctrl+Space adds Welcome Notecard to multi-selection
    await act(async () => {
      noteNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }),
      );
    });
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');
    expect(noteNode.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-testid="inventory-multi-select-bar"]')).not.toBeNull();
    expect(onSelectionChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'item-shirt' }),
      expect.objectContaining({ id: 'item-note' }),
    ]);

    // 3. Ctrl+Space again deselects Welcome Notecard
    await act(async () => {
      noteNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }),
      );
    });
    expect(noteNode.getAttribute('aria-selected')).toBe('false');
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');

    // 4. Shift+Space from Blue Shirt anchor to Welcome Notecard selects contiguous non-folder items
    await act(async () => {
      shirtNode.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    await act(async () => {
      noteNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }),
      );
    });
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');
    expect(pantsNode.getAttribute('aria-selected')).toBe('true');
    expect(noteNode.getAttribute('aria-selected')).toBe('true');

    // 5. Shift+ArrowDown from Blue Shirt selects Blue Shirt + Black Pants
    await act(async () => {
      shirtNode.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    await act(async () => {
      shirtNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(pantsNode);
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');
    expect(pantsNode.getAttribute('aria-selected')).toBe('true');

    // 6. Shift+ArrowUp from Black Pants contracts back to Blue Shirt
    await act(async () => {
      pantsNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(shirtNode);
    expect(shirtNode.getAttribute('aria-selected')).toBe('true');
    expect(pantsNode.getAttribute('aria-selected')).toBe('false');
  });

  it('activates leaf items on Enter matching double-click without activating folders', async () => {
    const onItemActivate = vi.fn();
    const host = await mount({ onItemActivate });

    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;
    const noteNode = host.querySelector('#inventory-node-item-note') as HTMLElement;

    // Enter on folder expands it and does not invoke onItemActivate
    await act(async () => {
      clothesNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(clothesNode.getAttribute('aria-expanded')).toBe('true');
    expect(onItemActivate).not.toHaveBeenCalled();

    // Enter on leaf item invokes onItemActivate
    await act(async () => {
      noteNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onItemActivate).toHaveBeenCalledTimes(1);
    expect(onItemActivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'item-note' }));
  });

  it('enforces 24px and 44px TouchTarget sizing and FocusRing indicators on tree controls and modals', async () => {
    // Add a Trash folder with a child item so Empty Trash and Delete Permanently modals can be verified
    const rootFolder = app.inventory.folders.get('root-id');
    const trashFolder = {
      id: 'folder-trash',
      name: 'Trash',
      type: 'folder',
      folderType: 14,
      parent: 'root-id',
      children: ['item-trash-old'],
    };
    const trashItem = {
      id: 'item-trash-old',
      name: 'Old Item',
      type: 'item',
      parent: 'folder-trash',
    };
    rootFolder.children.push('folder-trash');
    app.inventory.folders.set('folder-trash', trashFolder);
    app.inventory.items.set('item-trash-old', trashItem);

    const host = await mount();

    // 1. Row expand & action controls meet 24x24px TouchTarget minimum
    const expandBtn = host.querySelector(
      'button[aria-label="Expand Clothing"]',
    ) as HTMLButtonElement;
    const actionBtn = host.querySelector(
      'button[aria-label="Actions for Clothing"]',
    ) as HTMLButtonElement;
    expect(expandBtn.classList.contains('touch-target')).toBe(true);
    expect(parseInt(expandBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(expandBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);
    expect(actionBtn.classList.contains('touch-target')).toBe(true);
    expect(parseInt(actionBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
    expect(parseInt(actionBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);

    // 2. FocusRing applies focus indicator on treeitem focus
    const clothesNode = host.querySelector('#inventory-node-folder-clothes') as HTMLElement;
    await act(async () => {
      clothesNode.focus();
    });
    expect(clothesNode.getAttribute('data-focused')).toBe('true');
    expect(clothesNode.style.outline).toContain('2px solid');

    // 3. Multi-selection bar buttons meet 24x24px TouchTarget minimum
    await click(expandBtn);
    const shirtNode = host.querySelector('#inventory-node-item-shirt') as HTMLElement;
    const pantsNode = host.querySelector('#inventory-node-item-pants') as HTMLElement;
    await act(async () => {
      shirtNode.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });
    await act(async () => {
      pantsNode.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }),
      );
    });
    const multiBar = host.querySelector(
      '[data-testid="inventory-multi-select-bar"]',
    ) as HTMLElement;
    expect(multiBar).not.toBeNull();
    const multiButtons = Array.from(multiBar.querySelectorAll('button'));
    expect(multiButtons.length).toBe(2);
    for (const btn of multiButtons) {
      expect(btn.classList.contains('touch-target')).toBe(true);
      expect(parseInt(btn.style.minWidth, 10)).toBeGreaterThanOrEqual(24);
      expect(parseInt(btn.style.minHeight, 10)).toBeGreaterThanOrEqual(24);
    }

    // 4. Move Item modal close button meets 44x44px enhanced TouchTarget minimum
    await click(host.querySelector('button[aria-label="Actions for Welcome Notecard"]'));
    await click(buttonByText(host, 'Move to Folder'));
    const moveCloseBtn = host.querySelector(
      '[role="dialog"] button[aria-label="Close dialog"]',
    ) as HTMLButtonElement;
    expect(moveCloseBtn).not.toBeNull();
    expect(moveCloseBtn.classList.contains('touch-target')).toBe(true);
    expect(parseInt(moveCloseBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(44);
    expect(parseInt(moveCloseBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    await click(moveCloseBtn);

    // 5. Empty Trash modal close button meets 44x44px enhanced TouchTarget minimum
    await click(host.querySelector('button[aria-label="Actions for Trash"]'));
    await click(buttonByText(host, 'Empty Trash'));
    const emptyTrashCloseBtn = host.querySelector(
      '[role="dialog"] button[aria-label="Close dialog"]',
    ) as HTMLButtonElement;
    expect(emptyTrashCloseBtn).not.toBeNull();
    expect(emptyTrashCloseBtn.classList.contains('touch-target')).toBe(true);
    expect(parseInt(emptyTrashCloseBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(44);
    expect(parseInt(emptyTrashCloseBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    await click(emptyTrashCloseBtn);

    // 6. Delete Permanently modal close button meets 44x44px enhanced TouchTarget minimum
    await click(host.querySelector('button[aria-label="Expand Trash"]'));
    const trashItemNode = host.querySelector('#inventory-node-item-trash-old') as HTMLElement;
    await act(async () => {
      trashItemNode.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    });
    const deleteCloseBtn = host.querySelector(
      '[role="dialog"] button[aria-label="Close dialog"]',
    ) as HTMLButtonElement;
    expect(deleteCloseBtn).not.toBeNull();
    expect(deleteCloseBtn.classList.contains('touch-target')).toBe(true);
    expect(parseInt(deleteCloseBtn.style.minWidth, 10)).toBeGreaterThanOrEqual(44);
    expect(parseInt(deleteCloseBtn.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    await click(deleteCloseBtn);
  });

  it('generates visual HTML snapshot for roving focus validation', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const host = await mount({ selectedId: 'folder-clothes' });
    const fullHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Inventory Tree - Roving Tabindex & Focus Traversal</title>
  <style>
    body {
      background-color: #0f172a;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 30px;
      margin: 0;
    }
    h2 {
      margin-top: 0;
      font-size: 1.1rem;
      color: #38bdf8;
    }
    p {
      color: #94a3b8;
      font-size: 0.85rem;
      margin-bottom: 20px;
    }
    .wrapper {
      width: 480px;
      height: 400px;
      border: 1px solid #334155;
      border-radius: 8px;
      overflow: hidden;
      box-shadow: 0 10px 25px rgba(0,0,0,0.5);
    }
  </style>
</head>
<body>
  <h2>Inventory Tree: Roving Tabindex Traversal</h2>
  <p>Keyboard focus lands on active item with roving tabindex="0" and WCAG compliant focus indicator.</p>
  <div class="wrapper">
    ${host.innerHTML}
  </div>
</body>
</html>`;
    const previewPath = path.resolve(process.cwd(), 'inventory-tree-preview.html');
    try {
      fs.writeFileSync(previewPath, fullHtml);
      expect(fs.existsSync(previewPath)).toBe(true);
      expect(fs.readFileSync(previewPath, 'utf-8')).toContain(
        'Inventory Tree: Roving Tabindex Traversal',
      );
    } finally {
      if (fs.existsSync(previewPath)) {
        fs.unlinkSync(previewPath);
      }
    }
  });
});
