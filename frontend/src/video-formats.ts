export const VIDEO_SIZES = {
 '9:16': [1080, 1920],
 '16:9': [1920, 1080],
 '1:1': [1080, 1080],
 '4:5': [1080, 1350],
} as const;

export type VideoAspect = keyof typeof VIDEO_SIZES;
