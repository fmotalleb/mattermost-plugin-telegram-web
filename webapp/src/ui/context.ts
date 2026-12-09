// React context shared by the Telegram Web UI components.

import {createContext, useContext} from 'react';
import type {PluginSettings} from '../mm/settings';
import type {FolderConfig} from '../mm/folders';
import type {ChatTab} from '../mm/selectors';
import type {MMChannel, MMFileInfo, MMPost, MMScheduledPost, MMUser} from '../mm/types';
import type {TimeFormat} from '../mm/utils';

export type ModalKind = null | 'filePreview' | 'scheduledMessages' | 'channelNotifications' | 'userProfile' | 'settings' | 'folders' | 'folderEditor' | 'newGroup' | 'newChannel' | 'newContact' | 'channelInfo' | 'addMembers' | 'userPicker' | 'forward';

export interface ConfirmDialog {
    title: string;
    body?: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
}

export interface ContextTarget {
    post?: MMPost;
    /** The link under the pointer when opening a message's context menu. */
    url?: string;
    chat?: string;
    user?: MMUser;
    channel?: MMChannel;
    x: number;
    y: number;
}

export interface TgUIState {
    quickChatId?: string;
    scheduledDraft?: {post: MMScheduledPost; files: MMFileInfo[]; quick: boolean};
    selectedChannelId: string;
    unreadEntry?: {channelId: string; lastViewedAt: number | null};
    /** Bumped by openChat(), so the composer can grab the input even when the same chat is re-opened. */
    chatSeq: number;
    activeTabId: string;
    search: string;
    /** Wide (all-messages) search results panel open in the main pane, like Mattermost's search. */
    searchOpen: boolean;
    infoOpen: boolean;
    /** Right-hand "shared files" menu — collapsible, starts minimized. */
    filesOpen: boolean;
    todosOpen?: boolean;
    todoLinkedPost?: MMPost | null;
    menuOpen: boolean;
    settingsAnchor: {x: number; y: number} | null;
    modal: ModalKind;
    modalPayload?: any;
    confirm: ConfirmDialog | null;
    replyTo: MMPost | null;
    editing: MMPost | null;
    contextMenu: ContextTarget | null;
    imageViewer: {post: MMPost; fileId?: string} | null;
    highlightedPostId: string | null;
    threadRootId: string | null;
    mobilePane: 'list' | 'chat';
}

export interface TgActions {
    setUI: (patch: Partial<TgUIState>) => void;
    openChat: (channelId: string, opts?: {keepSearch?: boolean; postId?: string}) => void;
    closeChat: (channelId: string) => void;
    openQuickChat: (channelId: string) => void;
    openUserChat: (userId: string) => void;
    backToList: () => void;
    openModal: (modal: ModalKind, payload?: any) => void;
    closeModal: () => void;
    askConfirm: (dialog: ConfirmDialog) => void;
    toast: (message: string, kind?: 'info' | 'error' | 'success') => void;
    forwardPost: (postId: string, channelId: string) => Promise<boolean>;
    startReply: (post: MMPost | null) => void;
    startEditing: (post: MMPost | null) => void;
    openContextMenu: (target: ContextTarget | null) => void;
    openReactionPicker: (post: MMPost, x: number, y: number) => void;
    openReactionStrip: (post: MMPost, anchor: HTMLButtonElement) => void;
    setTab: (tabId: string) => void;
    refreshChats: () => void;
    disableUI: () => void;
}

export interface TgContextValue {
    settings: PluginSettings;
    ui: TgUIState;
    actions: TgActions;
    tabs: ChatTab[];
    folders: FolderConfig;
    me?: MMUser;
    timeFormat: TimeFormat;
    channel?: MMChannel;
    isMobile: boolean;
}

export const TgContext = createContext<TgContextValue | null>(null);

export function useTg(): TgContextValue {
    const value = useContext(TgContext);
    if (!value) {
        throw new Error('TgContext is not available outside of the Telegram Web UI');
    }
    return value;
}
