export function canvasToPNG(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Could not encode the image'));
        }, 'image/png');
    });
}

export async function copyImageToClipboard(getSource: () => HTMLImageElement | HTMLCanvasElement): Promise<void> {
    if (!navigator.clipboard?.write || typeof window.ClipboardItem !== 'function') {
        throw new Error('Image clipboard is unavailable');
    }
    // Start the write during the click, before asynchronous encoding completes.
    const png = Promise.resolve().then(() => {
        const source = getSource();
        if (source instanceof window.HTMLCanvasElement) return canvasToPNG(source);
        const canvas = document.createElement('canvas');
        canvas.width = source.naturalWidth;
        canvas.height = source.naturalHeight;
        canvas.getContext('2d')!.drawImage(source, 0, 0);
        return canvasToPNG(canvas);
    });
    try {
        await navigator.clipboard.write([new window.ClipboardItem({'image/png': png})]);
    } finally {
        // A browser can reject the write before it consumes the PNG promise.
        await png.catch(() => {});
    }
}
