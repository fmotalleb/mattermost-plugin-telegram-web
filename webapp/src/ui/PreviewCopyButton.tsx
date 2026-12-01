import React, {useContext} from 'react';
import {copyImageToClipboard} from '../mm/image-clipboard';
import {copyToClipboard} from '../mm/utils';
import {TgContext} from './context';
import {IconCopy} from './primitives';

interface PreviewCopyButtonProps {
    label: string;
    text?: string;
    image?: () => HTMLImageElement | HTMLCanvasElement;
    className?: string;
    iconOnly?: boolean;
}

export function PreviewCopyButton({label, text, image, className = 'tgw-button tgw-button-secondary', iconOnly}: PreviewCopyButtonProps) {
    const toast = useContext(TgContext)?.actions.toast;
    return <button type="button" className={className} aria-label={label} title={label}
        disabled={text === undefined && !image} onClick={(event) => {
            const result = image ? copyImageToClipboard(image) : copyToClipboard(text, event.currentTarget);
            result.then(() => toast?.('Copied to clipboard', 'success'), () => toast?.('Could not copy to clipboard', 'error'));
        }}>
        <IconCopy size={18}/>{!iconOnly && label}
    </button>;
}
