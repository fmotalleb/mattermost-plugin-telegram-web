import type {MMPost} from '../mm/types';

const HOLD_MS = 250;
const DRAG_DISTANCE = 6;
const INTERACTIVE = 'a[href], button, input, label, select, summary, textarea, [role="button"], [role="dialog"], [contenteditable], .tgw-voice-wave';

export function forwardablePostId(post: MMPost): string | undefined {
    return post.type || post.delete_at || post._pending || post._failed ? undefined : post.id;
}

export function bindForwardDrag(root: HTMLElement, forward: (postId: string, channelId: string) => void): () => void {
    let gesture: {pointerId: number; source: HTMLElement; postId: string; x: number; y: number; readyAt: number; dragging: boolean} | undefined;
    let destination: HTMLElement | null = null;

    const highlight = (next: HTMLElement | null) => {
        if (next === destination) return;
        destination?.removeAttribute('data-tgw-forward-over');
        destination = next;
        destination?.setAttribute('data-tgw-forward-over', '');
    };
    const reset = () => {
        if (!gesture) return;
        const {pointerId, source, dragging} = gesture;
        gesture = undefined;
        if (!dragging) return;
        highlight(null);
        source.removeAttribute('data-tgw-forward-source');
        root.removeAttribute('data-tgw-forward-dragging');
        if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
    };

    const findDestination = (event: PointerEvent) => {
        const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-tgw-forward-channel]');
        return row && root.contains(row) ? row : null;
    };

    const onPointerDown = (event: PointerEvent) => {
        if (gesture || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch' || !(event.target instanceof Element)) return;
        const source = event.target.closest<HTMLElement>('[data-tgw-forward-post]');
        if (!source || event.target.closest(INTERACTIVE) || root.querySelector('[aria-modal="true"]')) return;
        const postId = source.dataset.tgwForwardPost;
        if (!postId) return;
        // A quick drag over selectable text belongs to the browser. Holding first lets the
        // user forward from the body of the message as well as from the bubble around it.
        const selectable = !!event.target.closest('.tgw-message-text, .tgw-post-attachment');
        gesture = {pointerId: event.pointerId, source, postId, x: event.clientX, y: event.clientY,
            readyAt: event.timeStamp + (selectable ? HOLD_MS : 0), dragging: false};
    };

    const onPointerMove = (event: PointerEvent) => {
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        if (!(event.buttons & 1) || !root.contains(gesture.source)) {
            reset();
            return;
        }
        if (!gesture.dragging) {
            if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < DRAG_DISTANCE) return;
            if (event.timeStamp < gesture.readyAt) {
                reset();
                return;
            }
            gesture.dragging = true;
            root.setPointerCapture(event.pointerId);
            document.getSelection()?.removeAllRanges();
            gesture.source.setAttribute('data-tgw-forward-source', '');
            root.setAttribute('data-tgw-forward-dragging', '');
        }
        event.preventDefault();
        highlight(findDestination(event));
    };

    const onPointerUp = (event: PointerEvent) => {
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        const {postId, source, dragging} = gesture;
        const channelId = dragging && root.contains(source) ? findDestination(event)?.dataset.tgwForwardChannel : undefined;
        reset();
        if (channelId) forward(postId, channelId);
    };
    const onPointerCancel = (event: PointerEvent) => {
        if (gesture?.pointerId === event.pointerId) reset();
    };
    const onEscape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !gesture) return;
        if (gesture.dragging) {
            event.preventDefault();
            event.stopPropagation();
        }
        reset();
    };
    const onNativeDrag = (event: DragEvent) => {
        if (gesture?.dragging) event.preventDefault();
        else reset();
    };

    root.addEventListener('pointerdown', onPointerDown, true);
    root.addEventListener('dragstart', onNativeDrag, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('keydown', onEscape, true);
    window.addEventListener('blur', reset);
    return () => {
        reset();
        root.removeEventListener('pointerdown', onPointerDown, true);
        root.removeEventListener('dragstart', onNativeDrag, true);
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('pointerup', onPointerUp, true);
        window.removeEventListener('pointercancel', onPointerCancel, true);
        window.removeEventListener('keydown', onEscape, true);
        window.removeEventListener('blur', reset);
    };
}
