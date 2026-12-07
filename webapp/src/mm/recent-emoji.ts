import {emojiChar} from './emoji';
import {readLocal, writeLocal} from './store';

const RECENT_KEY = 'tgw.recent.emoji';
const RECENT_LIMIT = 24;

export function readRecentEmoji(): string[] {
    try {
        const names = JSON.parse(readLocal(RECENT_KEY, '[]'));
        return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name).slice(0, RECENT_LIMIT) : [];
    } catch {
        return [];
    }
}

export function rememberEmoji(name: string): string[] {
    const char = emojiChar(name);
    // A picker may use :thumbsup: where the quick menu used :+1:. Keep the last spelling used.
    const recent = [name, ...readRecentEmoji().filter((entry) => entry !== name && (!char || emojiChar(entry) !== char))].slice(0, RECENT_LIMIT);
    writeLocal(RECENT_KEY, JSON.stringify(recent));
    return recent;
}
