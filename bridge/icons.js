// Runs in an offscreen document: chrome:// icon URLs only load in extension pages, not in the
// service worker or the dashboard, so draw them here and hand back PNG data.
const SIZE = 64;

async function toPng(url) {
  const img = new Image();
  // Not img.decode(): it never settles in a document that isn't rendered.
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, SIZE, SIZE);
  return canvas.toDataURL('image/png');
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type !== 'icons') return;
  Promise.all(msg.items.map(async ({ url, ...item }) => ({
    ...item,
    data: await toPng(url).catch(() => null),
  }))).then(reply);
  return true;
});
