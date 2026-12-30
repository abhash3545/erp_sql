/** Loads a PDF and opens the browser's print dialog for it, without leaving the page. */
export async function printPdf(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return false;
    const blob = URL.createObjectURL(await res.blob());
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
    frame.src = blob;
    frame.onload = () => { setTimeout(() => { try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(blob, '_blank'); } }, 300); };
    document.body.appendChild(frame);
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(blob); }, 10 * 60 * 1000);
    return true;
  } catch { return false; }
}
