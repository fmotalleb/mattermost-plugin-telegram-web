const {dom, React, ReactDOM, container, tick, ok, report, store} = require('./harness');
const {Blob: NativeBlob} = require('buffer');
global.Blob = NativeBlob;
const {setStore} = require('../src/mm/store');
const {api} = require('../src/mm/api');
const {filePreviewKind} = require('../src/mm/file-preview');
const pdfModule = require('../src/mm/pdf');
const {TgContext} = require('../src/ui/context');
const {Attachment} = require('../src/ui/MessageList');
const {Modals} = require('../src/ui/Modals');
const mermaidModule = require.resolve('mermaid');
require.cache[mermaidModule] = {id: mermaidModule, filename: mermaidModule, loaded: true, exports: {
    __esModule: true,
    default: {initialize() {}, render: async () => ({svg: '<svg viewBox="0 0 100 100"></svg>'})},
}};
setStore(store);
const root = ReactDOM.createRoot(container);
const files = [
    {id: 'preview-text', name: 'notes.txt', mime_type: 'text/plain', size: 100},
    {id: 'preview-pdf', name: 'report.pdf', mime_type: 'application/octet-stream', size: 100},
    {id: 'preview-big', name: 'large.log', mime_type: 'text/plain', size: 3 * 1024 * 1024},
    {id: 'preview-zip', name: 'archive.zip', mime_type: 'application/zip', size: 100},
    {id: 'preview-big-pdf', name: 'large.pdf', mime_type: 'application/pdf', size: 26 * 1024 * 1024},
    {id: 'preview-markdown', name: 'README.MD', mime_type: 'application/octet-stream', size: 200},
];
const markdownSource = '# Guide\n\n**Hello** فارسی\n\n<script>window.executed = true</script>\n\n```mermaid\nflowchart LR\nA-->B\n```';
const originalFetch = global.fetch;
let requests = [], failNext = false, engineLoads = 0, destroyed = 0, cancelled = 0, parsed = [], rendered = [], badPDF = false;
let finishPending;
let finishPage;
let passwordMode = false;
const passwords = [];
const copied = [];
const toasts = [];
let rejectCopy = false;
const clipboard = {
    writeText: async (text) => { if (rejectCopy) throw new Error('Permission denied'); copied.push(text); },
    write: async ([item]) => { copied.push(await item.data['image/png']); },
};
Object.defineProperty(dom.window.navigator, 'clipboard', {configurable: true, value: clipboard});
dom.window.ClipboardItem = class { constructor(data) { this.data = data; } };
const originalLoader = pdfModule.loadPDFJS;
dom.window.HTMLCanvasElement.prototype.getContext = () => ({});
dom.window.HTMLCanvasElement.prototype.toBlob = function (callback, type) {
    callback(new NativeBlob([this.dataset.page], {type}));
};
Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', {configurable: true, get() {return this.classList.contains('tgw-pdf-viewport') ? 640 : 0;}});
pdfModule.loadPDFJS = async () => {
    engineLoads++;
    return {
        PasswordResponses: {INCORRECT_PASSWORD: 2},
        getDocument(options) {
            parsed.push(options);
            const document = {numPages: 3, getPage: async (page) => ({
                getViewport: ({scale}) => ({width: 600 * scale, height: 800 * scale}),
                render: ({canvas, viewport}) => {
                    canvas.dataset.page = String(page);
                    rendered.push({page, width: viewport.width});
                    const promise = finishPage === true ? new Promise((resolve) => { finishPage = resolve; }) : Promise.resolve();
                    return {promise, cancel() {cancelled++;}};
                },
            })};
            const task = {destroy: async () => {destroyed++;}};
            task.promise = passwordMode ? new Promise((resolve) => {
                const verify = (value) => {
                    passwords.push(value);
                    if (value === 'secret') resolve(document);
                    else queueMicrotask(() => task.onPassword(verify, 2));
                };
                queueMicrotask(() => task.onPassword(verify, 1));
            }) : badPDF ? Promise.reject(new Error('Invalid PDF structure.')) :
                finishPending === true ? new Promise((resolve) => {finishPending = () => resolve(document);}) : Promise.resolve(document);
            return task;
        },
    };
};
global.fetch = async (url, options) => {
    if (!String(url).includes('/files/preview-')) return originalFetch(url, options);
    requests.push({url, options});
    if (failNext) {failNext = false; return new Response('', {status: 403});}
    if (String(url).endsWith('preview-markdown')) return new Response(markdownSource);
    return new Response(String(url).endsWith('preview-pdf') ? '%PDF-1.4 test' : '<script>window.executed = true</script>\nHello فارسی');
};
function Fixture() {
    const [ui, setUI] = React.useState({modal: null});
    const actions = {
        openModal: (modal, modalPayload) => setUI({modal, modalPayload}),
        closeModal: () => setUI({modal: null}),
        toast: (message, kind) => toasts.push({message, kind}),
    };
    return React.createElement(TgContext.Provider, {value: {ui, actions}},
        files.map((file) => React.createElement(Attachment, {key: file.id, file, post: {id: 'preview-post'}, onOpenImage() {}})),
        React.createElement(Modals));
}
const wait = async (predicate) => {for (let i = 0; i < 100 && !predicate(); i++) await tick(20); return predicate();};
const click = (node) => node?.dispatchEvent(new dom.window.MouseEvent('click', {bubbles: true, cancelable: true}));
const open = (name) => click(document.querySelector(`[aria-label="Preview ${name}"]`));
const dialog = () => document.querySelector('[role="dialog"]');
const close = async () => {
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    await wait(() => !dialog());
};
(async () => {
    root.render(React.createElement(Fixture));
    await wait(() => document.querySelector('.tgw-attachment-file'));
    ok(filePreviewKind(files.at(-1)) === 'markdown' && filePreviewKind({name: 'guide.markdown'}) === 'markdown' &&
        filePreviewKind({name: 'guide', mime_type: 'Text/Markdown; charset=UTF-8'}) === 'markdown', 'Markdown is recognized by extension or MIME type');
    ok(!filePreviewKind(files[3]), 'binary archives keep downloading');
    ok(engineLoads === 0, 'PDF.js is not loaded when mounting the UI');
    open('notes.txt');
    await wait(() => document.querySelector('.tgw-file-preview-text'));
    ok(dialog()?.getAttribute('aria-label') === 'notes.txt', 'attachment click opens a named modal');
    ok(document.querySelector('pre')?.textContent.includes('<script>') && !dialog()?.querySelector('script') && !window.executed,
        'text is readable and markup is never executed');
    ok(document.querySelector('pre')?.textContent.includes('فارسی'), 'UTF-8 text is preserved');
    const copyText = dialog()?.querySelector('[aria-label="Copy text"]');
    click(copyText);
    await wait(() => toasts.length === 1);
    ok(copied[0] === document.querySelector('pre')?.textContent && toasts.at(-1)?.kind === 'success', 'copy writes the complete literal UTF-8 text');
    rejectCopy = true;
    click(copyText);
    await wait(() => toasts.length === 2);
    ok(copied.length === 1 && toasts.at(-1)?.kind === 'error', 'clipboard rejection reports an error');
    rejectCopy = false;
    delete dom.window.navigator.clipboard;
    document.execCommand = (command) => {
        const selection = document.activeElement;
        if (command !== 'copy' || selection?.tagName !== 'TEXTAREA' || !dialog().contains(selection)) return false;
        copied.push(selection.value.slice(selection.selectionStart, selection.selectionEnd));
        return true;
    };
    copyText.focus();
    click(copyText);
    await wait(() => toasts.length === 3);
    ok(copied[1] === copied[0] && document.activeElement === copyText && !dialog().querySelector('textarea'), 'the legacy copy path keeps selection in the modal and restores focus');
    Object.defineProperty(dom.window.navigator, 'clipboard', {configurable: true, value: clipboard});
    const downloadLink = dialog()?.querySelector('a');
    const archiveLink = document.querySelector('.tgw-attachment-file[href*="preview-zip"]');
    ok(downloadLink?.href.endsWith('/files/preview-text?download=1') && downloadLink.download === 'notes.txt' && !downloadLink.target,
        'the preview downloads through the current window with the attachment filename');
    ok(archiveLink?.href.endsWith('/files/preview-zip?download=1') && archiveLink.download === 'archive.zip' && !archiveLink.target,
        'binary attachments download through the current window');
    ok(requests[0]?.options.credentials === 'same-origin', 'previews use authenticated same-origin requests');
    ok(engineLoads === 0, 'opening a text file does not load the PDF engine');
    const firstSignal = requests[0].options.signal;
    await close();
    ok(!dialog() && firstSignal.aborted, 'Escape closes the modal and aborts its request');
    window.desktopAPI = {};
    let pickerOptions;
    window.showSaveFilePicker = async (options) => {
        pickerOptions = options;
        throw new dom.window.DOMException('Cancelled', 'AbortError');
    };
    failNext = true;
    open('report.pdf');
    await wait(() => document.querySelector('[role="alert"]'));
    ok(!!document.querySelector('[role="alert"]'), 'failed PDF download shows an error');
    const saveAs = Array.from(dialog().querySelectorAll('button')).find((node) => node.textContent === 'Save as…');
    const beforeSaveAs = requests.length;
    click(saveAs);
    await tick(20);
    ok(pickerOptions?.suggestedName === 'report.pdf' && requests.length === beforeSaveAs,
        'the desktop preview offers Save as after a preview failure and cancellation sends no file request');
    delete window.desktopAPI;
    delete window.showSaveFilePicker;
    click(Array.from(dialog().querySelectorAll('button')).find((node) => node.textContent === 'Retry'));
    await wait(() => rendered.length > 0);
    ok(!!document.querySelector('canvas') && !document.querySelector('object,iframe'), 'retry renders PDF pages without the native desktop viewer');
    ok(parsed[0]?.data instanceof Uint8Array && parsed[0].cMapUrl.startsWith('/plugins/com.telegramweb.ui/public/pdfjs/') &&
        parsed[0].standardFontDataUrl.endsWith('/standard_fonts/') && parsed[0].wasmUrl.endsWith('/wasm/'), 'PDF data and all auxiliary assets use the local viewer');
    ok(document.querySelector('[aria-label="Previous PDF page"]')?.disabled && !document.querySelector('[aria-label="Next PDF page"]')?.disabled,
        'page controls reflect document boundaries');
    finishPage = true;
    click(document.querySelector('[aria-label="Next PDF page"]'));
    await wait(() => rendered.some((entry) => entry.page === 2));
    ok(document.querySelector('.tgw-pdf-page-count')?.textContent === 'Page 2 of 3', 'Next renders the selected page');
    const copyPage = dialog()?.querySelector('[aria-label="Copy page as image"]');
    ok(copyPage?.disabled, 'copy is disabled while the selected PDF page renders');
    finishPage();
    await wait(() => !copyPage.disabled);
    click(copyPage);
    await wait(() => copied.length === 3);
    ok(copied[2]?.type === 'image/png' && await copied[2].text() === '2', 'PDF copy encodes the displayed page as PNG');
    const fitWidth = rendered.at(-1).width;
    click(document.querySelector('[aria-label="Zoom PDF in"]'));
    await wait(() => rendered.at(-1).width > fitWidth);
    ok(rendered.at(-1).width > fitWidth, 'zoom renders a larger page');
    click(document.querySelector('[title="Fit PDF to width"]'));
    await wait(() => rendered.at(-1).width === fitWidth);
    ok(rendered.at(-1).width === fitWidth, 'fit resets the zoom');
    await close();
    ok(destroyed > 0 && cancelled > 0, 'closing destroys the PDF document/worker and cancels page rendering');
    badPDF = true;
    open('report.pdf');
    await wait(() => document.querySelector('[role="alert"]'));
    ok(dialog()?.textContent.includes('Invalid PDF structure.'), 'invalid PDFs show a recoverable error');
    badPDF = false;
    click(Array.from(dialog().querySelectorAll('button')).find((node) => node.textContent === 'Retry'));
    await wait(() => document.querySelector('canvas'));
    ok(!!document.querySelector('canvas'), 'retry recovers from a PDF parse failure');
    await close();
    passwordMode = true;
    open('report.pdf');
    await wait(() => document.querySelector('[aria-label="PDF password"]'));
    ok(!!document.querySelector('[aria-label="PDF password"]'), 'password-protected PDFs prompt inside the modal');
    for (const value of ['wrong', 'secret']) {
        const input = document.querySelector('[aria-label="PDF password"]');
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', {bubbles: true})); await tick(30);
        document.querySelector('.tgw-pdf-password').dispatchEvent(new dom.window.Event('submit', {bubbles: true, cancelable: true}));
        await wait(() => value === 'wrong' ? document.querySelector('[role="alert"]') : document.querySelector('canvas'));
        if (value === 'wrong') ok(dialog()?.textContent.includes('Incorrect password'), 'incorrect passwords allow another attempt');
    }
    ok(!!document.querySelector('canvas') && passwords.join(',') === 'wrong,secret', 'a correct password opens the PDF');
    await close(); passwordMode = false;
    const before = requests.length, beforeEngine = engineLoads;
    open('large.pdf'); await wait(() => document.querySelector('[role="alert"]'));
    ok(requests.length === before && engineLoads === beforeEngine && dialog()?.textContent.includes('too large'), 'oversized PDFs skip the engine and download');
    await close();
    open('large.log'); await wait(() => document.querySelector('[role="alert"]'));
    ok(requests.length === before && dialog()?.textContent.includes('too large'), 'oversized text files keep their download fallback');
    await close();
    finishPending = true;
    open('report.pdf'); await wait(() => typeof finishPending === 'function');
    const destroyBefore = destroyed;
    await close(); finishPending(); await tick(30);
    ok(!dialog() && !document.querySelector('canvas') && destroyed > destroyBefore, 'closing during PDF initialization releases the task and prevents late rendering');
    const markdownLink = document.querySelector('[aria-label="Preview README.MD"]');
    markdownLink.focus();
    click(markdownLink);
    const documentRegion = await wait(() => dialog()?.querySelector('.tgw-file-preview-markdown'));
    ok(documentRegion?.querySelector('h1')?.textContent === 'Guide' && documentRegion?.querySelector('strong')?.textContent === 'Hello',
        'a Markdown attachment uses the message renderer and formats headings and emphasis');
    ok(documentRegion?.textContent.includes('<script>') && !dialog()?.querySelector('script') && !window.executed,
        'the fallback Markdown renderer displays raw HTML as text');
    const fullScreen = Array.from(dialog().querySelectorAll('button')).find((node) => node.textContent === 'Full screen');
    fullScreen.focus();
    click(fullScreen);
    await wait(() => fullScreen.textContent === 'Exit full screen');
    ok(document.activeElement === fullScreen && dialog().querySelector('.tgw-file-preview-markdown') === documentRegion,
        'full screen preserves focus and the document element');
    const openDiagram = await wait(() => documentRegion.querySelector('.tgw-mermaid-open:enabled'));
    openDiagram?.focus();
    click(openDiagram);
    const diagram = await wait(() => document.querySelector('.tgw-mermaid-modal'));
    await wait(() => diagram?.contains(document.activeElement));
    ok(diagram?.contains(document.activeElement), 'a diagram in the attachment takes focus over the full-screen document');
    const escape = () => document.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    escape();
    await wait(() => !document.querySelector('.tgw-mermaid-modal'));
    ok(document.activeElement === openDiagram && fullScreen.textContent === 'Exit full screen', 'Escape closes the diagram first and restores focus');
    escape();
    await wait(() => fullScreen.textContent === 'Full screen');
    ok(dialog()?.contains(documentRegion), 'Escape exits full screen and keeps the attachment open');
    click(dialog().querySelector('[aria-label="Copy text"]'));
    await wait(() => copied.at(-1) === markdownSource);
    ok(copied.at(-1) === markdownSource, 'Markdown copy preserves the original source');
    await close();
    ok(document.activeElement === markdownLink, 'closing the attachment restores focus to its chat link');
    let hostFormatted;
    window.PostUtils = {
        formatText: (text, options) => { hostFormatted = options.markdown && text.includes('# Guide'); return text; },
        messageHtmlToComponent: () => React.createElement('h1', null, 'Host-rendered guide'),
    };
    click(markdownLink);
    await wait(() => dialog()?.querySelector('.tgw-message-body h1'));
    ok(hostFormatted && dialog()?.querySelector('.tgw-message-body h1')?.textContent === 'Host-rendered guide',
        'the attachment uses Mattermost’s Markdown renderer when available');
    delete window.PostUtils;
    await close();
    window.basename = '/mattermost';
    ok(pdfModule.pdfAssetURL('pdf.worker.min.mjs').startsWith('/mattermost/plugins/com.telegramweb.ui/public/pdfjs/'), 'PDF asset URLs respect a Mattermost subpath');
    window.basename = '';
    global.fetch = async () => new Response(new Uint8Array(20));
    let oversized = false;
    try {await api.getFilePreview('preview-stream', 10, new AbortController().signal);} catch (err) {oversized = err.message.includes('too large');}
    ok(oversized, 'stream size limit protects against inaccurate file metadata');
    root.unmount();
    report('FILE PREVIEW TEST');
    process.exit(process.exitCode || 0);
})().catch((err) => {console.error(err); process.exit(1);}).finally(() => {
    global.fetch = originalFetch;
    pdfModule.loadPDFJS = originalLoader;
});
