// Root component of the Telegram Web UI: context provider, overlay shell, global state and the
// toast / context menu / modal layers.

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {getFolderConfig, refreshFolders, startFolders, subscribeFolders} from '../mm/folders';
import {api} from '../mm/api';
import {canSaveFileAs, saveFileAs} from '../mm/file-download';
import {getBlock, getReactions, loadChannel, receivePost, receiveReaction} from '../mm/posts';
import {rememberEmoji} from '../mm/recent-emoji';
import {getAllChats, getChatSummary, getMyId, getSiteURL, getTabs, getTimeFormat} from '../mm/selectors';
import {getState, readLocal, useSelector, writeLocal} from '../mm/store';
import {getSettings, subscribeSettings} from '../mm/settings';
import {copyToClipboard, displayName, formatDateSeparator, formatTime, toPlainPreview} from '../mm/utils';
import {markPostUnread} from '../mm/unread';
import type {MMChannel, MMPost, MMReaction} from '../mm/types';
import {ChatView} from './ChatView';
import {deferred} from './deferred';
import {EmojiPicker} from './EmojiPicker';
import {invalidateTodos} from '../mm/todos';
import {Menu} from './menu';
import type {MenuEntry, MenuItem} from './menu';
import {ReactionEmoji, filesOfPost} from './MessageList';
import {ReactionStrip} from './ReactionStrip';
import {Sidebar} from './Sidebar';
import {TgContext} from './context';
import type {TgActions, TgUIState} from './context';
import {Avatar} from './primitives';
import {bindScopedSelectAll} from './select-all';
import {bindTypeToCompose} from './type-to-compose';
import {bindForwardDrag} from './forward-drag';

const QuickChat = deferred(() => import(/* webpackChunkName: "quickchat" */ './QuickChat').then((module) => module.QuickChat), 'quick chat');
const InfoPanel = deferred(() => import(/* webpackChunkName: "infopanel" */ './InfoPanel').then((module) => module.InfoPanel), 'chat information');
const TodoPanel = deferred(() => import(/* webpackChunkName: "todopanel" */ './TodoPanel').then((module) => module.TodoPanel), 'TODO list');
const SharedFilesPanel = deferred(() => import(/* webpackChunkName: "sharedfilespanel" */ './SharedFilesPanel').then((module) => module.SharedFilesPanel), 'shared files');
const SearchPanel = deferred(() => import(/* webpackChunkName: "searchpanel" */ './SearchPanel').then((module) => module.SearchPanel), 'search results');
const ThreadPanel = deferred(() => import(/* webpackChunkName: "threadpanel" */ './ThreadPanel').then((module) => module.ThreadPanel), 'thread');
const Modals = deferred(() => import(/* webpackChunkName: "modals" */ './Modals').then((module) => module.Modals), 'dialog');
const ConfirmModal = deferred(() => import(/* webpackChunkName: "modals" */ './Modals').then((module) => module.ConfirmModal), 'confirmation');
const ImageViewer = deferred(() => import(/* webpackChunkName: "imageviewer" */ './ImageViewer').then((module) => module.ImageViewer), 'image viewer');

interface Toast {
    id: number;
    message: string;
    kind: 'info' | 'error' | 'success';
}

type ReactionPickerTarget = {post: MMPost} & ({anchor: HTMLButtonElement} | {x: number; y: number});

const INITIAL_UI: TgUIState = {
    selectedChannelId: '',
    chatSeq: 0,
    activeTabId: '__all',
    search: '',
    searchOpen: false,
    infoOpen: false,
    filesOpen: false,
    todosOpen: false,
    menuOpen: false,
    settingsAnchor: null,
    modal: null,
    modalPayload: undefined,
    confirm: null,
    replyTo: null,
    editing: null,
    contextMenu: null,
    imageViewer: null,
    highlightedPostId: null,
    threadRootId: null,
    mobilePane: 'list',
};

function useSettingsState() {
    const [settings, setSettings] = useState(getSettings());
    useEffect(() => subscribeSettings(() => setSettings({...getSettings()})), []);
    return settings;
}

function useIsMobile(): boolean {
    const [isMobile, setIsMobile] = useState(() => window.innerWidth < 900);
    useEffect(() => {
        const onResize = () => setIsMobile(window.innerWidth < 900);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);
    return isMobile;
}

export function TelegramUI() {
    const settings = useSettingsState();
    const isMobile = useIsMobile();
    const [ui, setUIState] = useState<TgUIState>(() => ({...INITIAL_UI, selectedChannelId: readLocal('tgw.lastChannel', '')}));
    const latestUI = useRef(ui);
    latestUI.current = ui;
    const chatClosed = useRef(false);
    const [toasts, setToasts] = useState<Toast[]>([]);
    const [contextMenu, setContextMenu] = useState<{x: number; y: number; items: MenuEntry[]} | null>(null);
    const [reactionPicker, setReactionPicker] = useState<ReactionPickerTarget | null>(null);
    const closeReactionPicker = useCallback(() => setReactionPicker(null), []);
    const toastId = useRef(0);
    const overlayRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const root = overlayRef.current;
        if (!root) return undefined;
        const unbindSelectAll = bindScopedSelectAll(root);
        const unbindTypeToCompose = bindTypeToCompose(root);
        return () => {
            unbindSelectAll();
            unbindTypeToCompose();
        };
    }, [settings.mode]);

    const me = useSelector((state) => state.entities?.users?.profiles?.[state.entities?.users?.currentUserId]);
    const userId = useSelector(getMyId);
    const [, renderFolders] = useState(0);
    useEffect(() => {
        const unsubscribe = subscribeFolders(() => renderFolders((revision) => revision + 1));
        const stop = startFolders(userId);
        return () => { unsubscribe(); stop(); };
    }, [userId]);
    const folders = getFolderConfig();
    const tabs = useSelector((state) => getTabs(state, folders));
    const timeFormat = useSelector(getTimeFormat);
    const mmCurrentChannelId = useSelector((state) => state.entities?.channels?.currentChannelId);
    const channel = useSelector((state) => (ui.selectedChannelId ? state.entities?.channels?.channels?.[ui.selectedChannelId] : undefined));
    const connection = useSelector((state) => state.websocket?.connected);
    useEffect(() => {
        const refresh = () => { invalidateTodos(); void refreshFolders(); };
        window.addEventListener('focus', refresh);
        window.addEventListener('online', refresh);
        invalidateTodos();
        return () => { window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh); };
    }, [connection]);
    const [fallbackChannel, setFallbackChannel] = useState<MMChannel | undefined>(undefined);

    // Channels that were just created are not in the store yet: fetch them once.
    useEffect(() => {
        if (!ui.selectedChannelId || channel || fallbackChannel?.id === ui.selectedChannelId) {
            return;
        }
        let cancelled = false;
        api.getChannel(ui.selectedChannelId)
            .then((fetched) => {
                if (!cancelled) {
                    setFallbackChannel(fetched);
                }
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [ui.selectedChannelId, channel, fallbackChannel]);

    const activeChannel = channel || (fallbackChannel?.id === ui.selectedChannelId ? fallbackChannel : undefined);

    const setUI = useCallback((patch: Partial<TgUIState>) => {
        setUIState((current) => ({...current, ...patch}));
    }, []);

    const toast = useCallback((message: string, kind: 'info' | 'error' | 'success' = 'info') => {
        toastId.current += 1;
        const id = toastId.current;
        setToasts((current) => [...current, {id, message, kind}]);
        setTimeout(() => setToasts((current) => current.filter((entry) => entry.id !== id)), 4000);
    }, []);

    const forwardPost = useCallback(async (postId: string, channelId: string) => {
        try {
            await api.forwardPost(postId, channelId);
            toast('Message forwarded', 'success');
            return true;
        } catch (error: any) {
            toast(error?.message || 'Could not forward the message', 'error');
            return false;
        }
    }, [toast]);

    useEffect(() => {
        const root = overlayRef.current;
        if (root && settings.mode === 'on' && !isMobile) return bindForwardDrag(root, forwardPost);
        return undefined;
    }, [settings.mode, isMobile, forwardPost]);

    // Push the Mattermost route for the open chat so reloads, deep links, notifications and the
    // back button all agree with what the overlay is showing.
    const syncRoute = useCallback((target?: MMChannel) => {
        if (!target) {
            return;
        }
        try {
            const webapp = (window as any).WebappUtils;
            const history = webapp?.browserHistory || (window as any).browserHistory;
            if (!history?.push) {
                return;
            }
            const state = getState();
            // Direct/group messages carry no team_id of their own; they live under the current team.
            const team = state.entities?.teams?.teams?.[target.team_id] || state.entities?.teams?.teams?.[state.entities?.teams?.currentTeamId];
            const basename = (window as any).basename || '';
            let path = '';
            if (target.type === 'D') {
                const myId = state.entities?.users?.currentUserId;
                const members = (target.name || '').split('__');
                const peerId = members.find((id) => id && id !== myId) ||
                    (myId && members.length === 2 && members.every((id) => id === myId) ? myId : undefined);
                const peer = peerId ? state.entities?.users?.profiles?.[peerId] : undefined;
                path = `/${team?.name}/messages/@${peer?.username || peerId}`;
            } else if (target.type === 'G') {
                path = `/${team?.name}/messages/${target.name}`;
            } else {
                path = `/${team?.name}/channels/${target.name}`;
            }
            if (path.includes('undefined')) {
                return;
            }
            history.push(`${basename}${path}`);
        } catch (error) {
            // eslint-disable-next-line no-console
            console.warn('[telegram-web-ui] could not sync the Mattermost route', error);
        }
    }, []);

    const openChat = useCallback((channelId: string, opts: {keepSearch?: boolean; postId?: string} = {}) => {
        chatClosed.current = false;
        setReactionPicker(null);
        const state = getState();
        const target = state.entities?.channels?.channels?.[channelId];
        const summary = getChatSummary(state, channelId);
        setUIState((current) => ({
            ...current,
            selectedChannelId: channelId,
            unreadEntry: {channelId, lastViewedAt: summary?.unread > 0 || summary?.mentions > 0 ? summary.lastViewedAt || 0 : null},
            chatSeq: current.chatSeq + 1,
            search: opts.keepSearch ? current.search : '',
            searchOpen: false,
            todosOpen: channelId === current.selectedChannelId ? current.todosOpen : false,
            todoLinkedPost: channelId === current.selectedChannelId ? current.todoLinkedPost : null,
            mobilePane: 'chat',
            highlightedPostId: opts.postId || null,
            replyTo: null,
            editing: null,
            threadRootId: null,
        }));
        writeLocal('tgw.lastChannel', channelId);
        // Load the chat first, then make sure a jumped-to message (search hit, permalink) is in
        // the cache: hits older than the first loaded page do not exist for the message list,
        // and the chat would just open at the bottom instead of landing on the clicked message.
        loadChannel(channelId)
            .then(() => {
                const postId = opts.postId;
                if (postId && !getBlock(channelId)?.posts[postId]) {
                    api.getPost(postId)
                        .then((loaded) => {
                            if (loaded && loaded.id && loaded.channel_id) {
                                receivePost(loaded);
                            }
                        })
                        .catch(() => undefined);
                }
            })
            .catch(() => undefined);
        api.viewChannel(channelId).catch(() => undefined);
        setFallbackChannel(undefined);
        syncRoute(target);
    }, [syncRoute]);

    const toggleQuickReaction = useCallback((post: MMPost, emojiName: string) => {
        const myUserId = getMyId(getState());
        if (!myUserId || !emojiName) return;

        const mine = getReactions(getBlock(post.channel_id), post.id)
            .some((reaction) => reaction.user_id === myUserId && reaction.emoji_name === emojiName);
        const optimistic: MMReaction = {user_id: myUserId, post_id: post.id, emoji_name: emojiName, create_at: Date.now()};
        // The websocket echoes the authoritative record. Restore the previous state if the API rejects the change.
        receiveReaction(optimistic, !mine);
        if (!mine) rememberEmoji(emojiName);
        const call = mine ? api.removeReaction(myUserId, post.id, emojiName) : api.addReaction(myUserId, post.id, emojiName);
        call.catch(() => {
            receiveReaction(optimistic, mine);
            toast('Could not update the reaction', 'error');
        });
    }, [toast]);

    const actions: TgActions = useMemo(() => ({
        setUI,
        openChat,
        closeChat: (channelId) => {
            const current = latestUI.current;
            if (current.quickChatId === channelId) {
                setUI({quickChatId: undefined});
                return;
            }
            // A mark-unread request may finish after the user switches to another chat.
            if (current.selectedChannelId !== channelId) {
                return;
            }
            chatClosed.current = true;
            writeLocal('tgw.lastChannel', '');
            setUI({selectedChannelId: '', unreadEntry: undefined, mobilePane: 'list',
                infoOpen: false, filesOpen: false, todosOpen: false, todoLinkedPost: null, searchOpen: false,
                replyTo: null, editing: null, threadRootId: null,
                highlightedPostId: null, contextMenu: null, imageViewer: null});
            setContextMenu(null);
            setReactionPicker(null);
        },
        openQuickChat: (channelId) => setUI({quickChatId: channelId}),
        openUserChat: (userId) => {
            if (!me?.id || !userId) {
                return;
            }
            api.createDirectChannel([me.id, userId])
                .then((direct) => openChat(direct.id))
                .catch(() => toast('Could not open the conversation', 'error'));
        },
        // Going back to the list also drops the right-hand panels: on a phone the files panel
        // sits on top of the chat, so leaving it open would cover the list we just revealed.
        backToList: () => setUI({mobilePane: 'list', filesOpen: false, todosOpen: false, todoLinkedPost: null}),
        openModal: (modal, payload) => setUI({modal, modalPayload: payload}),
        closeModal: () => setUI({modal: null, modalPayload: undefined}),
        askConfirm: (dialog) => setUI({confirm: dialog}),
        toast,
        forwardPost,
        startReply: (post) => setUI({replyTo: post, editing: null}),
        startEditing: (post) => setUI({editing: post, replyTo: null}),
        openContextMenu: (target) => {
            if (!target) {
                setContextMenu(null);
                return;
            }
            setReactionPicker(null);
            const menuItems = buildPostMenu(target.post, {
                todo: (post) => {
                    if (latestUI.current.selectedChannelId !== post.channel_id) openChat(post.channel_id);
                    setUI({todosOpen: true, filesOpen: false, infoOpen: false, threadRootId: null, todoLinkedPost: post, mobilePane: 'chat'});
                },
                reply: (post) => setUI({replyTo: post, editing: null}),
                edit: (post) => setUI({editing: post, replyTo: null}),
                del: (post) => setUI({
                    confirm: {
                        title: 'Delete this message?',
                        body: toPlainPreview(post.message, 120) || 'This message will be removed for everyone.',
                        confirmLabel: 'Delete',
                        danger: true,
                        onConfirm: () => {
                            api.deletePost(post.id)
                                .then(() => toast('Message deleted', 'success'))
                                .catch(() => toast('You are not allowed to delete this message', 'error'));
                        },
                    },
                }),
                react: (post) => setReactionPicker({post, x: target.x, y: target.y}),
                quickReact: toggleQuickReaction,
                thread: (post) => setUI({threadRootId: post.root_id || post.id}),
                forward: (post) => setUI({modal: 'forward', modalPayload: {post}}),
                markUnread: (post) => {
                    markPostUnread(post)
                        .then((ok) => {
                            if (ok) {
                                toast('Marked as unread', 'success');
                            } else {
                                toast('Could not mark as unread', 'error');
                            }
                        })
                        .catch(() => toast('Could not mark as unread', 'error'));
                },
                toast,
                openChat,
                openUserChat: (userId) => {
                    if (!me?.id || !userId) {
                        return;
                    }
                    api.createDirectChannel([me.id, userId])
                        .then((direct) => openChat(direct.id))
                        .catch(() => toast('Could not open the conversation', 'error'));
                },
            }, target.url);
            setContextMenu({x: target.x, y: target.y, items: menuItems});
        },
        openReactionPicker: (post, x, y) => setReactionPicker({post, x, y}),
        openReactionStrip: (post, anchor) => setReactionPicker((current) => current && 'anchor' in current && current.anchor === anchor ? current : {post, anchor}),
        setTab: (tabId) => setUI({activeTabId: tabId, search: '', searchOpen: false}),
        refreshChats: () => setUI({}),
        disableUI: () => {
            // The plugin exposes this through index.tsx (which flips the setting).
            (window as any).dispatchEvent(new CustomEvent('tgw:disable'));
        },
    }), [me?.id, openChat, setUI, toast, forwardPost, toggleQuickReaction]);

    // Keep the selected chat in sync with the Mattermost app (notification clicks, deep links).
    const hostSyncPrimed = useRef(false);
    useEffect(() => {
        if (!mmCurrentChannelId) {
            return;
        }
        if (!hostSyncPrimed.current) {
            hostSyncPrimed.current = true;
            // The first host channel is whatever the host webapp had open before the overlay
            // loaded — it must not stomp the chat restored from the previous session. Later
            // host-side navigations (notifications, deep links, URL edits) still follow.
            if (ui.selectedChannelId && ui.selectedChannelId !== mmCurrentChannelId) {
                return;
            }
        }
        const state = getState();
        const isMember = !!state.entities?.channels?.myMembers?.[mmCurrentChannelId];
        if (!isMember) {
            return;
        }
        chatClosed.current = false;
        writeLocal('tgw.lastChannel', mmCurrentChannelId);
        setUIState((current) => (current.selectedChannelId === mmCurrentChannelId ? current : {...current, selectedChannelId: mmCurrentChannelId}));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only react to host channel changes; the mount-time selection is read on the first run
    }, [mmCurrentChannelId]);

    // Pick a sensible chat on first paint.
    useEffect(() => {
        if (!settings.mode || settings.mode !== 'on' || ui.selectedChannelId || chatClosed.current) {
            return;
        }
        const chats = getAllChats(getState());
        if (chats.length) {
            setUIState((current) => ({...current, selectedChannelId: chats[0].id}));
            writeLocal('tgw.lastChannel', chats[0].id);
        }
    }, [settings.mode, ui.selectedChannelId]);

    useEffect(() => {
        document.body.classList.toggle('tgw-root-active', settings.mode === 'on');
        return () => document.body.classList.remove('tgw-root-active');
    }, [settings.mode]);

    const value = useMemo(() => ({
        settings,
        ui,
        actions,
        tabs,
        folders,
        me,
        timeFormat,
        channel: activeChannel,
        isMobile,
    }), [settings, ui, actions, tabs, folders, me, timeFormat, activeChannel, isMobile]);

    if (settings.mode !== 'on') {
        return null;
    }

    return (
        <TgContext.Provider value={value}>
            {createPortal(
                <div ref={overlayRef} className={`tgw-root tgw-theme-${settings.theme} tgw-accent-${settings.accent} tgw-wallpaper-${settings.wallpaper} ${settings.appleEmoji ? 'tgw-use-apple-emoji' : ''} ${settings.compactMode ? 'tgw-compact' : ''} ${settings.glassyMode ? 'tgw-glassy' : ''} ${settings.animations ? '' : 'tgw-no-animations'}`}
                    style={{'--tgw-chat-list-font-size': settings.chatListFontSize + 'px', '--tgw-message-font-size': settings.messageFontSize + 'px'} as React.CSSProperties}>
                    <div className={`tgw-shell ${isMobile ? 'tgw-shell-mobile' : ''} ${isMobile && ui.mobilePane === 'chat' ? 'tgw-shell-chat-open' : ''}`}>
                        <Sidebar/>
                        {ui.searchOpen && ui.search.trim() ? <SearchPanel deferredCancel={() => actions.setUI({searchOpen: false})}/> : <ChatView/>}
                        {ui.threadRootId && activeChannel && (
                            <ThreadPanel
                                rootId={ui.threadRootId}
                                channel={activeChannel}
                                onClose={() => actions.setUI({threadRootId: null})}
                            />
                        )}
                        {ui.infoOpen && !ui.todosOpen && !ui.threadRootId && <InfoPanel deferredCancel={() => actions.setUI({infoOpen: false})}/>}
                        {ui.filesOpen && !ui.todosOpen && !ui.threadRootId && <SharedFilesPanel deferredCancel={() => actions.setUI({filesOpen: false})}/>}
                        {ui.todosOpen && !ui.threadRootId && <TodoPanel key={activeChannel?.id} deferredCancel={() => actions.setUI({todosOpen: false, todoLinkedPost: null})}/>}
                    </div>
                    {ui.quickChatId && <QuickChat key={ui.quickChatId} channelId={ui.quickChatId} deferredCancel={() => actions.setUI({quickChatId: undefined})}/>}
                    {ui.modal && <Modals deferredCancel={actions.closeModal}/>}
                    {ui.confirm && <ConfirmModal deferredCancel={() => actions.setUI({confirm: null})}/>}
                    {ui.imageViewer && <ImageViewer deferredCancel={() => actions.setUI({imageViewer: null})}/>}
                    {contextMenu && (
                        <Menu
                            x={contextMenu.x}
                            y={contextMenu.y}
                            items={contextMenu.items}
                            onClose={() => setContextMenu(null)}
                            // The reaction submenu uses the wider seen-list rows with avatars,
                            // full names, and timestamps.
                            width={contextMenu.items.some((item) => item !== 'separator' && (item.key === 'reactions' || item.key.startsWith('reaction-'))) ? 280 : 220}
                        />
                    )}
                    {reactionPicker && ('anchor' in reactionPicker ? (
                        <ReactionStrip key={reactionPicker.post.id} post={reactionPicker.post} anchor={reactionPicker.anchor}
                            onClose={closeReactionPicker} onPick={(name) => {
                                closeReactionPicker();
                                toggleQuickReaction(reactionPicker.post, name);
                            }}/>
                    ) : (
                        <div
                            className="tgw-floating-picker"
                            style={{
                                position: 'fixed',
                                left: Math.max(12, Math.min(reactionPicker.x - 200, window.innerWidth - 420)),
                                top: Math.max(60, Math.min(reactionPicker.y + 10, window.innerHeight - 430)),
                            }}
                        >
                            <EmojiPicker
                                onClose={closeReactionPicker}
                                onPick={(name) => {
                                    const myId = getState().entities?.users?.currentUserId;
                                    if (myId) {
                                        api.addReaction(myId, reactionPicker.post.id, name).catch(() => toast('Could not add the reaction', 'error'));
                                    }
                                    closeReactionPicker();
                                }}
                            />
                        </div>
                    ))}
                    <div className="tgw-toasts">
                        {toasts.filter((entry) => entry.message !== 'Microphone access denied').map((entry) => (
                            <div key={entry.id} className={`tgw-toast tgw-toast-${entry.kind}`}>{entry.message}</div>
                        ))}
                    </div>
                    <div className="tgw-toasts tgw-toasts-top-right">
                        {toasts.filter((entry) => entry.message === 'Microphone access denied').map((entry) => (
                            <div key={entry.id} className={`tgw-toast tgw-toast-${entry.kind}`}>{entry.message}</div>
                        ))}
                    </div>
                </div>,
                document.body,
            )}
        </TgContext.Provider>
    );
}

interface BuildMenuHandlers {
    todo: (post: MMPost) => void;
    reply: (post: MMPost) => void;
    edit: (post: MMPost) => void;
    del: (post: MMPost) => void;
    react: (post: MMPost) => void;
    /** One-tap reaction rows at the top of the menu; the handler toggles it on/off. */
    quickReact: (post: MMPost, emojiName: string) => void;
    thread: (post: MMPost) => void;
    forward: (post: MMPost) => void;
    markUnread: (post: MMPost) => void;
    toast: (message: string, kind?: 'info' | 'error' | 'success') => void;
    openChat: (channelId: string, opts?: {postId?: string}) => void;
    openUserChat: (userId: string) => void;
}

// Telegram's quick reactions: 🙏 👍 👎 💪 as one bare row on top of the post context menu —
// no captions, each emoji is the whole button.
const QUICK_REACTIONS = [
    {name: 'pray', char: '🙏'},
    {name: '+1', char: '👍'},
    {name: '-1', char: '👎'},
    {name: 'muscle', char: '💪'},
];

function buildPostMenu(post: MMPost | undefined, handlers: BuildMenuHandlers, url?: string): MenuEntry[] {
    if (!post) {
        return [];
    }
    const state = getState();
    const myId = state.entities?.users?.currentUserId || '';
    const isOwn = post.user_id === myId;
    const timeFormat = getTimeFormat(state);
    const customEmoji = state.entities?.emojis?.customEmoji || {};
    const joined = new Set(
        getReactions(getBlock(post.channel_id), post.id)
            .filter((reaction) => reaction.user_id === myId)
            .map((reaction) => reaction.emoji_name),
    );
    const items: MenuEntry[] = [
        // One row of bare emoji on top, Telegram-style; the emojis I already joined stay tinted,
        // so the same buttons double as a one-tap un-react.
        {
            key: 'quick-reactions',
            kind: 'emoji-row',
            emojis: QUICK_REACTIONS.map((entry) => ({name: entry.name, char: entry.char})),
            active: (name: string) => joined.has(name),
            onPick: (name: string) => handlers.quickReact(post, name),
        },
        'separator',
        {key: 'reply', label: 'Reply', onClick: () => handlers.reply(post)},
        {key: 'todo', label: 'Add to TODO', onClick: () => handlers.todo(post)},
        {key: 'forward', label: 'Forward', onClick: () => handlers.forward(post)},
        {key: 'react', label: 'Add reaction', onClick: () => handlers.react(post)},
        {
            key: 'copy',
            label: 'Copy text',
            onClick: () => copyToClipboard(post.message || '')
                .then(() => handlers.toast('Message copied', 'success'))
                .catch(() => handlers.toast('Could not copy the message', 'error')),
        },
        {key: 'unread', label: 'Mark as unread', onClick: () => handlers.markUnread(post)},
    ];
    if (url) {
        const copyTextIndex = items.findIndex((item) => item !== 'separator' && item.key === 'copy');
        items.splice(copyTextIndex + 1, 0, {
            key: 'copy-url',
            label: 'Copy URL',
            onClick: () => copyToClipboard(url)
                .then(() => handlers.toast('URL copied', 'success'))
                .catch(() => handlers.toast('Could not copy URL', 'error')),
        });
    }
    const files = filesOfPost(post);
    const fileItems: MenuItem[] = [];
    const showSaveAs = canSaveFileAs();
    files.forEach((file) => {
        if (showSaveAs) {
            fileItems.push({
                key: `save-as-${file.id}`,
                label: files.length === 1 ? 'Save as…' : `Save as… ${file.name}`,
                onClick: () => saveFileAs(file, handlers.toast),
            });
        }
        fileItems.push({
            key: `copy-download-${file.id}`,
            label: files.length === 1 ? 'Copy download URL' : `Copy download URL: ${file.name}`,
            onClick: () => copyToClipboard(new URL(api.fileDownloadURL(file.id), window.location.origin).href)
                .then(() => handlers.toast('Download URL copied', 'success'))
                .catch(() => handlers.toast('Could not copy download URL', 'error')),
        });
    });
    items.splice(items.findIndex((item) => item !== 'separator' && item.key === 'unread'), 0, ...fileItems);
    // Keep the context menu compact; open reactor names and times from its Reactions submenu.
    const reactions = getReactions(getBlock(post.channel_id), post.id)
        .slice()
        .sort((a, b) => b.create_at - a.create_at);
    if (reactions.length) {
        const groups = new Map<string, MMReaction[]>();
        reactions.forEach((reaction) => {
            const members = groups.get(reaction.emoji_name);
            if (members) {
                members.push(reaction);
            } else {
                groups.set(reaction.emoji_name, [reaction]);
            }
        });
        const reactionItems: Array<MenuItem | 'separator'> = [];
        Array.from(groups.entries()).forEach(([emojiName, members], index) => {
            if (index > 0) {
                reactionItems.push('separator');
            }
            reactionItems.push({
                key: `reaction-group-${emojiName}`,
                label: `${members.length}`,
                icon: <ReactionEmoji name={emojiName} customEmoji={customEmoji}/>,
                heading: true,
            });
            members.forEach((reaction) => {
                const user = state.entities?.users?.profiles?.[reaction.user_id];
                const full = displayName(user) || reaction.user_id;
                reactionItems.push({
                    key: `reaction-${reaction.user_id}-${emojiName}`,
                    label: reaction.user_id === myId ? `${full} (You)` : full,
                    icon: <Avatar userId={reaction.user_id} name={full} size={24} status=""/>,
                    title: `${full} · ${formatDateSeparator(reaction.create_at, timeFormat)}, ${formatTime(reaction.create_at, timeFormat)}`,
                    onClick: () => handlers.openUserChat(reaction.user_id),
                });
            });
        });
        items.push({key: 'reactions', kind: 'submenu', label: `Reactions · ${reactions.length}`, items: reactionItems});
    }
    if (post.reply_count > 0 || post.root_id) {
        items.push({key: 'thread', label: 'Open thread', onClick: () => handlers.thread(post)});
    }
    if (isOwn) {
        items.push(
            'separator',
            {key: 'edit', label: 'Edit message', onClick: () => handlers.edit(post)},
            {key: 'delete', label: 'Delete message', danger: true, onClick: () => handlers.del(post)},
        );
    } else {
        items.push('separator', {
            key: 'delete',
            label: 'Delete message',
            danger: true,
            onClick: () => handlers.del(post),
        });
    }
    return items;
}

export function useChannelMeta(channelId: string) {
    return useSelector((state) => (channelId ? getChatSummary(state, channelId) : undefined));
}

export function useMyUserId() {
    return useSelector(getMyId);
}

export function useSiteURL() {
    return useSelector(getSiteURL);
}
