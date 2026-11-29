import React, {useEffect, useRef, useState} from 'react';

/** An overlay thumb leaves the list width unchanged across browsers. */
export function ChatListScrollbar({scrollRef}: {scrollRef: React.RefObject<HTMLDivElement>}) {
    const [thumb, setThumb] = useState({top: 0, height: 0});
    const [visible, setVisible] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const drag = useRef<{pointerId: number; y: number; scrollTop: number} | null>(null);

    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return;
        let frame = 0;
        const measure = () => {
            const viewport = element.clientHeight;
            const total = element.scrollHeight;
            if (!viewport || total <= viewport) {
                setThumb({top: 0, height: 0});
                return;
            }
            const height = Math.min(viewport, Math.max(24, viewport * viewport / total));
            setThumb({height, top: (viewport - height) * element.scrollTop / (total - viewport)});
        };
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(measure);
        };
        const hideLater = () => {
            clearTimeout(timer.current);
            timer.current = setTimeout(() => { if (!drag.current) setVisible(false); }, 2000);
        };
        const onScroll = () => {
            schedule();
            setVisible(true);
            hideLater();
        };
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
        const observeChildren = () => {
            resize?.disconnect();
            resize?.observe(element);
            Array.from(element.children).forEach((child) => resize?.observe(child));
        };
        const mutation = new window.MutationObserver(() => { observeChildren(); schedule(); });
        mutation.observe(element, {childList: true, subtree: true});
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
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {pointerId: event.pointerId, y: event.clientY, scrollTop: scrollRef.current?.scrollTop || 0};
            clearTimeout(timer.current);
        }}
        onPointerMove={(event) => {
            const element = scrollRef.current;
            const start = drag.current;
            if (!element || start?.pointerId !== event.pointerId) return;
            const travel = element.clientHeight - thumb.height;
            if (travel > 0) element.scrollTop = start.scrollTop + (event.clientY - start.y) * (element.scrollHeight - element.clientHeight) / travel;
        }}
        onLostPointerCapture={() => {
            drag.current = null;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setVisible(false), 2000);
        }}
    />;
}
