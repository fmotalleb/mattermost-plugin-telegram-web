import React, {useLayoutEffect, useRef, useState} from 'react';
import {readLocal, writeLocal} from '../mm/store';
import {IconChevronLeft} from './primitives';

export const FOLDER_WIDTH = 72;
const AVATAR_WIDTH = 68;
const MIN_LIST_WIDTH = 220;
const CHAT_RESERVE = 280;

interface SidebarLayout {
    width?: number;
    collapsed?: boolean;
}

function readLayout(key: string): SidebarLayout {
    try {
        const {width, collapsed} = JSON.parse(readLocal(key, '{}'));
        return {width: Number.isFinite(width) && width >= MIN_LIST_WIDTH ? width : undefined, collapsed: collapsed === true};
    } catch {
        return {};
    }
}

export function useSidebarSize(userId: string, mobile: boolean, hasFolders: boolean) {
    const key = 'tgw.sidebar-layout.' + userId;
    const [layout, setLayout] = useState(() => readLayout(key));
    const [available, setAvailable] = useState(() => ({shell: window.innerWidth, panels: 0}));
    const [dragWidth, setDragWidth] = useState<number | null>(null);
    const sidebar = useRef<HTMLElement>(null);

    useLayoutEffect(() => {
        const shell = sidebar.current?.parentElement;
        if (!shell || mobile) return;
        let frame = 0;
        const panels = () => Array.from(shell.children).filter((node) => node.matches('.tgw-info-panel, .tgw-thread-panel'));
        const measure = () => {
            const width = shell.clientWidth || window.innerWidth;
            const reserved = panels().reduce((sum, panel) => sum + panel.getBoundingClientRect().width, 0);
            setAvailable((previous) => previous.shell === width && previous.panels === reserved ? previous : {shell: width, panels: reserved});
        };
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(measure);
        };
        const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
        const observe = () => {
            sizes?.disconnect();
            sizes?.observe(shell);
            panels().forEach((panel) => sizes?.observe(panel));
        };
        const children = new window.MutationObserver(() => { observe(); schedule(); });
        children.observe(shell, {childList: true});
        observe();
        measure();
        window.addEventListener('resize', schedule);
        return () => {
            children.disconnect();
            sizes?.disconnect();
            window.removeEventListener('resize', schedule);
            cancelAnimationFrame(frame);
        };
    }, [mobile]);

    const rail = hasFolders ? FOLDER_WIDTH : 0;
    const max = Math.max(MIN_LIST_WIDTH, Math.floor(Math.min(available.shell * .45, available.shell - available.panels - CHAT_RESERVE)) - rail);
    const expandedWidth = Math.min(max, layout.width ?? ((available.shell <= 1100 ? 340 : 420) - rail));
    const compact = !mobile && (dragWidth === null ? !!layout.collapsed : dragWidth < MIN_LIST_WIDTH);
    const width = compact ? AVATAR_WIDTH : Math.min(max, dragWidth ?? expandedWidth);
    const save = (next: SidebarLayout) => {
        setLayout(next);
        if (userId) writeLocal(key, JSON.stringify(next));
    };
    const expand = () => save({...layout, collapsed: false});
    const resize = (next: number) => save(next < MIN_LIST_WIDTH ? {...layout, collapsed: true} : {width: Math.min(max, next), collapsed: false});

    return {sidebar, compact, width, max, totalWidth: width + rail, expand, resize, setDragWidth, toggle: () => save({...layout, collapsed: !compact})};
}

export function SidebarDivider({compact, width, max, resize, toggle, setDragWidth}: ReturnType<typeof useSidebarSize>) {
    const drag = useRef<{id: number; x: number; width: number} | null>(null);
    const label = compact ? 'Expand chat list' : 'Collapse chat list';

    return <div className="tgw-sidebar-divider">
        <div className="tgw-sidebar-grip" role="separator" aria-label="Resize chat list" aria-orientation="vertical"
            aria-controls="tgw-sidebar-body" aria-valuemin={AVATAR_WIDTH} aria-valuemax={max} aria-valuenow={width}
            aria-valuetext={compact ? 'Avatars only' : width + ' pixels'} tabIndex={0}
            onKeyDown={(event) => {
                if (event.key === 'Enter') toggle();
                else if (event.key === 'ArrowLeft' && !compact) resize(width - 16);
                else if (event.key === 'ArrowRight') resize(compact ? MIN_LIST_WIDTH : width + 16);
                else return;
                event.preventDefault();
            }}
            onPointerDown={(event) => {
                if (event.button !== 0 || drag.current) return;
                event.preventDefault();
                event.currentTarget.focus({preventScroll: true});
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = {id: event.pointerId, x: event.clientX, width};
            }}
            onPointerMove={(event) => {
                const start = drag.current;
                if (start?.id === event.pointerId) setDragWidth(start.width + event.clientX - start.x);
            }}
            onPointerUp={(event) => {
                const start = drag.current;
                if (start?.id !== event.pointerId) return;
                if (event.clientX !== start.x) resize(start.width + event.clientX - start.x);
                drag.current = null;
                setDragWidth(null);
            }}
            onLostPointerCapture={() => {
                drag.current = null;
                setDragWidth(null);
            }}
        />
        <button className="tgw-sidebar-toggle" type="button" title={label} aria-label={label} aria-expanded={!compact} onClick={toggle}>
            <IconChevronLeft size={13}/>
        </button>
    </div>;
}
