const DIALOG = '[aria-modal="true"]';
const MESSAGE = '.tgw-bubble, .tgw-thread-post-body, .tgw-system-post, .tgw-scheduled-message';
const MESSAGE_TEXT = '.tgw-message-text:not(:empty), .tgw-post-attachment, .tgw-scheduled-message-text';

export function bindScopedSelectAll(root: HTMLElement): () => void {
    const onKeyDown = (event: KeyboardEvent) => {
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'a') {
            return;
        }
        const target = event.target;
        const pageHasFocus = target === document.body || target === document.documentElement;
        if (!(target instanceof Element) || (!pageHasFocus && !root.contains(target))) return;

        // Handle the shortcut before Mattermost's document listeners and Chromium's page-wide fallback.
        event.preventDefault();
        event.stopPropagation();

        const selection = document.getSelection();
        const dialogs = root.querySelectorAll(DIALOG);
        const boundary = dialogs[dialogs.length - 1] || root;
        if (boundary.contains(target)) {
            const input = target.closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
            if (input) {
                selection?.removeAllRanges();
                input.select();
                return;
            }
            if (target instanceof HTMLElement && target.isContentEditable) {
                let editor = target;
                while (editor.parentElement?.isContentEditable && boundary.contains(editor.parentElement)) {
                    editor = editor.parentElement;
                }
                selection?.selectAllChildren(editor);
                return;
            }
            if (target.closest('select')) return;
        }

        const file = boundary.querySelector('[data-tgw-file-contents]');
        if (file) {
            selection?.selectAllChildren(file);
            return;
        }

        // Dragging text can leave focus on the page. Use the start of that selection so a
        // drag across several messages still resolves to the message where it began.
        const anchor = selection?.anchorNode;
        const origin = pageHasFocus ? (anchor instanceof Element ? anchor : anchor?.parentElement) : target;
        if (!origin || !boundary.contains(origin) || origin.closest('button, [inert]')) return;
        const message = origin.closest(MESSAGE);
        if (!message) return;
        const contents = message.matches('.tgw-system-post') ? message
            : origin.closest(MESSAGE_TEXT) || message.querySelector(MESSAGE_TEXT);
        if (contents) selection?.selectAllChildren(contents);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
}
