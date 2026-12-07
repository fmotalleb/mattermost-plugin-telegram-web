import React, {useEffect, useMemo, useRef, useState} from 'react';
import {emojiChar, EMOJI_CATEGORIES} from '../mm/emoji';
import {getBlock, getReactions, usePostRevision} from '../mm/posts';
import {readRecentEmoji} from '../mm/recent-emoji';
import {getCustomEmoji, getMyId} from '../mm/selectors';
import {useSelector} from '../mm/store';
import type {MMPost} from '../mm/types';
import {ReactionEmoji} from './MessageList';

const SUGGESTED = ['heart', '+1', 'joy', 'heart_eyes', 'fire', 'tada', 'pray', '-1', 'muscle'];
const STANDARD = EMOJI_CATEGORIES.flatMap(({emojis}) => emojis.map(({name}) => name));
const STRIP_WIDTH = 38;
const STRIP_HEIGHT = 174;
const VIEWPORT_MARGIN = 8;

export function ReactionStrip({post, anchor, onClose, onPick}: {post: MMPost; anchor: HTMLButtonElement; onClose: () => void; onPick: (name: string) => void}) {
    const strip = useRef<HTMLDivElement>(null);
    const [recent] = useState(readRecentEmoji);
    const customEmoji = useSelector(getCustomEmoji);
    const myId = useSelector(getMyId);
    const revision = usePostRevision();
    const mine = useMemo(() => new Set(getReactions(getBlock(post.channel_id), post.id)
        .filter((reaction) => reaction.user_id === myId).map((reaction) => reaction.emoji_name)), [post.channel_id, post.id, myId, revision]);
    const choices = useMemo(() => {
        const identity = (name: string) => customEmoji?.[name] ? name : emojiChar(name) || name;
        const activeNames = new Map(Array.from(mine, (name) => [identity(name), name]));
        const unique = new Map<string, string>();
        for (const name of [...recent, ...SUGGESTED, ...STANDARD, ...Object.keys(customEmoji || {}).slice(0, 200)]) {
            const key = identity(name);
            if ((customEmoji?.[name] || emojiChar(name)) && !unique.has(key)) unique.set(key, activeNames.get(key) || name);
        }
        return Array.from(unique.values());
    }, [customEmoji, mine, recent]);

    useEffect(() => {
        let closeTimer: number | undefined;
        const cancelClose = () => {
            window.clearTimeout(closeTimer);
            closeTimer = undefined;
        };
        const inside = (target: EventTarget | null) => target instanceof Node && (anchor.contains(target) || strip.current?.contains(target));
        const trackPointer = (event: PointerEvent) => {
            if (inside(event.target)) cancelClose();
            else if (closeTimer === undefined && !strip.current?.contains(document.activeElement)) closeTimer = window.setTimeout(onClose, 150);
        };
        const closeOutside = (event: Event) => {
            if (!inside(event.target)) onClose();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
        };
        document.addEventListener('pointermove', trackPointer);
        document.addEventListener('pointerdown', closeOutside, true);
        document.addEventListener('scroll', closeOutside, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onClose);
        return () => {
            cancelClose();
            document.removeEventListener('pointermove', trackPointer);
            document.removeEventListener('pointerdown', closeOutside, true);
            document.removeEventListener('scroll', closeOutside, true);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', onClose);
        };
    }, [anchor, onClose]);

    if (!anchor.isConnected) return null;
    const bounds = anchor.getBoundingClientRect();
    const above = bounds.top - VIEWPORT_MARGIN;
    const below = window.innerHeight - bounds.bottom - VIEWPORT_MARGIN;
    const opensAbove = above >= STRIP_HEIGHT || above >= below;
    const edge = VIEWPORT_MARGIN + STRIP_WIDTH / 2;
    const left = Math.max(edge, Math.min(bounds.left + bounds.width / 2, window.innerWidth - edge));

    return <div className="tgw-reaction-strip" role="group" aria-label="Quick reactions" ref={strip}
        style={{left, width: STRIP_WIDTH, maxHeight: Math.min(STRIP_HEIGHT, opensAbove ? above : below),
            ...(opensAbove ? {bottom: window.innerHeight - bounds.top - 1} : {top: bounds.bottom - 1})}}>
        {choices.map((name) => <button key={name} type="button" title={`:${name}:`} aria-label={`React with ${name}`}
            aria-pressed={mine.has(name)} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(name)}>
            <ReactionEmoji name={name} customEmoji={customEmoji}/>
        </button>)}
    </div>;
}
