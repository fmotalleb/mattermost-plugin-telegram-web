export function bindTypeToCompose(root: HTMLElement): () => void {
    const onKeyDown = (event: KeyboardEvent) => {
        // Space can activate a focused control or scroll the page. Once the composer has
        // focus, the browser handles spaces, shortcuts and composition there as usual.
        if (event.defaultPrevented || event.isComposing || event.metaKey ||
            ((event.ctrlKey || event.altKey) && !event.getModifierState('AltGraph')) ||
            event.key === ' ' || Array.from(event.key).length !== 1) return;

        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (root.contains(target)) {
            if (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], .tgw-thread-panel')) return;
        } else if (target !== document.body && target !== document.documentElement && target.id !== 'post_textbox') {
            return;
        }

        // Only the topmost dialog gets the keyboard. Quick Chat has its own composer.
        const dialogs = root.querySelectorAll('[aria-modal="true"]');
        const surface = dialogs[dialogs.length - 1] || root;
        if (root.querySelector('[role="menu"]')) return;
        const composer = surface.querySelector<HTMLTextAreaElement>('.tgw-composer textarea');
        if (!composer || composer.readOnly) return;

        // Move focus before the browser inserts the character. The native input event
        // uses the same draft, caret and undo handling as typing into a focused composer.
        composer.focus({preventScroll: true});
        if (document.activeElement === composer) event.stopPropagation();
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
}
