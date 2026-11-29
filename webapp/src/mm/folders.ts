import {api} from './api';
import {getState} from './store';

export interface PersonalFolder {
    id: string;
    name: string;
    icon: string;
    channels: string[];
}

export interface FolderConfig {
    version: number;
    revision: number;
    order: string[];
    hidden: string[];
    shown: string[];
    legacyOrder: string[];
    icons: Record<string, string>;
    personal: PersonalFolder[];
}

export type FolderEdit =
    | {action: 'create' | 'update'; id: string; name?: string; icon?: string; add?: string[]; remove?: string[]}
    | {action: 'delete'; id: string}
    | {action: 'visibility'; id: string; hidden: boolean}
    | {action: 'icon'; id: string; icon: string}
    | {action: 'move'; id: string; anchor: string; after: boolean; baseline: string[]};

export const EMPTY_FOLDERS: FolderConfig = {version: 1, revision: 0, order: [], hidden: [], shown: [], legacyOrder: [], icons: {}, personal: []};
const listeners = new Set<() => void>();
const endpoint = '/api/v1/folders';

interface FolderSession {
    userId: string;
    config: FolderConfig | null;
    refresh: number;
}

let session: FolderSession | null = null;

function currentSession() {
    return session?.userId === getState().entities?.users?.currentUserId ? session : null;
}

export function getFolderConfig() {
    return currentSession()?.config || EMPTY_FOLDERS;
}

export function subscribeFolders(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function receiveFolders(target: FolderSession, config: FolderConfig) {
    if (target !== currentSession()) return;
    if (config?.version !== 1 || !Number.isSafeInteger(config.revision)) throw new Error('Invalid folder configuration');
    if (target.config && target.config.revision >= config.revision) return;
    target.config = config;
    listeners.forEach((listener) => listener());
}

export function startFolders(userId: string) {
    session = userId ? {userId, config: null, refresh: 0} : null;
    const target = session;
    listeners.forEach((listener) => listener());
    void refreshFolders();
    return () => {
        if (session === target) session = null;
    };
}

export async function refreshFolders() {
    const target = currentSession();
    if (!target) return;
    const request = ++target.refresh;
    try {
        const config = await api.pluginRequest<FolderConfig>(endpoint);
        if (request === target.refresh || config?.revision > (target.config?.revision ?? -1)) receiveFolders(target, config);
    } catch {
        // Preserve the last server response while the session is disconnected.
    }
}

export async function saveFolderEdit(edit: FolderEdit) {
    const target = currentSession();
    if (!target) throw new Error('Sign in to manage folders');
    const config = await api.pluginRequest<FolderConfig>(endpoint, {method: 'POST', body: edit});
    if (target !== currentSession()) throw new Error('The signed-in account changed');
    receiveFolders(target, config);
}

export function newFolderId() {
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    return 'personal-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
