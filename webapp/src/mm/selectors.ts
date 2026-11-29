import {EMPTY_FOLDERS} from './folders';
import type {FolderConfig} from './folders';
// Derived, memoized views over the Mattermost store: chat list entries, tabs (folders), contacts,
// unread counters, presence, typing indicators and custom emoji.

import {getCachedPreview} from './posts';
import {getSettings} from './settings';
import {getState} from './store';
import type {MMChannel, MMChannelCategory, MMChannelMember, MMCustomEmoji, MMState, MMTeam, MMUser} from './types';
import {channelMemberIds, colorForKey, displayName, initialsFor, isSameDay} from './utils';

const FAVORITE_CATEGORY = 'favorite_channel';
const PREFERENCE_CATEGORY_DISPLAY = 'display_settings';
const PREFERENCE_NAME_MILITARY = 'use_military_time';

function config(state: MMState): Record<string, any> {
    return state.entities?.general?.config || {};
}

export function getSiteURL(state: MMState): string {
    const value = config(state).SiteURL || '';
    if (value && value !== '/') {
        return value.replace(/\/+$/, '');
    }
    return typeof window !== 'undefined' ? window.location.origin : '';
}

export function getMyId(state: MMState): string {
    return state.entities?.users?.currentUserId || '';
}

export function getUsers(state: MMState): Record<string, MMUser> {
    return state.entities?.users?.profiles || {};
}

export function getUser(state: MMState, userId?: string | null): MMUser | undefined {
    if (!userId) {
        return undefined;
    }
    return getUsers(state)[userId];
}

export function getMe(state: MMState): MMUser | undefined {
    return getUser(state, getMyId(state));
}

export function getStatus(state: MMState, userId?: string | null): string {
    if (!userId) {
        return 'offline';
    }
    const {statuses, statusesByUserId} = state.entities?.users || ({} as any);
    return (statuses && statuses[userId]) || (statusesByUserId && statusesByUserId[userId]) || 'offline';
}

export function getLastActivity(state: MMState, userId?: string | null): number {
    return 0;
}

export function getChannels(state: MMState): Record<string, MMChannel> {
    return state.entities?.channels?.channels || {};
}

export function getChannel(state: MMState, channelId?: string | null): MMChannel | undefined {
    if (!channelId) {
        return undefined;
    }
    return getChannels(state)[channelId];
}

export function getMyMember(state: MMState, channelId?: string | null): MMChannelMember | undefined {
    if (!channelId) {
        return undefined;
    }
    return state.entities?.channels?.myMembers?.[channelId];
}

export function getTeams(state: MMState): Record<string, MMTeam> {
    return state.entities?.teams?.teams || {};
}

export function getTeam(state: MMState, teamId?: string | null): MMTeam | undefined {
    return teamId ? getTeams(state)[teamId] : undefined;
}

export function getCurrentTeamId(state: MMState): string {
    return state.entities?.teams?.currentTeamId || '';
}

export function getFavoriteChannelIds(state: MMState): Record<string, boolean> {
    const preferences = state.entities?.preferences?.myPreferences || {};
    const favorites: Record<string, boolean> = {};
    Object.keys(preferences).forEach((key) => {
        const preference = preferences[key];
        if (preference?.category === FAVORITE_CATEGORY && preference.value === 'true') {
            favorites[preference.name] = true;
        }
    });
    return favorites;
}

export function isFavoriteChannel(state: MMState, channelId: string): boolean {
    const preferences = state.entities?.preferences?.myPreferences || {};
    const preference = preferences[`${FAVORITE_CATEGORY}--${channelId}`];
    return !!preference && preference.value === 'true';
}

export interface TimeFormatInfo {
    military: boolean;
    locale: string;
}

export function getTimeFormat(state: MMState): TimeFormatInfo {
    const preferences = state.entities?.preferences?.myPreferences || {};
    const preference = preferences[`${PREFERENCE_CATEGORY_DISPLAY}--${PREFERENCE_NAME_MILITARY}`];
    const locale = config(state).AvailableLocales === undefined ? 'en' : (config(state).DefaultLocale || 'en');
    return {military: preference?.value === 'true', locale};
}

export function getCustomEmoji(state: MMState): Record<string, MMCustomEmoji> {
    return state.entities?.emojis?.customEmoji || {};
}

export function getTypingUserIds(state: MMState, channelId: string, rootId = ''): string[] {
    const typing = state.entities?.typing || {};
    const bucket = typing[`${channelId}${rootId}`] || {};
    const now = Date.now();
    return Object.keys(bucket).filter((userId) => {
        const stamp = bucket[userId];
        return userId !== getMyId(state) && now - stamp < 30_000;
    });
}

// ------------------------------------------------------------------------------- chat summaries

export interface ChatSummary {
    id: string;
    channel: MMChannel;
    type: MMChannel['type'];
    title: string;
    subtitle: string;
    avatarUrl?: string;
    avatarUserId?: string;
    initials: string;
    color: string;
    isFavorite: boolean;
    folded: boolean;
    unread: number;
    mentions: number;
    muted: boolean;
    manuallyUnread: boolean;
    lastPostAt: number;
    lastViewedAt: number;
    status?: string;
    memberCount: number;
    teamId: string;
    teamName: string;
    peerIds: string[];
}

class Memo<T> {
    private keys: any[] | null = null;

    private value: T | undefined;

    get(keys: any[], compute: () => T): T {
        if (this.keys && this.keys.length === keys.length && this.keys.every((key, index) => key === keys[index]) && this.value !== undefined) {
            return this.value;
        }
        this.keys = keys;
        this.value = compute();
        return this.value;
    }
}

const chatMemo = new Memo<ChatSummary>();
const chatListMemo = new Memo<ChatSummary[]>();
const contactsMemo = new Memo<MMUser[]>();
const tabsMemo = new Memo<ChatTab[]>();
const tabChatsMemo = new Memo<ChatSummary[]>();
const personalChatsMemo = new Memo<ChatSummary[]>();
const categoryChatsMemo = new Memo<ChatSummary[]>();
const searchChatsMemo = new Memo<ChatSummary[]>();
const tabUnreadMemo = new Memo<Record<string, number>>();

export function getMemberCount(state: MMState, channelId: string): number {
    const stats = state.entities?.channels?.stats?.[channelId];
    if (stats?.member_count) {
        return stats.member_count;
    }
    const memberCount = state.entities?.channels?.channelsMemberCount?.[channelId];
    if (memberCount) {
        return memberCount;
    }
    const members = state.entities?.channels?.membersInChannel?.[channelId];
    if (members) {
        return Object.keys(members).length;
    }
    return 0;
}

export function isMutedForMe(state: MMState, channelId: string, userId?: string): boolean {
    const targetId = userId || getMyId(state);
    const member = state.entities?.channels?.membersInChannel?.[channelId]?.[targetId];
    // Member maps can be sparse even though myMembers already has notification settings.
    const notifyProps = (targetId === getMyId(state) ? getMyMember(state, channelId)?.notify_props : undefined) || member?.notify_props;
    if (notifyProps) {
        const {desktop, push, mark_unread} = notifyProps;
        if (desktop === 'none' || (desktop === 'mention' && push === 'none' && mark_unread === 'all')) {
            return true;
        }
    }
    // DM/GM channels can be muted through the "sidebarchannel" preferences as well.
    const preferences = state.entities?.preferences?.myPreferences || {};
    const preference = preferences[`${FAVORITE_CATEGORY}--${channelId}`];
    return false || (preference?.value === 'muted');
}

export function getChatSummary(state: MMState, channelId: string): ChatSummary | undefined {
    const channel = getChannel(state, channelId);
    if (!channel || channel.delete_at > 0) {
        return undefined;
    }
    const myMember = getMyMember(state, channelId);
    const membersInChannel = state.entities?.channels?.membersInChannel?.[channelId];
    const peerIds = channelMemberIds(channel).filter((id) => id !== getMyId(state));
    const peerUser = channel.type === 'D' ? getUser(state, peerIds[0]) : undefined;
    const cachedPreview = getCachedPreview(channelId);
    // Mattermost v6.1+ moved the total message count out of the Channel object in Redux
    // (MM-37021: toClientChannel deletes total_msg_count); it lives in messageCounts now.
    const totalMsgCount = state.entities?.channels?.messageCounts?.[channelId]?.total ?? channel.total_msg_count ?? 0;

    return chatMemo.get(
        [channel, myMember, peerUser, getStatus(state, peerIds[0]), membersInChannel, state.entities?.preferences?.myPreferences, cachedPreview?.id, cachedPreview?.create_at, totalMsgCount],
        () => {
            const unread = Math.max(0, totalMsgCount - (myMember?.msg_count || 0));
            const mentions = myMember?.mention_count || 0;
            const memberCount = channel.type === 'G' ? peerIds.length + 1 : (channel.type === 'D' ? 2 : getMemberCount(state, channelId));
            const team = getTeam(state, channel.team_id);

            let title: string;
            let subtitle = '';
            let avatarUrl: string | undefined;
            let avatarUserId: string | undefined;
            let status: string | undefined;

            if (channel.type === 'D') {
                // Mattermost represents the personal Saved Messages conversation as a DM
                // whose two member IDs are both the current user.
                const isSavedMessages = !peerIds.length && channel.name.split('__').length === 2 && channel.name.split('__').every((id) => id === getMyId(state));
                title = isSavedMessages ? 'Saved Messages' : (peerUser ? displayName(peerUser) : (channel.display_name || 'Direct message'));
                avatarUserId = peerUser?.id;
                status = getStatus(state, peerUser?.id);
                subtitle = '';
            } else if (channel.type === 'G') {
                const names = peerIds.map((id) => {
                    const user = getUser(state, id);
                    return user ? displayName(user) : id;
                });
                title = names.filter(Boolean).join(', ') || channel.display_name || 'Group message';
            } else {
                title = channel.display_name || channel.name;
                subtitle = `${memberCount} ${memberCount === 1 ? 'member' : 'members'}`;
            }
            if (channel.type !== 'D') {
                avatarUrl = state.entities?.preferences?.myPreferences?.[`com.telegramweb.ui--channel-avatar-${channelId}`]?.value || undefined;
            }

            return {
                id: channel.id,
                channel,
                type: channel.type,
                title,
                subtitle,
                avatarUrl,
                avatarUserId,
                initials: initialsFor(title),
                color: colorForKey(channel.type === 'D' ? (peerUser?.id || channel.id) : channel.id),
                isFavorite: isFavoriteChannel(state, channelId),
                folded: false,
                unread,
                mentions,
                muted: isMutedForMe(state, channelId),
                manuallyUnread: !!state.entities?.channels?.manuallyUnread?.[channelId],
                lastPostAt: channel.last_post_at || channel.create_at,
                lastViewedAt: myMember?.last_viewed_at || 0,
                status,
                memberCount,
                teamId: channel.team_id,
                teamName: team?.display_name || '',
                peerIds,
            };
        },
    );
}

function compareChats(a: ChatSummary, b: ChatSummary): number {
    return b.lastPostAt - a.lastPostAt;
}

function summarise(state: MMState, channelIds: string[]): ChatSummary[] {
    const result: ChatSummary[] = [];
    channelIds.forEach((channelId) => {
        const summary = getChatSummary(state, channelId);
        if (summary) {
            result.push(summary);
        }
    });
    return result;
}

/**
 * Every channel the user is a member of, across all teams (Mattermost DMs/GMs are team agnostic).
 * This powers the "All" folder, which mirrors Telegram's main chat list.
 */
export function getAllChats(state: MMState): ChatSummary[] {
    const channels = getChannels(state);
    const myMembers = state.entities?.channels?.myMembers || {};
    const membersInChannel = state.entities?.channels?.membersInChannel || {};
    const preferences = state.entities?.preferences?.myPreferences || {};

    return chatListMemo.get(
        [channels, myMembers, state.entities?.users, state.entities?.teams, membersInChannel, preferences, state.entities?.channels?.stats, state.entities?.channels?.manuallyUnread, state.entities?.channels?.messageCounts],
        () => {
            const ids: string[] = [];
            Object.keys(myMembers).forEach((channelId) => {
                const channel = channels[channelId];
                if (channel && channel.delete_at === 0) {
                    ids.push(channelId);
                }
            });
            // The All folder is one chronological conversation list. Favorites remain marked
            // with their star, but do not get a separate priority tier here.
            return summarise(state, ids).sort(compareChats);
        },
    );
}

export function getChatsForIds(state: MMState, channelIds: string[]): ChatSummary[] {
    const result: ChatSummary[] = [];
    channelIds.forEach((id) => {
        const summary = getChatSummary(state, id);
        if (summary) {
            result.push(summary);
        }
    });
    return result;
}

// ------------------------------------------------------------------------------- folders / tabs

export interface ChatTab {
    id: string;
    label: string;
    kind: 'all' | 'unread' | 'category' | 'personal' | 'contacts' | 'drafts' | 'todos';
    type?: MMChannelCategory['type'];
    icon?: string;
    available?: boolean;
}

export function getCategoriesForTeam(state: MMState, teamId: string): MMChannelCategory[] {
    const {byId, orderByTeam} = state.entities?.channelCategories || ({} as any);
    if (!byId || !orderByTeam) {
        return [];
    }
    const order: string[] = orderByTeam[teamId] || [];
    return order.map((id) => byId[id]).filter(Boolean);
}

export function getCategory(state: MMState, categoryId: string): MMChannelCategory | undefined {
    return state.entities?.channelCategories?.byId?.[categoryId];
}

const CATEGORY_LABELS: Record<string, string> = {
    favorites: 'Favorites',
    channels: 'Groups',
    direct_messages: 'Direct',
    managed: 'Groups',
    custom: '',
};

export function getTabs(state: MMState, config: FolderConfig = EMPTY_FOLDERS): ChatTab[] {
    const teamId = getCurrentTeamId(state);
    const categories = state.entities?.channelCategories?.byId;
    const order = state.entities?.channelCategories?.orderByTeam;
    return tabsMemo.get([categories, order, teamId, getChannels(state), config], () => {
        const categories = getCategoriesForTeam(state, teamId).map((category): ChatTab => ({
            id: category.id,
            label: CATEGORY_LABELS[category.type] && category.type !== 'favorites'
                ? CATEGORY_LABELS[category.type]
                : category.display_name || CATEGORY_LABELS[category.type] || 'Folder',
            kind: 'category',
            type: category.type,
            icon: config.icons[category.id],
            available: category.type === 'custom' || config.shown.includes(category.id) ||
                (category.channel_ids || []).some((id) => !!getChannel(state, id)),
        }));
        if (config.legacyOrder.length) {
            const positions = new Map(config.legacyOrder.map((id, index) => [id, index]));
            categories.sort((a, b) => (positions.get(a.id) ?? positions.size) - (positions.get(b.id) ?? positions.size));
        }
        const tabs: ChatTab[] = [
            {id: '__all', label: 'All', kind: 'all'},
            {id: '__unread', label: 'Unread', kind: 'unread'},
            {id: '__todos', label: 'TODO', kind: 'todos'},
            ...categories,
            {id: '__contacts', label: 'Contacts', kind: 'contacts'},
            ...config.personal.map((folder): ChatTab => ({id: folder.id, label: folder.name, kind: 'personal', icon: folder.icon})),
        ];
        const favoriteIndex = tabs.findIndex((tab) => tab.type === 'favorites' && tab.available);
        tabs.splice(favoriteIndex < 0 ? 3 : favoriteIndex + 1, 0, {id: '__drafts', label: 'Drafts', kind: 'drafts'});
        const byId = new Map(tabs.map((tab) => [tab.id, tab]));
        const ordered: ChatTab[] = [];
        for (const id of config.order) {
            if (byId.has(id)) {
                ordered.push(byId.get(id));
                byId.delete(id);
            }
        }
        return [...ordered, ...byId.values()];
    });
}

function computeCategoryChats(state: MMState, category: MMChannelCategory): ChatSummary[] {
    const ids = (category.channel_ids || []).filter((id) => !!getMyMember(state, id));
    const chats = getChatsForIds(state, ids);
    if (category.sorting === 'alpha') {
        return chats.sort((a, b) => a.title.localeCompare(b.title));
    }
    if (category.sorting === 'recent' || category.sorting === '' || !category.sorting) {
        return chats.sort(compareChats);
    }
    return chats;
}

export function getChatsForCategory(state: MMState, category: MMChannelCategory): ChatSummary[] {
    return categoryChatsMemo.get(
        [category, state.entities?.channels?.myMembers, state.entities?.channels?.channels, state.entities?.users, state.entities?.teams, state.entities?.preferences, state.entities?.channels?.manuallyUnread, state.entities?.channels?.messageCounts],
        () => computeCategoryChats(state, category),
    );
}

/** Chats of a folder/tab: All, Unread, a Mattermost channel category, or the contacts tab. */
export function getTabChats(state: MMState, tabId: string, config: FolderConfig = EMPTY_FOLDERS): ChatSummary[] {
    // TODO membership is supplied by the live plugin-owned counts in Sidebar.
    if (tabId === '__todos' || tabId === '__drafts') return [];
    if (tabId === '__unread') {
        return getUnreadChats(state);
    }
    if (tabId === '__all' || tabId === '__contacts' || !tabId) {
        return tabId === '__contacts' ? [] : getAllChats(state);
    }
    if (tabId.startsWith('personal-')) {
        const folder = config.personal.find((entry) => entry.id === tabId);
        if (!folder) return [];
        const all = getAllChats(state);
        return personalChatsMemo.get([all, folder], () => {
            const ids = new Set(folder.channels);
            return all.filter((chat) => ids.has(chat.id));
        });
    }
    const category = getCategory(state, tabId);
    if (!category) {
        return getAllChats(state);
    }
    return tabChatsMemo.get([category, state.entities?.channels?.myMembers, state.entities?.users], () => getChatsForCategory(state, category));
}

// Unread message total of every folder tab, so the whole tab row can be badged at once.
// Keyed on exactly the entities the chat lists themselves watch: a count must move whenever a
// row badge moves (opening a chat, mark-as-unread, websocket updates, category changes).
export function getTabUnreadCounts(state: MMState, tabs: ChatTab[], config: FolderConfig = EMPTY_FOLDERS): Record<string, number> {
    return tabUnreadMemo.get(
        [
            tabs,
            config,
            getSettings().includeMutedInUnread,
            state.entities?.channelCategories?.byId,
            getChannels(state),
            state.entities?.channels?.myMembers,
            state.entities?.users,
            state.entities?.teams,
            state.entities?.channels?.membersInChannel,
            state.entities?.preferences?.myPreferences,
            state.entities?.channels?.stats,
            state.entities?.channels?.manuallyUnread,
            state.entities?.channels?.messageCounts,
        ],
        () => {
            const counts: Record<string, number> = {};
            tabs.forEach((tab) => {
                // The Unread tab counts messages in its filtered scope; every other tab
                // keeps the plain unread-message sum of the chats it lists.
                counts[tab.id] = getTabChats(state, tab.id, config).reduce(
                    (sum, chat) => sum + (tab.kind === 'unread' ? unreadFolderTally(chat) : (chat.unread || 0)),
                    0,
                );
            });
            return counts;
        },
    );
}

export function searchChats(state: MMState, term: string): ChatSummary[] {
    const all = getAllChats(state);
    const lower = (term || '').trim().toLowerCase();
    return searchChatsMemo.get([all, lower], () => {
        if (!lower) {
            return [];
        }
        // Search visible chat names only. Internal channel names contain user IDs and used to
        // make generic terms produce misleading results unrelated to the displayed title.
        return all.filter((chat) => {
            // A missing peer user is shown with a generic fallback title. Treating that
            // placeholder as searchable makes a query like "Direct" return every unnamed DM.
            if (chat.type === 'D' && chat.title === 'Direct message') {
                return false;
            }
            return chat.title.toLowerCase().includes(lower);
        }).slice(0, 40);
    });
}

// Direct and multi-person conversations receive personal-chat priority in unread sorting.
function isPersonalUnread(chat: ChatSummary): boolean {
    return chat.type === 'D' || chat.type === 'G';
}

/** What a chat contributes to the Unread folder's tally. */
function unreadFolderTally(chat: ChatSummary): number {
    return chat.unread || (chat.manuallyUnread ? 1 : 0);
}

function sortChatsByPriority(chats: ChatSummary[], includeRead: boolean): ChatSummary[] {
    return chats.sort((a, b) => {
        const unreadPriority = (chat: ChatSummary) => {
            if (chat.isFavorite) return 0;
            // Unmuted personal chats and chats with a direct mention get the next priority.
            if (!chat.muted && (isPersonalUnread(chat) || chat.mentions > 0)) return 1;
            return 2;
        };
        const tier = (chat: ChatSummary) => {
            const unread = chat.unread > 0 || chat.manuallyUnread || chat.mentions > 0;
            if (unread) return 0;
            return chat.isFavorite ? (includeRead ? 1 : 4) : (includeRead ? 2 : 4);
        };
        return tier(a) - tier(b) || (tier(a) === 0 ? unreadPriority(a) - unreadPriority(b) : 0) || compareChats(a, b);
    });
}

/** Shared scope for the Unread tab and the All tab's unread section. */
export function isUnreadChat(chat: ChatSummary): boolean {
    // Channel traffic without a mention is treated like muted traffic only for unread lists.
    // Keep the actual mute flag unchanged so notification settings and mute actions stay accurate.
    const mutedForUnread = chat.muted || (!isPersonalUnread(chat) && !(chat.mentions > 0));
    return (getSettings().includeMutedInUnread || !mutedForUnread) && (chat.unread > 0 || chat.manuallyUnread || chat.mentions > 0);
}

export function getUnreadChats(state: MMState): ChatSummary[] {
    return sortChatsByPriority(
        getAllChats(state).filter(isUnreadChat),
        false,
    );
}

/** All channels of one team, used by the "add members"/"browse channels" pickers. */
export function getTeamChats(state: MMState, teamId: string, opts: {onlyMember?: boolean} = {}): ChatSummary[] {
    const {channelsInTeam} = state.entities?.channels || ({} as any);
    const set = channelsInTeam?.[teamId];
    const ids: string[] = set ? Array.from(set as Set<string>) : [];
    return getChatsForIds(state, ids).filter((chat) => (opts.onlyMember === false ? true : !!getMyMember(state, chat.id)));
}

// ------------------------------------------------------------------------------- contacts

export function getContacts(state: MMState): MMUser[] {
    const teamId = getCurrentTeamId(state);
    const profilesInTeam = state.entities?.users?.profilesInTeam?.[teamId];
    const profiles = getUsers(state);
    const myId = getMyId(state);
    return contactsMemo.get([profilesInTeam, profiles, teamId, state.entities?.users?.statuses], () => {
        const ids: string[] = profilesInTeam ? Array.from(profilesInTeam as Set<string>) : Object.keys(profiles);
        return ids
            .map((id) => profiles[id])
            .filter((user) => user && user.id !== myId && user.delete_at === 0)
            .sort((a, b) => displayName(a).localeCompare(displayName(b)));
    });
}

export function searchContactCandidates(state: MMState, term: string, limit = 40): MMUser[] {
    const myId = getMyId(state);
    const lower = term.trim().toLowerCase();
    const local = getContacts(state).filter((user) => {
        if (!lower) {
            return true;
        }
        return (
            (user.username || '').toLowerCase().includes(lower) ||
            displayName(user).toLowerCase().includes(lower) ||
            (user.nickname || '').toLowerCase().includes(lower)
        );
    });
    return local.filter((user) => user.id !== myId).slice(0, limit);
}

export function getPeersOfDirectChannel(state: MMState, channel: MMChannel): MMUser[] {
    return channelMemberIds(channel)
        .filter((id) => id !== getMyId(state))
        .map((id) => getUser(state, id))
        .filter(Boolean) as MMUser[];
}

export function getDirectChannelForUser(state: MMState, userId: string): MMChannel | undefined {
    const channels = getChannels(state);
    return Object.values(channels).find((channel) => channel.type === 'D' && channel.name === [getMyId(state), userId].sort().join('__'));
}

export function sameDay(a: number, b: number): boolean {
    return isSameDay(a, b);
}

export function getReactionsForPost(postId: string) {
    const state = getState();
    const redux = state.entities?.posts?.reactions?.[postId];
    if (redux) {
        return Object.values(redux);
    }
    return [];
}
