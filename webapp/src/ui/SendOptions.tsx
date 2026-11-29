import React, {useEffect, useRef, useState} from 'react';
import {IconClock, IconEdit, IconSend, IconWarning} from './primitives';
import {useScheduledPosts} from '../mm/scheduled';
import {useTg} from './context';
import {isContextMenuKey, Menu, menuPositionFromElement, menuPositionFromEvent} from './menu';

function localDateTime(timestamp: number) {
    const date = new Date(timestamp);
    const part = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}`;
}

export function SendOptions({urgent, onUrgent, priorityDisabled, editing, busy, hasContent, canSend, onSend, onSchedule, restoreSchedule}: {
    restoreSchedule?: {id: string; scheduledAt: number};
    urgent: boolean; onUrgent: (value: boolean) => void; priorityDisabled: boolean;
    editing: boolean; busy: boolean; hasContent: boolean; canSend: boolean;
    onSend: () => Promise<boolean>; onSchedule: (timestamp: number) => Promise<boolean>;
}) {
    const {channel, actions} = useTg();
    const {posts} = useScheduledPosts(channel?.id);
    const count = posts.length;
    const failedCount = posts.filter((post) => post.error_code).length;
    const countLabel = `${count} scheduled message${count === 1 ? '' : 's'}${failedCount ? `, ${failedCount} failed` : ''}`;
    const [menu, setMenu] = useState<{x: number; y: number; trigger: HTMLButtonElement} | null>(null);
    const [open, setOpen] = useState(false);
    const [when, setWhen] = useState('');
    const [error, setError] = useState('');
    const wrapper = useRef<HTMLDivElement>(null);
    const sendButton = useRef<HTMLButtonElement>(null);
    const dateInput = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!restoreSchedule) return;
        setWhen(localDateTime(restoreSchedule.scheduledAt));
        setError('');
        setOpen(true);
    }, [restoreSchedule]);
    useEffect(() => {
        if (editing) {
            setMenu(null);
            setOpen(false);
        }
    }, [editing]);
    useEffect(() => {
        if (!open) return;
        dateInput.current?.focus();
        const outside = (event: MouseEvent) => { if (!wrapper.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', outside);
        return () => document.removeEventListener('mousedown', outside);
    }, [open]);
    const close = () => { setOpen(false); sendButton.current?.focus(); };
    const urgentSend = urgent && !priorityDisabled && !editing;
    const openMenu = (trigger: HTMLButtonElement, position: {x: number; y: number}) => {
        setOpen(false);
        setMenu({...position, trigger});
    };
    const openSchedule = () => {
        setWhen(restoreSchedule ? when || localDateTime(restoreSchedule.scheduledAt) : localDateTime(Date.now() + 3600000));
        setError('');
        setOpen(true);
    };
    return <div className="tgw-send-options" ref={wrapper}>
        <button type="button" ref={sendButton}
            className={`tgw-send-button ${hasContent ? 'tgw-send-button-active' : ''}`}
            title={editing ? 'Save changes' : 'Send'}
            aria-label={editing ? 'Save changes' : `${urgentSend ? 'Send as urgent' : 'Send'}${count ? `, ${countLabel}` : ''}`}
            aria-haspopup={editing ? undefined : 'menu'} aria-expanded={editing ? undefined : !!menu}
            aria-keyshortcuts={editing ? undefined : 'Shift+F10'}
            disabled={busy} onClick={() => {
                setOpen(false);
                setMenu(null);
                void onSend();
            }}
            onContextMenu={(event) => {
                if (editing || busy) return;
                event.preventDefault();
                event.stopPropagation();
                openMenu(event.currentTarget, menuPositionFromEvent(event));
            }}
            onKeyDown={(event) => {
                if (editing || busy || !isContextMenuKey(event)) return;
                event.preventDefault();
                openMenu(event.currentTarget, menuPositionFromElement(event.currentTarget, 'right'));
            }}>
            {editing ? <IconEdit size={18}/> : <IconSend size={18}/>}
            {urgentSend && <span className="tgw-send-urgent" aria-hidden="true">!</span>}
            {!editing && count > 0 && <span className={`tgw-schedule-count ${failedCount ? 'tgw-schedule-count-error' : ''}`} aria-hidden="true">{count > 99 ? '99+' : count}</span>}
        </button>
        {menu && !editing && !busy && <Menu {...menu} label="Send options" width={288} align="right" onClose={() => setMenu(null)} items={[
            {key: 'schedule', label: 'Schedule message', icon: <IconClock size={16}/>, onClick: openSchedule},
            {key: 'urgent', label: 'Urgent', icon: <IconWarning size={16}/>, checked: urgentSend, disabled: priorityDisabled,
                title: priorityDisabled ? 'Urgent priority is unavailable for replies and commands' : 'Send as urgent',
                onClick: () => onUrgent(!urgent)},
            {key: 'queue', label: `View scheduled messages${count ? ` (${count}${failedCount ? `, ${failedCount} failed` : ''})` : ''}`,
                onClick: () => { if (channel) actions.openModal('scheduledMessages', {channelId: channel.id}); }},
        ]}/>}
        {open && !editing && <div className="tgw-schedule-panel" role="group" aria-label="Schedule message"
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
            <label>Send at<input className="tgw-input" ref={dateInput} aria-label="Scheduled send time" type="datetime-local" value={when} min={localDateTime(Date.now() + 60000)}
                disabled={busy} onChange={(event) => { setWhen(event.target.value); setError(''); }}/></label>
            <small>Local time ({Intl.DateTimeFormat().resolvedOptions().timeZone})</small>
            {error && <div className="tgw-schedule-error" role="alert">{error}</div>}
            <div className="tgw-schedule-actions">
                <button type="button" className="tgw-button tgw-button-secondary" disabled={busy} onClick={close}>Cancel</button>
                <button type="button" className="tgw-button" disabled={busy || !canSend} onClick={async () => {
                    const timestamp = new Date(when).getTime();
                    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) { setError('Choose a time in the future'); return; }
                    if (await onSchedule(timestamp)) { close(); setWhen(''); }
                }}>{busy ? 'Scheduling…' : 'Schedule message'}</button>
            </div>
        </div>}
    </div>;
}
