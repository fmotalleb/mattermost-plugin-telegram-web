import type {ChatTab} from '../mm/selectors';
import {IconAddressBook, IconChats, IconDraftPage, IconFolder, IconHeart, IconPaperPlane, IconStarOutline, IconTodo, IconUnreadChat, IconUsers} from './primitives';

export const folderIconChoices = [
    {id: 'folder', label: 'Folder', Icon: IconFolder},
    {id: 'chats', label: 'Chat bubbles', Icon: IconChats},
    {id: 'heart', label: 'Heart', Icon: IconHeart},
    {id: 'star', label: 'Star', Icon: IconStarOutline},
    {id: 'checklist', label: 'Checklist', Icon: IconTodo},
    {id: 'plane', label: 'Paper plane', Icon: IconPaperPlane},
    {id: 'group', label: 'People', Icon: IconUsers},
    {id: 'drafts', label: 'Draft page', Icon: IconDraftPage},
    {id: 'contacts', label: 'Address book', Icon: IconAddressBook},
];

export function customFolderIcon(id?: string) {
    return folderIconChoices.find((choice) => choice.id === id) || folderIconChoices[0];
}

const tabIcons = {all: IconChats, unread: IconUnreadChat, todos: IconTodo, drafts: IconDraftPage, contacts: IconAddressBook};

export function folderIcon(tab: ChatTab) {
    if (tab.kind === 'personal') return customFolderIcon(tab.icon).Icon;
    if (tab.kind !== 'category') return tabIcons[tab.kind];
    if (tab.type === 'favorites') return IconHeart;
    if (tab.type === 'direct_messages') return IconPaperPlane;
    if (tab.type === 'custom') return customFolderIcon(tab.icon).Icon;
    return IconUsers;
}
