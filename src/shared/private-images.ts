export const imageTypes = ["cover", "spine", "title_page", "detail", "signature", "obi"] as const;
export type ImageType = (typeof imageTypes)[number];
export const imageNames = {
  cover: "封面",
  spine: "书脊",
  title_page: "扉页",
  detail: "实拍",
  signature: "亲签",
  obi: "侧标",
};
export function singleImage(type: ImageType, book: boolean) {
  return type === "cover" || (book && (type === "spine" || type === "title_page"));
}
export type PrivateImage = {
  id: string;
  image_type: ImageType;
  caption: string | null;
  linked?: boolean;
};
export type ImageList = { images: PrivateImage[]; revision: number };
