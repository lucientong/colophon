export type Shelf = {
  id: string;
  code: string;
  name: string;
  room: string | null;
  notes: string | null;
  revision: string;
  has_photo: boolean;
};
