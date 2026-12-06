import {Emoji} from './Emoji';
import {safeImageURL, safeLinkURL} from '../mm/urls';
// The chat screen message list: grouping, date separators, attachments, reactions and scrolling.

import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {filePreviewKind} from '../mm/file-preview';
import {api} from '../mm/api';
import {emojiChar} from '../mm/emoji';
import {getBlock, getPost, getReactions, loadOlder, usePostRevision} from '../mm/posts';
import {getCustomEmoji, getMemberCount, getMyId, getTimeFormat} from '../mm/selectors';
import {getState, useSelector} from '../mm/store';
import type {MMChannel, MMFileInfo, MMPost, MMReaction, MMUser} from '../mm/types';
import {ensureViewStats, getOtherViewCount, getPostViewers, getViewStats, markPostVisible, refreshViewStats, usePostViews, useViewsRevision} from '../mm/views';
import {
    attachmentSummary,
    colorForKey,
    displayName,
    fileKindOf,
    formatBytes,
    formatChatTime,
    formatDateSeparator,
    formatDuration,
    formatMessageStamp,
    formatTime,
    isSameDay,
    isVoiceFileName,
    toPlainPreview,
} from '../mm/utils';
import {useTg} from './context';
import type {ContextTarget} from './context';
import {EmojiText} from './EmojiText';
import {MessageBody} from './render';
import {OverlayScrollbar} from './OverlayScrollbar';
import {SystemMessage} from './SystemMessage';
import {Avatar, IconArrowDown, IconCheck, IconCheckDouble, IconClock, IconDownload, IconEmoji, IconEye, IconMore, IconPause, IconPlay, IconReply, IconWarning} from './primitives';

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const REACTION_HOVER_MS = 500;

/** How often an open channel/group chat re-polls the view tallies (direct chats gate their own). */
const GROUP_REFRESH_MS = 5000;

export interface MessageListProps {
    quick?: boolean;
    channel: MMChannel;
    posts: MMPost[];
    loading: boolean;
    loadingOlder: boolean;
    hasMoreOlder: boolean;
    highlightedPostId?: string | null;
    onContextMenu: (event: React.MouseEvent, post: MMPost) => void;
    onToggleReaction: (post: MMPost, reaction: MMReaction) => void;
    onOpenThread: (post: MMPost) => void;
}

interface RowMeta {
    showAvatar: boolean;
    showAuthor: boolean;
    isOutgoing: boolean;
    startOfDay: boolean;
}

export function MessageList(props: MessageListProps) {
    const {channel, posts, loading, loadingOlder, hasMoreOlder, highlightedPostId, onContextMenu, onToggleReaction, onOpenThread, quick = false} = props;
    const {ui, actions, timeFormat, settings, me} = useTg();
    const myId = me?.id || '';
    const listRef = useRef<HTMLDivElement>(null);
    const bottomRef = useRef<HTMLDivElement>(null);
    const [atBottom, setAtBottom] = useState(true);
    const followBottom = useRef(true);
    const [unseenBelow, setUnseenBelow] = useState(0);
    const previousHeight = useRef(0);
    const previousFirstId = useRef<string | null>(null);
    const previousPostIds = useRef<Set<string>>(new Set());
    const lastChannelId = useRef<string>('');
    const loadOlderIntent = useRef(false);
    const scrollAnchor = useRef<{element: Element; top: number} | null>(null);

    // The view-stat refresh policy (receipts and tallies both come from the plugin's view API):
    //   direct chats — a receipt only moves when the other side opens the message, so the list
    //     re-polls about every second *while one of my messages is still unseen by them*. Once
    //     everything has been seen there is nothing left to wait for: the timer stops, and only
    //     a newly sent message (posts changing) starts the wait again.
    //   channels/groups — the eye tally is visible on every bubble, so the list keeps re-polling
    //     at a calmer 5-second cadence while the chat is open.
    const viewsRevision = useViewsRevision();
    const unseenOwnIds = useMemo(
        () => posts
            .filter((post) => post.user_id === myId)
            .filter((post) => !getOtherViewCount(getViewStats(post.id)))
            .map((post) => post.id)
            .join(','),
        [posts, myId, viewsRevision],
    );
    // Newest 100 only: the plugin's view API caps one request at 100 post ids.
    const recentPostIds = useMemo(() => posts.slice(-100).map((post) => post.id).join(','), [posts]);

    useEffect(() => {
        if (channel.type === 'D') {
            if (!unseenOwnIds) {
                return undefined; // every message settled — wait for the next one to be sent
            }
            const ids = unseenOwnIds.split(',');
            refreshViewStats(ids);
            const timer = setInterval(() => refreshViewStats(ids), 1000);
            return () => clearInterval(timer);
        }
        if (!recentPostIds) {
            return undefined;
        }
        const ids = recentPostIds.split(',');
        refreshViewStats(ids);
        const timer = setInterval(() => refreshViewStats(ids), GROUP_REFRESH_MS);
        return () => clearInterval(timer);
    }, [channel.type, unseenOwnIds, recentPostIds]);

    const rows = useMemo(() => groupPosts(posts, myId), [posts, myId]);

    const member = useSelector((state) => state.entities?.channels?.myMembers?.[channel.id]);
    // Keep the entry boundary while the host's view receipt updates the live membership.
    const entry = useRef<{channelId: string; lastViewedAt: number | null}>({channelId: '', lastViewedAt: null});
    if (entry.current.channelId !== channel.id) {
        const hasUnread = member && (channel.total_msg_count > member.msg_count || member.mention_count > 0);
        entry.current = !quick && ui.unreadEntry?.channelId === channel.id ? ui.unreadEntry
            : {channelId: channel.id, lastViewedAt: hasUnread ? member.last_viewed_at || 0 : null};
    }
    const unreadSince = entry.current.lastViewedAt;
    const firstUnreadPostId = useMemo(() => unreadSince === null ? null
        : posts.find((post) => post.create_at > unreadSince && post.user_id !== myId)?.id || null,
    [posts, unreadSince, myId]);
    const unreadDividerPostId = firstUnreadPostId;
    const newestUnreadPostId = useMemo(() => unreadSince === null ? null
        : [...posts].reverse().find((post) => post.create_at > unreadSince && post.user_id !== myId)?.id || null,
    [posts, unreadSince, myId]);

    // The latest page usually contains the target. Walk back only if it contains own posts alone.
    const findingUnread = !highlightedPostId && unreadSince !== null && !newestUnreadPostId && hasMoreOlder &&
        !!posts.length && posts[0].create_at > unreadSince;
    useEffect(() => {
        if (findingUnread && !loading && !loadingOlder) loadOlder(channel.id);
    }, [findingUnread, loading, loadingOlder, channel.id, posts]);

    // Scroll handling ---------------------------------------------------------------------------
    const rememberScrollAnchor = useCallback(() => {
        const element = listRef.current;
        if (!element) {
            scrollAnchor.current = null;
            return;
        }
        const top = element.getBoundingClientRect().top;
        // Anchor the next row when the viewport starts partway through a message, so an image
        // expanding in that message also preserves the position of the messages below it.
        const anchor = Array.from(element.children).find((child) => child.getBoundingClientRect().top >= top);
        scrollAnchor.current = anchor ? {element: anchor, top: anchor.getBoundingClientRect().top - top} : null;
    }, []);

    const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
        const element = listRef.current;
        if (!element) {
            return;
        }
        // `scrollTo` is missing in a few embedded webviews, so fall back to a plain scrollTop.
        if (typeof element.scrollTo === 'function') {
            element.scrollTo({top: element.scrollHeight, behavior});
        } else {
            element.scrollTop = element.scrollHeight;
        }
        followBottom.current = true;
        setAtBottom(true);
        setUnseenBelow(0);
    }, []);

    useLayoutEffect(() => {
        const element = listRef.current;
        if (!element || loading || findingUnread || (!posts.length && hasMoreOlder)) {
            return;
        }
        const firstId = posts[0]?.id || null;
        const sentNewPost = posts.some((post) => post.user_id === myId && !!post.pending_post_id && !previousPostIds.current.has(post.id));
        const heightGrew = previousHeight.current && element.scrollHeight > previousHeight.current;

        if (lastChannelId.current !== channel.id) {
            lastChannelId.current = channel.id;
            loadOlderIntent.current = false;
            const unread = newestUnreadPostId && !highlightedPostId
                ? element.querySelector<HTMLElement>(`[data-post-id="${newestUnreadPostId}"]`) : null;
            if (unread) {
                followBottom.current = false;
                setAtBottom(false);
                setUnseenBelow(0);
                element.scrollTop += unread.getBoundingClientRect().top - element.getBoundingClientRect().top - 40;
            } else {
                scrollToBottom();
            }
        } else if (sentNewPost) {
            scrollToBottom();
        } else if (previousFirstId.current && firstId !== previousFirstId.current && heightGrew) {
            // Older messages were prepended: keep the viewport anchored.
            const delta = element.scrollHeight - previousHeight.current;
            element.scrollTop += delta;
        } else if (followBottom.current) {
            scrollToBottom();
        } else if (posts.some((post) => !previousPostIds.current.has(post.id))) {
            setUnseenBelow((count) => count + 1);
        }

        previousHeight.current = element.scrollHeight;
        previousFirstId.current = firstId;
        previousPostIds.current = new Set(posts.map((post) => post.id));
        rememberScrollAnchor();
    }, [posts, channel.id, atBottom, myId, scrollToBottom, newestUnreadPostId, rememberScrollAnchor, loading, findingUnread, highlightedPostId, hasMoreOlder]);

    // Images, rich content and the composer can settle after the posts have rendered. Their
    // size changes do not change `posts`, so the effect above cannot keep an open chat pinned.
    useLayoutEffect(() => {
        const element = listRef.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(() => {
            if (followBottom.current) {
                if (element.scrollHeight - element.scrollTop - element.clientHeight > 1) {
                    scrollToBottom();
                }
            } else {
                const anchor = scrollAnchor.current;
                if (anchor && element.contains(anchor.element)) {
                    // Use the remaining displacement rather than adding scrollHeight's delta:
                    // browsers may already have compensated some/all of it via scroll anchoring.
                    const top = anchor.element.getBoundingClientRect().top - element.getBoundingClientRect().top;
                    element.scrollTop += top - anchor.top;
                }
            }
            previousHeight.current = element.scrollHeight;
            rememberScrollAnchor();
        });
        observer.observe(element);
        Array.from(element.children).forEach((child) => observer.observe(child));
        return () => observer.disconnect();
    }, [channel.id, posts, loading, loadingOlder, hasMoreOlder, unreadDividerPostId, scrollToBottom, rememberScrollAnchor]);

    useEffect(() => {
        if (!highlightedPostId) {
            return undefined;
        }
        const element = listRef.current?.querySelector(`[data-post-id="${highlightedPostId}"]`);
        if (!element) {
            // The jumped-to message may still be on its way (fetched after a search hit); the
            // effect re-runs when posts.length changes and scrolls once it has rendered.
            return undefined;
        }
        // Not every embedded webview implements scrollIntoView.
        followBottom.current = false;
        if (typeof element.scrollIntoView === 'function') {
            element.scrollIntoView({block: 'center'});
        }
        (element as HTMLElement).classList.add('tgw-post-highlight');
        const timer = setTimeout(() => {
            (element as HTMLElement).classList.remove('tgw-post-highlight');
            // Drop the highlight once it flashed: otherwise every later incoming message would
            // yank the list back to this position.
            actions.setUI({highlightedPostId: null});
        }, 2400);
        return () => clearTimeout(timer);
    }, [highlightedPostId, posts.length]);

    const onScroll = () => {
        const element = listRef.current;
        if (!element) {
            return;
        }
        rememberScrollAnchor();
        const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
        followBottom.current = distanceFromBottom < 80;
        setAtBottom(distanceFromBottom < 80);
        if (distanceFromBottom < 80) {
            setUnseenBelow(0);
        }
        if (element.scrollTop < 240 && hasMoreOlder && !loadingOlder && loadOlderIntent.current) {
            loadOlderIntent.current = false;
            previousHeight.current = element.scrollHeight;
            loadOlder(channel.id);
        }
    };

    if (loading) {
        return (
            <div className="tgw-messages tgw-messages-loading">
                <div className="tgw-loading-pill">Loading messages…</div>
            </div>
        );
    }

    const isGroup = channel.type === 'G' || channel.type === 'O' || channel.type === 'P';

    return (
        <div className="tgw-messages-wrap">
            <div
                className="tgw-messages"
                ref={listRef}
                onScroll={onScroll}
                onWheel={(event) => {
                    if (event.deltaY < 0) {
                        loadOlderIntent.current = true;
                    }
                }}
            >
                {hasMoreOlder && (
                    <div className="tgw-load-older">
                        {loadingOlder ? 'Loading…' : <button type="button" className="tgw-link-button" onClick={() => loadOlder(channel.id)}>Load earlier messages</button>}
                    </div>
                )}
                {!posts.length && (
                    <div className="tgw-chat-intro">
                        <div className="tgw-chat-intro-avatar">
                            <Avatar name={channel.display_name || '#'} colorKey={channel.id} size={72}/>
                        </div>
                        <div className="tgw-chat-intro-title">{channel.display_name || channel.name}</div>
                        <div className="tgw-chat-intro-body">
                            {channel.purpose || (channel.type === 'D' ? 'This is the beginning of your conversation.' : 'No messages here yet. Say hello!')}
                        </div>
                    </div>
                )}
                {rows.map(({post, meta}) => (
                    <React.Fragment key={post.id}>
                        {meta.startOfDay && (
                            <div className="tgw-date-separator">
                                <RelativeTimeTooltip timestamp={post.create_at} className="tgw-date-label">
                                    {formatDateSeparator(post.create_at, timeFormat)}
                                </RelativeTimeTooltip>
                            </div>
                        )}
                        {unreadDividerPostId === post.id && (
                            <div className="tgw-unread-divider"><span>Unread messages</span></div>
                        )}
                        <MessageRow
                            quick={props.quick}
                            post={post}
                            meta={meta}
                            isGroup={isGroup}
                            channel={channel}
                            onContextMenu={onContextMenu}
                            onToggleReaction={onToggleReaction}
                            onOpenThread={onOpenThread}
                            highlighted={highlightedPostId === post.id}
                        />
                    </React.Fragment>
                ))}
                <div ref={bottomRef} className="tgw-bottom-anchor"/>
            </div>

            <OverlayScrollbar scrollRef={listRef}/>
            {!atBottom && (
                <button type="button" className="tgw-scroll-bottom" onClick={() => scrollToBottom('smooth')} title="Scroll to latest messages">
                    <IconArrowDown size={22}/>
                    {unseenBelow > 0 && <span className="tgw-scroll-bottom-count" aria-label="New messages"/>}
                </button>
            )}
        </div>
    );
}

function groupPosts(posts: MMPost[], myId: string): Array<{post: MMPost; meta: RowMeta}> {
    const rows: Array<{post: MMPost; meta: RowMeta}> = [];
    posts.forEach((post, index) => {
        const previous = posts[index - 1];
        const sameDay = previous ? isSameDay(previous.create_at, post.create_at) : false;
        const grouped = !!previous &&
            previous.user_id === post.user_id &&
            sameDay &&
            post.create_at - previous.create_at < GROUP_WINDOW_MS &&
            previous.type === '' &&
            post.type === '' &&
            !post.root_id;
        rows.push({
            post,
            meta: {
                showAvatar: !grouped,
                showAuthor: !grouped,
                isOutgoing: post.user_id === myId,
                startOfDay: !sameDay,
            },
        });
    });
    return rows;
}

interface MessageRowProps {
    quick?: boolean;
    post: MMPost;
    meta: RowMeta;
    isGroup: boolean;
    channel: MMChannel;
    highlighted?: boolean;
    onContextMenu: (event: React.MouseEvent, post: MMPost) => void;
    onToggleReaction: (post: MMPost, reaction: MMReaction) => void;
    onOpenThread: (post: MMPost) => void;
}

function MessageRow({quick = false, post, meta, isGroup, channel, highlighted, onContextMenu, onToggleReaction, onOpenThread}: MessageRowProps) {
    const {timeFormat, actions, me, settings} = useTg();
    // Compact mode narrows .tgw-msg-avatar to 28px; rendering the regular 40px avatar there
    // overflows the slot and lets the bubble paint over the face.
    const avatarSize = settings.compactMode ? 28 : 40;
    const author = useSelector((state) => state.entities?.users?.profiles?.[post.user_id]);
    const customEmoji = useSelector(getCustomEmoji);
    // The reaction cache lives outside the Mattermost store and mutates in place, so a plain
    // selector never sees the change: subscribe to the cache itself instead.
    const revision = usePostRevision();
    const reactionBlock = getBlock(channel.id);
    const reactions = useMemo(() => getReactions(reactionBlock, post.id), [reactionBlock, revision, post.id]);
    const isSystem = !!post.type && post.type.startsWith('system_');
    const files = filesOfPost(post);
    const myId = me?.id || '';
    const mentionKeys = useMemo(() => buildMentionKeys(me), [me]);
    const views = usePostViews(post.id);
    // Views by other people only: my own view never counts towards the tally or the read
    // receipt (Telegram counts "somebody else looked at it", not "I am looking at it").
    const otherViewCount = getOtherViewCount(views);
    const rowRef = useRef<HTMLDivElement | null>(null);
    const reactionHoverTimer = useRef<number | undefined>(undefined);
    const viewersWrapRef = useRef<HTMLSpanElement | null>(null);
    const [showViewers, setShowViewers] = useState(false);
    const [viewers, setViewers] = useState<Array<{user: MMUser; viewedAt: number}>>([]);
    const [viewersLoading, setViewersLoading] = useState(false);
    const [viewerSearch, setViewerSearch] = useState('');
    const [viewersPlacement, setViewersPlacement] = useState<'above' | 'below'>('above');
    const [viewersMaxHeight, setViewersMaxHeight] = useState(360);

    const cancelReactionHover = useCallback(() => window.clearTimeout(reactionHoverTimer.current), []);
    useEffect(() => cancelReactionHover, [cancelReactionHover]);

    const openReactionPicker = (button: HTMLButtonElement, autoFocus: boolean) => {
        const bounds = button.getBoundingClientRect();
        actions.openReactionPicker(post, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, autoFocus);
    };

    const positionViewers = useCallback(() => {
        const element = viewersWrapRef.current;
        if (!element) {
            return;
        }
        const rect = element.getBoundingClientRect();
        const above = Math.max(0, rect.top - 12);
        const below = Math.max(0, window.innerHeight - rect.bottom - 12);
        const placeBelow = below > above;
        const room = placeBelow ? below : above;
        setViewersPlacement(placeBelow ? 'below' : 'above');
        setViewersMaxHeight(Math.max(0, Math.min(360, window.innerHeight - 24, room)));
    }, []);

    useLayoutEffect(() => {
        if (!showViewers) {
            return undefined;
        }
        positionViewers();
        window.addEventListener('resize', positionViewers);
        document.addEventListener('scroll', positionViewers, true);
        return () => {
            window.removeEventListener('resize', positionViewers);
            document.removeEventListener('scroll', positionViewers, true);
        };
    }, [showViewers, positionViewers]);

    useEffect(() => {
        if (!showViewers) {
            return undefined;
        }
        const closeOutside = (event: MouseEvent) => {
            const element = viewersWrapRef.current;
            if (element && event.target instanceof Node && !element.contains(event.target)) {
                setShowViewers(false);
            }
        };
        document.addEventListener('mousedown', closeOutside, true);
        return () => document.removeEventListener('mousedown', closeOutside, true);
    }, [showViewers]);

    const toggleViewers = useCallback(() => {
        if (showViewers) {
            setShowViewers(false);
            return;
        }
        setViewerSearch('');
        setShowViewers(true);
        if (viewers.length || viewersLoading) {
            return;
        }
        setViewersLoading(true);
        getPostViewers(post.id).then(setViewers).catch(() => setViewers([])).finally(() => setViewersLoading(false));
    }, [post.id, showViewers, viewers.length, viewersLoading]);

    const listedViewers = viewers.filter(({user}) => user.id !== myId && user.id !== post.user_id);
    const query = viewerSearch.trim().toLowerCase();
    const matchingViewers = listedViewers.filter(({user}) => !query || `${displayName(user)} ${user.username || ''}`.toLowerCase().includes(query));

    // View tracking: fetch the stored counts and report this post as seen once it is actually
    // on screen. jsdom (tests) has no IntersectionObserver — mounted counts as visible there.
    useEffect(() => {
        if (isSystem) {
            return undefined;
        }
        ensureViewStats([post.id]);
        if (quick) {
            return undefined;
        }
        const element = rowRef.current;
        if (!element || typeof IntersectionObserver === 'undefined') {
            markPostVisible(post.id);
            return undefined;
        }
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                markPostVisible(post.id);
                observer.disconnect();
            }
        }, {threshold: 0.6});
        observer.observe(element);
        return () => observer.disconnect();
    }, [post.id, isSystem, quick]);

    if (isSystem) {
        return (
            <div className="tgw-system-post" data-post-id={post.id} tabIndex={-1}>
                <SystemMessage post={post}/>
            </div>
        );
    }

    const rootPost = post.root_id ? getPost(post.root_id) : undefined;

    return (
        <div
            ref={rowRef}
            className={`tgw-msg-row ${meta.isOutgoing ? 'tgw-msg-out' : 'tgw-msg-in'} ${highlighted ? 'tgw-post-highlight' : ''}`}
            data-post-id={post.id}
            onContextMenu={(event) => onContextMenu(event, post)}
            onDoubleClick={quick ? undefined : (event) => {
                if (event.target instanceof Element && !event.target.closest('a[href], button, input, label, select, summary, textarea, [role="button"], [role="dialog"], code, pre, .tgw-voice-wave')) {
                    actions.startReply(post);
                }
            }}
        >
            <div className="tgw-msg-avatar">
                {meta.showAvatar && !meta.isOutgoing && (
                    <Avatar userId={post.user_id} name={author ? displayName(author) : ''} size={avatarSize} status="">
                    </Avatar>
                )}
            </div>
            <div className={`tgw-bubble ${meta.showAvatar ? '' : 'tgw-bubble-grouped'}`} tabIndex={-1}>
                {post.metadata?.priority?.priority === 'urgent' && <div className="tgw-msg-priority">Urgent</div>}
                {post.props?.tgw_forwarded_from && (
                    <div className="tgw-msg-forwarded">Forwarded from {post.props.tgw_forwarded_name || 'another chat'}</div>
                )}
                {meta.showAuthor && !meta.isOutgoing && isGroup && (
                    <div className="tgw-msg-author" style={{color: colorForKey(post.user_id)}}>{author ? displayName(author) : 'Unknown'}</div>
                )}
                {rootPost && (
                    <button
                        type="button"
                        className="tgw-msg-reply-preview"
                        onClick={() => onOpenThread(rootPost)}
                    >
                        <span className="tgw-msg-reply-author">{replyAuthorName(rootPost, myId)}</span>
                        <span className="tgw-msg-reply-text"><EmojiText text={toPlainPreview(rootPost.message, 120) || attachmentSummary(filesOfPost(rootPost)) || 'Attachment'}/></span>
                    </button>
                )}
                <MessageBody
                    message={post.message}
                    postId={post.id}
                    mentionKeys={mentionKeys}
                    className="tgw-message-text"
                    onTaskToggle={post.user_id === myId && !post._pending && !post._failed ? (index, checked) => {
                        const taskLine = /(^|\n)(\s*[-*+]\s+\[)( |x|X)(\]\s+)/gm;
                        let current = 0;
                        const updated = (post.message || '').replace(taskLine, (match, prefix, before, state, after) => {
                            if (current++ !== index) {
                                return match;
                            }
                            return `${prefix}${before}${checked ? 'x' : ' '}${after}`;
                        });
                        if (updated !== post.message) {
                            api.patchPost(post.id, {message: updated}).catch((error: any) => {
                                actions.toast(error?.message || 'Could not update the task', 'error');
                            });
                        }
                    } : undefined}
                />
                <PostAttachments attachments={post.props?.attachments}/>
                {files.length > 0 && (
                    <div className="tgw-attachments">
                        {files.map((file) => (
                            <Attachment key={file.id} file={file} post={post} onOpenImage={() => actions.setUI({imageViewer: {post, fileId: file.id}})}/>
                        ))}
                    </div>
                )}
                {reactions.length > 0 && (
                    <div className="tgw-reactions">
                        {summariseReactions(reactions, customEmoji).map((group) => (
                            <button
                                type="button"
                                key={group.emoji_name}
                                className={`tgw-reaction ${group.mine ? 'tgw-reaction-mine' : ''}`}
                                title={group.users.join(', ')}
                                disabled={quick}
                                onClick={() => onToggleReaction(post, group.reaction)}
                            >
                                <ReactionEmoji name={group.emoji_name} customEmoji={customEmoji}/>
                                <span>{group.count}</span>
                            </button>
                        ))}
                    </div>
                )}
                <div className="tgw-msg-meta">
                    {post.edit_at > 0 && <span className="tgw-msg-edited" title={formatTime(post.edit_at, timeFormat)}>edited</span>}
                    {post.is_pinned && <span className="tgw-msg-edited">pinned</span>}
                    <RelativeTimeTooltip timestamp={post.create_at} className="tgw-msg-time">
                        {formatMessageStamp(post.create_at, timeFormat)}
                    </RelativeTimeTooltip>
                    {/* Telegram shows view tallies on group/channel-style chats only — in a
                        direct message the read receipt (the double check below) already says
                        "they saw it", and a number next to every bubble is noise. The view
                        tracking itself keeps running everywhere: receipts depend on it. */}
                    {otherViewCount > 0 && channel.type !== 'D' && (
                        <span className="tgw-msg-views-wrap" ref={viewersWrapRef}>
                            <button type="button" className="tgw-msg-views" onClick={toggleViewers} title="See who viewed this post" aria-expanded={showViewers}>
                            <IconEye size={14}/>
                            {otherViewCount}
                            </button>
                            {showViewers && (
                                <div
                                    className={`tgw-msg-viewers ${viewersPlacement === 'below' ? 'tgw-msg-viewers-below' : ''}`}
                                    role="dialog"
                                    aria-label="Post viewers"
                                    style={{maxHeight: `${viewersMaxHeight}px`}}
                                >
                                    <div className="tgw-msg-viewers-title">Seen by</div>
                                    <input
                                        className="tgw-msg-viewers-search"
                                        type="search"
                                        aria-label="Search viewers"
                                        placeholder="Search people"
                                        value={viewerSearch}
                                        onChange={(event) => setViewerSearch(event.currentTarget.value)}
                                    />
                                    <div className="tgw-msg-viewers-list">
                                        {viewersLoading && <div className="tgw-msg-viewers-empty">Loading…</div>}
                                        {!viewersLoading && listedViewers.length === 0 && <div className="tgw-msg-viewers-empty">No viewer details available</div>}
                                        {!viewersLoading && listedViewers.length > 0 && matchingViewers.length === 0 && <div className="tgw-msg-viewers-empty">No matching viewers</div>}
                                        {matchingViewers.map(({user, viewedAt}) => (
                                            <button type="button" className="tgw-msg-viewer" key={user.id} onClick={() => {setShowViewers(false); actions.openUserChat(user.id);}} title={`Open chat with ${displayName(user)}`}>
                                                <Avatar userId={user.id} name={displayName(user)} size={24} status=""/>
                                                <span>{displayName(user) || user.username}</span>
                                                {viewedAt > 0 && <time dateTime={new Date(viewedAt).toISOString()}>{formatDateSeparator(viewedAt, timeFormat)} {formatTime(viewedAt, timeFormat)}</time>}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </span>
                    )}
                    {meta.isOutgoing && (
                        <span className="tgw-msg-status">
                            {post._failed ? <IconWarning size={14}/> : post._pending ? <IconClock size={14}/> : otherViewCount > 0 ? <IconCheckDouble size={16}/> : <IconCheck size={16}/>}
                        </span>
                    )}
                </div>
                {!quick && post.reply_count > 0 && (
                    <button type="button" className="tgw-thread-link" onClick={() => onOpenThread(post)}>
                        {post.reply_count} {post.reply_count === 1 ? 'reply' : 'replies'}
                    </button>
                )}
            </div>

            <div className="tgw-msg-toolbar" hidden={quick}>
                <button
                    type="button"
                    title="Add reaction"
                    onPointerEnter={(event) => {
                        if (event.pointerType === 'touch') return;
                        const button = event.currentTarget;
                        reactionHoverTimer.current = window.setTimeout(() => openReactionPicker(button, false), REACTION_HOVER_MS);
                    }}
                    onPointerLeave={cancelReactionHover}
                    onPointerDown={cancelReactionHover}
                    onClick={(event) => {
                        cancelReactionHover();
                        openReactionPicker(event.currentTarget, true);
                    }}
                >
                    <IconEmoji size={18}/>
                </button>
                <button type="button" title="Reply" onClick={() => actions.startReply(post)}>
                    <IconReply size={16}/>
                </button>
                <button
                    type="button"
                    title="More"
                    onClick={(event) => onContextMenu(event, post)}
                >
                    <IconMore size={18}/>
                </button>
            </div>
        </div>
    );
}

/** Mattermost message attachments use the Slack-compatible attachment shape in post.props. */
export function PostAttachments({attachments}: {attachments?: any[]}) {
    if (!Array.isArray(attachments) || !attachments.length) {
        return null;
    }
    return <div className="tgw-post-attachments">{attachments.map((attachment, index) => {
        if (!attachment || typeof attachment !== 'object') {
            return null;
        }
        const fields = Array.isArray(attachment.fields) ? attachment.fields : [];
        const hasDetails = Boolean(attachment.text || fields.length || attachment.footer);
        const titleIsSummary = hasDetails && !attachment.title_link;
        return <section className="tgw-post-attachment" key={attachment.id || index} style={attachment.color ? {borderLeftColor: attachment.color} : undefined}>
            {attachment.pretext && <MessageBody message={String(attachment.pretext)} className="tgw-post-attachment-pretext"/>}
            {attachment.author_name && <div className="tgw-post-attachment-author">{attachment.author_link ? <a href={safeLinkURL(attachment.author_link)} target="_blank" rel="noopener noreferrer">{attachment.author_name}</a> : attachment.author_name}</div>}
            {attachment.title && !titleIsSummary && <div className="tgw-post-attachment-title">{attachment.title_link ? <a href={safeLinkURL(attachment.title_link)} target="_blank" rel="noopener noreferrer">{attachment.title}</a> : attachment.title}</div>}
            {hasDetails && (
                <details className="tgw-post-attachment-details">
                    <summary className="tgw-post-attachment-title">{(titleIsSummary && attachment.title) || 'Details'}</summary>
                    {attachment.text && <MessageBody message={String(attachment.text)} className="tgw-post-attachment-text"/>}
                    {!!fields.length && <div className="tgw-post-attachment-fields">{fields.map((field: any, fieldIndex: number) => <div className={field?.short ? 'tgw-post-attachment-field tgw-post-attachment-field-short' : 'tgw-post-attachment-field'} key={field?.title || fieldIndex}><strong>{field?.title}</strong><MessageBody message={String(field?.value || '')} className="tgw-post-attachment-field-value"/></div>)}</div>}
                    {attachment.footer && <div className="tgw-post-attachment-footer">{attachment.footer}</div>}
                </details>
            )}
            {attachment.image_url && <AttachmentImage url={attachment.image_url} alt={String(attachment.image_alt || attachment.title || '')}/>}
        </section>;
    })}</div>;
}

// External attachment URLs cannot silently contact a tracking origin. Same-origin
// URLs (including server-proxied images) render normally; direct external loads
// require a deliberate choice for this exact URL and never send a referrer.
function AttachmentImage({url, alt}: {url: unknown; alt: string}) {
    const src = safeImageURL(url);
    const [approved, setApproved] = useState('');
    if (!src) return null;
    if (new URL(src).origin !== window.location.origin && approved !== src) {
        return <button type="button" className="tgw-link-button" onClick={() => setApproved(src)}>Load external image</button>;
    }
    return <img className="tgw-post-attachment-image" src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"/>;
}

function replyAuthorName(post: MMPost, myId: string): string {
    if (post.user_id === myId) {
        return 'You';
    }
    const state = getState();
    const user = state.entities?.users?.profiles?.[post.user_id];
    return user ? displayName(user) : 'User';
}

/** Computes relative age only after hover, keeping the cost out of large message-list renders. */
function RelativeTimeTooltip({timestamp, className, children}: {timestamp: number; className: string; children: React.ReactNode}) {
    const [relativeAge, setRelativeAge] = useState('');
    const loadRelativeAge = useCallback(() => {
        if (relativeAge) {
            return;
        }
        const elapsed = Math.max(0, Date.now() - timestamp);
        const minutes = Math.floor(elapsed / 60_000);
        const hours = Math.floor(elapsed / 3_600_000);
        const days = Math.floor(elapsed / 86_400_000);
        const age = minutes < 1 ? 'just now'
            : minutes < 60 ? `${minutes} minute${minutes === 1 ? '' : 's'} ago`
                : hours < 24 ? `${hours} hour${hours === 1 ? '' : 's'} ago`
                    : `${days} day${days === 1 ? '' : 's'} ago`;
        setRelativeAge(age);
    }, [relativeAge, timestamp]);
    return <span className={`${className} tgw-relative-time`} data-tooltip={relativeAge || undefined} onMouseEnter={loadRelativeAge}>{children}</span>;
}

function buildMentionKeys(me?: {username?: string; first_name?: string; last_name?: string; nickname?: string}) {
    if (!me) {
        return [];
    }
    const keys: Array<{key: string}> = [];
    if (me.username) {
        keys.push({key: `@${me.username}`});
    }
    [me.nickname, me.first_name, me.last_name].forEach((value) => {
        if (value && value.trim().length > 1) {
            keys.push({key: value.trim()});
        }
    });
    return keys;
}

export function filesOfPost(post: MMPost): MMFileInfo[] {
    if (post.metadata?.files?.length) {
        return post.metadata.files;
    }
    const state = getState();
    const store = state.entities?.files?.files || {};
    return (post.file_ids || []).map((id) => store[id]).filter(Boolean) as MMFileInfo[];
}

export function Attachment({file, post, onOpenImage}: {file: MMFileInfo; post: MMPost; onOpenImage: () => void}) {
    const {actions} = useTg();
    const previewable = !!filePreviewKind(file);
    const kind = fileKindOf(file.mime_type || file.name);
    const url = api.fileURL(file.id);
    // The 480px /thumbnail is visibly pixelated at the bubble's display size — render the
    // 1024px /preview instead. Clicking still opens the full-resolution file in the viewer.
    const thumbnail = api.previewURL(file.id);
    const voice = post.props?.voice as {fileId?: string; durationMs?: number; levels?: number[]} | undefined;

    // The server re-detects our webm recordings as video/webm, so anything that is audio, was
    // recorded by us (voice-message-* name) or is referenced from post.props.voice keeps the
    // voice player no matter what the stored mime type says.
    if (kind === 'audio' || isVoiceFileName(file.name) || (voice && voice.fileId === file.id)) {
        // Audio attachments render as a Telegram-style voice player (waveform + duration) driven
        // by the recorded metadata in post.props.voice, with the file itself as the audio source.
        return <VoiceMessage file={file} voice={voice}/>;
    }

    if (kind === 'image') {
        return (
            <button type="button" className="tgw-attachment-image" onClick={onOpenImage}>
                <img src={thumbnail} alt={file.name} loading="lazy" decoding="async" draggable={false}/>
            </button>
        );
    }
    if (kind === 'video') {
        return (
            <div className="tgw-attachment-video">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video src={url} controls preload="metadata"/>
            </div>
        );
    }
    return (
        <a className="tgw-attachment-file" href={api.fileDownloadURL(file.id)} download={file.name}
            aria-label={previewable ? `Preview ${file.name}` : undefined}
            onClick={previewable ? (event) => {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                actions.openModal('filePreview', {file, post});
            } : undefined}>
            <span className={`tgw-file-icon tgw-file-${kind}`}>{file.extension ? file.extension.slice(0, 4).toUpperCase() : 'FILE'}</span>
            <span className="tgw-file-meta">
                <span className="tgw-file-name">{file.name}</span>
                <span className="tgw-file-size">{formatBytes(file.size)}</span>
            </span>
            <IconDownload size={18}/>
        </a>
    );
}

/** Stable pseudo-waveform for voice files that were recorded elsewhere (no props.voice). */
function syntheticLevels(seed: string, count: number): number[] {
    let hash = 0;
    for (let index = 0; index < seed.length; index++) {
        hash = (hash * 31 + seed.charCodeAt(index)) | 0;
    }
    const levels: number[] = [];
    for (let index = 0; index < count; index++) {
        hash = (hash * 1664525 + 1013904223) | 0;
        levels.push(0.3 + (((hash >>> 16) & 0xffff) / 0xffff) * 0.7);
    }
    return levels;
}

/** Playback speed cycle, like Telegram's voice player (1x → 1.5x → 2x). */
const VOICE_SPEEDS = [1, 1.5, 2];

export function VoiceMessage({file, voice}: {file: MMFileInfo; voice?: {fileId?: string; durationMs?: number; levels?: number[]}}) {
    const url = api.fileURL(file.id);
    const audioRef = useRef<HTMLAudioElement>(null);
    const [playing, setPlaying] = useState(false);
    const [progress, setProgress] = useState(0);
    const [currentMs, setCurrentMs] = useState(0);
    const [speed, setSpeed] = useState(1);
    const [durationMs, setDurationMs] = useState(voice?.durationMs || 0);

    const levels = useMemo(() => {
        const provided = voice?.levels?.length ? voice.levels : null;
        if (provided) {
            const max = Math.max(...provided, 0.0001);
            return provided.map((value) => Math.max(0.1, value / max));
        }
        return syntheticLevels(file.id, 42);
    }, [file.id, voice]);
    const played = Math.round(progress * levels.length);

    const toggle = () => {
        const element = audioRef.current;
        const next = !playing;
        setPlaying(next);
        if (!element) {
            return;
        }
        if (next) {
            // Restart from the top after the clip finished, like Telegram does.
            if (element.ended) {
                element.currentTime = 0;
                setCurrentMs(0);
                setProgress(0);
            }
            element.playbackRate = speed;
            const result = element.play();
            if (result && typeof result.catch === 'function') {
                result.catch(() => setPlaying(false));
            }
        } else {
            element.pause();
        }
    };

    const cycleSpeed = () => {
        const next = VOICE_SPEEDS[(VOICE_SPEEDS.indexOf(speed) + 1) % VOICE_SPEEDS.length];
        setSpeed(next);
        const element = audioRef.current;
        if (element) {
            element.playbackRate = next;
        }
    };

    const onSeek = (event: React.MouseEvent<HTMLDivElement>) => {
        const element = audioRef.current;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (!element || !bounds.width || !isFinite(element.duration) || element.duration <= 0) {
            return;
        }
        const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
        element.currentTime = ratio * element.duration;
        setProgress(ratio);
        setCurrentMs(ratio * element.duration * 1000);
    };

    return (
        <div className="tgw-voice" data-file-id={file.id}>
            <audio
                ref={audioRef}
                src={url}
                preload="metadata"
                onTimeUpdate={() => {
                    const element = audioRef.current;
                    if (element && isFinite(element.duration) && element.duration > 0) {
                        setProgress(element.currentTime / element.duration);
                        setCurrentMs(element.currentTime * 1000);
                    }
                }}
                onLoadedMetadata={() => {
                    const element = audioRef.current;
                    if (element && isFinite(element.duration) && element.duration > 0 && !voice?.durationMs) {
                        setDurationMs(element.duration * 1000);
                    }
                }}
                onEnded={() => {
                    setPlaying(false);
                    setProgress(0);
                    setCurrentMs(0);
                }}
            />
            <button
                type="button"
                className={`tgw-voice-play ${playing ? 'tgw-voice-playing' : ''}`}
                title={playing ? 'Pause voice message' : 'Play voice message'}
                onClick={toggle}
            >
                {playing ? <IconPause size={20}/> : <IconPlay size={20}/>}
            </button>
            <div className="tgw-voice-body">
                <div className="tgw-voice-wave" onClick={onSeek} role="presentation">
                    {levels.map((level, index) => (
                        <span
                            key={index}
                            className={`tgw-voice-bar ${index < played ? 'tgw-voice-bar-on' : ''}`}
                            style={{height: `${Math.max(18, Math.round(level * 100))}%`}}
                        />
                    ))}
                </div>
                <div className="tgw-voice-footer">
                    {/* Telegram ticks over to the elapsed time while playing. */}
                    <span className="tgw-voice-duration">{formatDuration(playing ? currentMs : durationMs)}</span>
                    <button type="button" className="tgw-voice-speed" title="Playback speed" onClick={cycleSpeed}>
                        {speed}x
                    </button>
                </div>
            </div>
        </div>
    );
}

export function ReactionEmoji({name, customEmoji}: {name: string; customEmoji: Record<string, {id: string}>}) {
    const custom = customEmoji?.[name];
    if (custom) {
        return <img loading="lazy" decoding="async" className="tgw-reaction-emoji" src={api.customEmojiImageURL(custom.id)} alt={`:${name}:`}/>;
    }
    const char = emojiChar(name);
    return char ? <Emoji char={char} className="tgw-reaction-emoji"/> : <span className="tgw-reaction-label">{`:${name}:`}</span>;
}

interface ReactionGroup {
    emoji_name: string;
    count: number;
    mine: boolean;
    users: string[];
    reaction: MMReaction;
}

function summariseReactions(reactions: MMReaction[], customEmoji: Record<string, any>): ReactionGroup[] {
    const state = getState();
    const myId = state.entities?.users?.currentUserId || '';
    const groups = new Map<string, ReactionGroup>();
    reactions.forEach((reaction) => {
        const existing = groups.get(reaction.emoji_name);
        const user = state.entities?.users?.profiles?.[reaction.user_id];
        const name = user ? displayName(user) : reaction.user_id;
        if (existing) {
            existing.count += 1;
            existing.mine = existing.mine || reaction.user_id === myId;
            existing.users.push(name);
        } else {
            groups.set(reaction.emoji_name, {
                emoji_name: reaction.emoji_name,
                count: 1,
                mine: reaction.user_id === myId,
                users: [name],
                reaction,
            });
        }
    });
    return Array.from(groups.values());
}
