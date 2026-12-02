// Product photo links from Amazon's Creators API, checked the same way by tools/creators-images.mjs when it fetches
// them and by build.mjs --images when it draws them. Amazon lets us keep an image's link for up to 24 hours and
// never the image itself, so only Amazon's own URL is ever used, unchanged.
export const IMAGE_URL_RE = /^https:\/\/m\.media-amazon\.com\/images\/I\/[A-Za-z0-9+_.-]{1,160}\.(?:jpg|jpeg|png|gif|webp)$/;
export const IMAGE_MAX_PX = 3000;

// One size ({ url, width, height }): an error string, or null when it is good.
export function checkImage(img) {
  if (!img || typeof img !== 'object' || Array.isArray(img)) return 'is not an object';
  if (typeof img.url !== 'string' || !IMAGE_URL_RE.test(img.url)) return `url ${JSON.stringify(img.url)} is not an https://m.media-amazon.com/images/I/ image URL`;
  for (const k of ['width', 'height']) {
    if (!Number.isInteger(img[k]) || img[k] < 1 || img[k] > IMAGE_MAX_PX) return `${k} ${JSON.stringify(img[k])} is not a whole number from 1 to ${IMAGE_MAX_PX}`;
  }
  return null;
}

// One ASIN's entry ({ medium, large }): an error string, or null when it is good.
export function checkEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'is not an object';
  for (const size of ['medium', 'large']) {
    const e = checkImage(entry[size]);
    if (e) return `${size} ${e}`;
  }
  if (entry.medium.width >= entry.large.width) return 'medium must be narrower than large';
  return null;
}
