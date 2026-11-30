// Plugin settings.
//
// Three layers, in increasing priority:
//   1. server side defaults from plugin.json settings_schema (read from the client config)
//   2. the user's own settings, persisted as a Mattermost user preference (survives browsers)
//   3. a localStorage mirror so the UI paints instantly on reload
// The server-wide Apple emoji setting is fetched separately and never overridden by user data.

import {api} from './api';
import {getState, readLocal, writeLocal} from './store';

export const PLUGIN_ID = 'com.telegramweb.ui';
const LOCAL_KEY = `tgw.settings.${PLUGIN_ID}`;
const PREFERENCE_CATEGORY = PLUGIN_ID;
const PREFERENCE_NAME = 'settings';
export const FONT_SIZE_MIN = 12;
export const FONT_SIZE_MAX = 22;

export type ThemeName = 'light' | 'dark' | 'tinted' | 'ice' | 'midnight';
export type AccentName = 'blue' | 'violet' | 'green' | 'orange' | 'red';
export type WallpaperName = 'none' | 'doodles' | 'dots' | 'grid' | 'checker' | 'diagonal';

export const THEME_LABELS: Record<ThemeName, string> = {
    light: 'Light',
    dark: 'Telegram Dark',
    tinted: 'Tinted',
    ice: 'Ice',
    midnight: 'Midnight',
};

export const WALLPAPER_LABELS: Record<WallpaperName, string> = {
    none: 'Plain',
    doodles: 'Doodles',
    dots: 'Dots',
    grid: 'Grid',
    checker: 'Checker',
    diagonal: 'Diagonal',
};

export interface PluginSettings {
    mode: 'on' | 'off';
    theme: ThemeName;
    accent: AccentName;
    /** Chat background pattern (Settings > Appearance). Persisted in localStorage. */
    wallpaper: WallpaperName;
    showPreviews: boolean;
    /** Count only DMs and mentions; other unread channel messages use a dot. */
    quietUnreadCounts: boolean;
    /** Include muted chats and channels without mentions in unread lists. Off by default. */
    includeMutedInUnread: boolean;
    /** Group unread chats near the top of the All tab. Off by default. */
    pinUnreadInAll: boolean;
    /** Group favorites first in the All tab. Off by default. */
    pinFavoritesInAll: boolean;
    /** Server-wide Apple artwork setting; never a user preference. */
    appleEmoji: boolean;
    compactMode: boolean;
    chatListFontSize: number;
    messageFontSize: number;
    animations: boolean;
    folderTabs: boolean;
    /** Translucent, blurred chrome (Settings > Appearance). On by default. */
    glassyMode: boolean;
    /** Jalali (Solar Hijri) calendar for every date in the UI (Settings → per user; the
        admin's DefaultJalali provides the server-side default). On by default. */
    jalali: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
    mode: 'off',
    theme: 'dark',
    accent: 'blue',
    wallpaper: 'none',
    showPreviews: true,
    quietUnreadCounts: false,
    includeMutedInUnread: false,
    pinUnreadInAll: false,
    pinFavoritesInAll: false,
    appleEmoji: false,
    compactMode: false,
    chatListFontSize: 15,
    messageFontSize: 15,
    animations: true,
    folderTabs: true,
    glassyMode: true,
    jalali: true,
};

const listeners = new Set<() => void>();
let settings: PluginSettings = {...DEFAULT_SETTINGS};
let saveTimer: any = null;
let configRequest = 0;

export function getSettings(): PluginSettings {
    return settings;
}

export function subscribeSettings(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function emit() {
    listeners.forEach((listener) => {
        try {
            listener();
        } catch (err) {
            // eslint-disable-next-line no-console
            console.error('[telegram-web-ui] settings listener failed', err);
        }
    });
}

function parse(json: string | null | undefined): Partial<PluginSettings> {
    if (!json) {
        return {};
    }
    try {
        const parsed = JSON.parse(json);
        if (typeof parsed !== 'object' || !parsed) return {};
        // Discard legacy per-user values, including values from older installations.
        delete parsed.appleEmoji;
        for (const key of ['chatListFontSize', 'messageFontSize']) {
            if (!Number.isInteger(parsed[key]) || parsed[key] < FONT_SIZE_MIN || parsed[key] > FONT_SIZE_MAX) delete parsed[key];
        }
        return parsed;
    } catch (err) {
        return {};
    }
}

/** Server side defaults configured by the admin in plugin.json / the system console. */
function serverDefaults(): Partial<PluginSettings> {
    try {
        const config = getState().entities?.general?.config || {};
        const pluginConfig = config.PluginSettings?.Plugins?.[PLUGIN_ID] || {};
        const defaults: Partial<PluginSettings> = {};
        if (pluginConfig.DefaultMode !== undefined) {
            defaults.mode = pluginConfig.DefaultMode === true || pluginConfig.DefaultMode === 'true' ? 'on' : 'off';
        }
        if (pluginConfig.DefaultTheme !== undefined && THEME_LABELS[pluginConfig.DefaultTheme as ThemeName]) {
            defaults.theme = pluginConfig.DefaultTheme as ThemeName;
        }
        if (pluginConfig.DefaultAccent) {
            defaults.accent = pluginConfig.DefaultAccent as AccentName;
        }
        // "Default style and background" (System Console → plugin settings):
        if (pluginConfig.DefaultWallpaper !== undefined && WALLPAPER_LABELS[pluginConfig.DefaultWallpaper as WallpaperName]) {
            defaults.wallpaper = pluginConfig.DefaultWallpaper as WallpaperName;
        }
        if (pluginConfig.DefaultGlassyMode !== undefined) {
            defaults.glassyMode = pluginConfig.DefaultGlassyMode === true || pluginConfig.DefaultGlassyMode === 'true';
        }
        if (pluginConfig.DefaultCompactMode !== undefined) {
            defaults.compactMode = pluginConfig.DefaultCompactMode === true || pluginConfig.DefaultCompactMode === 'true';
        }
        if (pluginConfig.DefaultAnimations !== undefined) {
            defaults.animations = pluginConfig.DefaultAnimations === true || pluginConfig.DefaultAnimations === 'true';
        }
        if (pluginConfig.DefaultJalali !== undefined) {
            defaults.jalali = pluginConfig.DefaultJalali === true || pluginConfig.DefaultJalali === 'true';
        }
        return defaults;
    } catch (err) {
        return {};
    }
}

export function initSettings() {
    const userId = getState().entities?.users?.currentUserId;
    const {chatListFontSize: _chatSize, messageFontSize: _messageSize, ...local} = parse(readLocal(LOCAL_KEY, null));
    const fontSizes = userId && parse(readLocal(`${LOCAL_KEY}.fonts.${userId}`, null));
    settings = {...DEFAULT_SETTINGS, ...serverDefaults(), ...local, ...fontSizes};
    const initialChatSize = settings.chatListFontSize;
    const initialMessageSize = settings.messageFontSize;
    void refreshServerSettings();
    emit();

    // Pick up the server side copy of the user's settings once the session is ready.
    api.request<Array<{category: string; name: string; value: string}>>('/users/me/preferences')
        .then((preferences) => {
            if (userId !== getState().entities?.users?.currentUserId) return;
            const preference = (preferences || []).find((entry) => entry.category === PREFERENCE_CATEGORY && entry.name === PREFERENCE_NAME);
            if (!preference) {
                // First run: keep whatever we have and persist it for the next browser.
                persistRemote(settings);
                return;
            }
            const merged = {...DEFAULT_SETTINGS, ...serverDefaults(), ...parse(preference.value), appleEmoji: settings.appleEmoji};
            // Keep slider changes made while the initial preference request was in flight.
            if (initialChatSize !== settings.chatListFontSize) merged.chatListFontSize = settings.chatListFontSize;
            if (initialMessageSize !== settings.messageFontSize) merged.messageFontSize = settings.messageFontSize;
            settings = merged;
            mirrorSettings(userId, merged);
            emit();
        })
        .catch(() => {
            // Not signed in through the REST API or offline: the localStorage copy is enough.
        });
}

/** Re-read the server setting on startup, reconnect, and configuration changes. */
export async function refreshServerSettings() {
    const request = ++configRequest;
    try {
        const result = await api.pluginRequest<{appleEmoji: boolean}>('/api/v1/ui-config');
        if (request !== configRequest || typeof result?.appleEmoji !== 'boolean') return;
        if (settings.appleEmoji !== result.appleEmoji) {
            settings = {...settings, appleEmoji: result.appleEmoji};
            emit();
        }
    } catch {
        // Retain the last known server value until a later successful refresh.
    }
}

export function updateSettings(patch: Partial<PluginSettings>) {
    const userId = getState().entities?.users?.currentUserId;
    settings = {...settings, ...patch, appleEmoji: settings.appleEmoji};
    mirrorSettings(userId, settings);
    emit();
    if (saveTimer) {
        clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(() => {
        if (userId === getState().entities?.users?.currentUserId) persistRemote(settings);
    }, 400);
}

function mirrorSettings(userId: string | undefined, value: PluginSettings) {
    const {chatListFontSize, messageFontSize, ...local} = userSettings(value);
    writeLocal(LOCAL_KEY, JSON.stringify(local));
    if (userId) writeLocal(`${LOCAL_KEY}.fonts.${userId}`, JSON.stringify({chatListFontSize, messageFontSize}));
}

function userSettings(value: PluginSettings): Partial<PluginSettings> {
    const {appleEmoji: _serverSetting, ...user} = value;
    return user;
}

function persistRemote(value: PluginSettings) {
    const userId = getState().entities?.users?.currentUserId;
    if (!userId) {
        return;
    }
    api.savePreferences([
        {
            category: PREFERENCE_CATEGORY,
            name: PREFERENCE_NAME,
            user_id: userId,
            value: JSON.stringify(userSettings(value)),
        },
    ]).catch(() => {
        // Preferences are a nicety; localStorage already holds the value.
    });
}

export function isEnabled(): boolean {
    return settings.mode === 'on';
}

export function setEnabled(enabled: boolean) {
    updateSettings({mode: enabled ? 'on' : 'off'});
}

// Bubble colors are themed in styles.css — outgoing bubbles are a lighter tint of the incoming
// one in every theme (Telegram-style). This map only feeds the accent picker.
export const ACCENTS: Record<AccentName, {label: string; color: string}> = {
    blue: {label: 'Blue', color: '#3390ec'},
    violet: {label: 'Violet', color: '#8774e1'},
    green: {label: 'Green', color: '#4dbb5d'},
    orange: {label: 'Orange', color: '#f5a623'},
    red: {label: 'Red', color: '#e5544b'},
};
