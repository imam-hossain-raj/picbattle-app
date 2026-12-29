export const FIRESTORE_MEDIA_LIMITS = Object.freeze({
  imageDataUrl: 650000,
  videoDataUrl: 450000,
});

export function isValidPostMedia(dataUrl, mediaType) {
  if (typeof dataUrl !== 'string') return false;
  if (mediaType === 'image') {
    return dataUrl.length <= FIRESTORE_MEDIA_LIMITS.imageDataUrl
      && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl);
  }
  if (mediaType === 'video') {
    return dataUrl.length <= FIRESTORE_MEDIA_LIMITS.videoDataUrl
      && /^data:video\/(?:mp4|webm);base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl);
  }
  return false;
}
