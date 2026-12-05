const MAX_SOURCE_IMAGE_BYTES = 15 * 1024 * 1024;
const TARGET_CHAT_IMAGE_CHARS = 320 * 1024;
const MAX_CHAT_IMAGE_CHARS = 550 * 1024;
const SAFE_DIRECT_GIF_BYTES = 350 * 1024;

const COMPRESSION_STEPS = [
  { maxDim: 1280, quality: 0.82 },
  { maxDim: 1280, quality: 0.72 },
  { maxDim: 1024, quality: 0.66 },
  { maxDim: 800, quality: 0.6 },
  { maxDim: 640, quality: 0.54 }
];

const readFileAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read selected photo.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });

const loadImageElement = (src) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('Unable to load selected photo.'));
    img.onload = () => resolve(img);
    img.src = src;
  });

const renderScaledJpegDataUrl = (img, maxDim, quality) => {
  const longestSide = Math.max(img.width || 1, img.height || 1);
  const scale = Math.min(1, maxDim / longestSide);
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Fill white behind transparent PNGs/WebPs before JPEG encoding
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  return canvas.toDataURL('image/jpeg', quality);
};

/**
 * Validate and compress an image File into a bounded raster data URL ready to send over chat.
 */
export const processChatImageFile = async (file) => {
  if (!file) {
    throw new Error('No photo selected.');
  }

  const mime = (file.type || '').toLowerCase();
  if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
    throw new Error('Please choose a valid photo (JPG, PNG, WebP, or GIF).');
  }

  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error('Photo must be smaller than 15 MB.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);

  // Preserve small animated GIFs directly when they fit within the socket budget
  if (mime === 'image/gif' && file.size <= SAFE_DIRECT_GIF_BYTES && rawDataUrl.length <= MAX_CHAT_IMAGE_CHARS) {
    return {
      dataUrl: rawDataUrl,
      name: file.name || 'photo.gif'
    };
  }

  const img = await loadImageElement(rawDataUrl);
  let bestCandidate = '';

  for (const step of COMPRESSION_STEPS) {
    const candidate = renderScaledJpegDataUrl(img, step.maxDim, step.quality);
    if (!candidate) break;
    bestCandidate = candidate;
    if (candidate.length <= TARGET_CHAT_IMAGE_CHARS) {
      return {
        dataUrl: candidate,
        name: file.name || 'photo.jpg'
      };
    }
  }

  const fallback = bestCandidate || rawDataUrl;
  if (!fallback || fallback.length > MAX_CHAT_IMAGE_CHARS) {
    throw new Error('Photo is still too large after compression. Please try a smaller image.');
  }

  return {
    dataUrl: fallback,
    name: file.name || 'photo.jpg'
  };
};
