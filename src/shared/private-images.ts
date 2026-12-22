export const imageTypes = ["cover", "spine", "signature", "obi", "detail"] as const;
export type ImageType = (typeof imageTypes)[number];
export type PrivateImage = {
  id: string;
  image_type: ImageType;
  caption: string | null;
  linked?: boolean;
};
export type ImageList = { images: PrivateImage[]; revision: number };
