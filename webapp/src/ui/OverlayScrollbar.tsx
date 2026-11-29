import React, {useEffect, useRef, useState} from 'react';

const IDLE_DELAY_MS = 2000;

/** An overlay thumb leaves the list width unchanged across browsers. */
export function OverlayScrollbar({scrollRef}: {scrollRef: React.RefObject<HTMLDivElement>}) {
    const [thumb, setThumb] = useState({top: 0, height: 0});
    const [visible, setVisible] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const drag = useRef<{pointerId: number; y: number; scrollTop: number} | null>(null);

    const hideAfterIdle = () => {
        clearTimeout(timer.current);
        if (!drag.current) timer.current = setTimeout(() => setVisible(false), IDLE_DELAY_MS);
    };

    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return;
        let frame = 0;
        const measure = () => {
            const viewport = element.clientHeight;
            const total = element.scrollHeight;
            if (!viewport || total <= viewport) {
                setThumb({top: 0, height: 0});
                drag.current = null;
                clearTimeout(timer.current);
                setVisible(false);
                return;
            }
            const height = Math.min(viewport, Math.max(24, viewport * viewport / total));
            const progress = Math.max(0, Math.min(1, element.scrollTop / (total - viewport)));
            setThumb({height, top: (viewport - height) * progress});
        };
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(measure);
        };
        const onScroll = () => {
            schedule();
            setVisible(true);
            hideAfterIdle();
        };
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
        const observeChildren = () => {
            resize?.disconnect();
            resize?.observe(element);
            Array.from(element.children).forEach((child) => resize?.observe(child));
        };
        const mutation = new window.MutationObserver(() => { observeChildren(); schedule(); });
        mutation.observe(element, {childList: true});
        observeChildren();
        measure();
        element.addEventListener('scroll', onScroll, {passive: true});
        return () => {
            element.removeEventListener('scroll', onScroll);
            mutation.disconnect();
            resize?.disconnect();
            cancelAnimationFrame(frame);
            clearTimeout(timer.current);
        };
    }, [scrollRef]);

    if (!thumb.height) return null;
    return <div className={`tgw-chat-scrollbar ${visible ? 'tgw-chat-scrollbar-visible' : ''}`}
        aria-hidden="true" style={{height: thumb.height, transform: `translateY(${thumb.top}px)`}}
        onPointerDown={(event) => {
            if (event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {pointerId: event.pointerId, y: event.clientY, scrollTop: scrollRef.current?.scrollTop || 0};
            setVisible(true);
            clearTimeout(timer.current);
        }}
        onPointerMove={(event) => {
            const element = scrollRef.current;
            const start = drag.current;
            if (!element || start?.pointerId !== event.pointerId) return;
            const travel = element.clientHeight - thumb.height;
            if (travel > 0) element.scrollTop = start.scrollTop + (event.clientY - start.y) * (element.scrollHeight - element.clientHeight) / travel;
        }}
        onLostPointerCapture={(event) => {
            if (drag.current?.pointerId !== event.pointerId) return;
            drag.current = null;
            hideAfterIdle();
        }}
    />;
}
